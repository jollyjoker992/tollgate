/**
 * File jobs: letting Claude work on a user's real files with code, in
 * Anthropic's code execution sandbox, and hand back the files it makes.
 *
 * Everything happens inside one request, so the gateway never has to keep a
 * record of which user owns which file at Anthropic (whose Files API scopes
 * files to the whole workspace, not to an end user):
 *
 *   1. the files in the request are uploaded to Anthropic, set to expire in an hour;
 *   2. Claude runs code on them in a fresh container;
 *   3. the files it produced are fetched and sent back in the same response;
 *   4. every file, uploaded and produced, is deleted at Anthropic.
 *
 * No vendor file id or container id is ever taken from, or given to, a client.
 */
import type { Env } from './types';

/** The API version the Files API and code execution are documented against. */
export const JOB_API_VERSION = '2026-10-21';
/** The shortest expiry the Files API allows: the safety net if step 4 never runs. */
const FILE_TTL_SECONDS = 3600;
export const MAX_JOB_FILES = 10;
/** A long turn can be paused by the API and has to be continued; this bounds how often. */
export const MAX_JOB_ROUNDS = 6;

export const CODE_EXECUTION_TOOL = { type: 'code_execution_20250825', name: 'code_execution' };

export const JOB_INSTRUCTIONS = [
  "The user's attached files have been uploaded into your code execution container. Work on the real files with code; do not ask the user to paste their contents.",
  'When the task produces a file for the user, save it, copy it into "$OUTPUT_DIR" and list that directory in the same command. Only files in "$OUTPUT_DIR" reach the user.',
  'When changing spreadsheets or documents, keep what is already there (sheets, formulas, styles, formats) unless the user asks otherwise, and say plainly if something could not be kept.',
  'The user is not technical: answer in their language, describe what you did and what the result file contains, and do not show code unless asked.',
].join('\n');

export interface JobFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

const DATA_URL = /^data:([^;,]*);base64,(.+)$/s;

function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function encode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The Files API refuses these characters in a name, and names over 255 characters. */
const safeName = (name: string): string => (name.replace(/[<>:"|?*\\/\u0000-\u001f]/g, '_').trim() || 'file').slice(0, 200);

/**
 * Takes the files out of the last message of a chat request (its `file`
 * parts), leaving the text. Returns the files, or a reason the request cannot
 * be a file job.
 */
export function takeJobFiles(body: Record<string, any>): { files: JobFile[] } | { error: string } {
  const last = Array.isArray(body.messages) ? body.messages.at(-1) : null;
  if (!last || last.role !== 'user' || !Array.isArray(last.content)) return { error: 'A file job needs files in the last user message.' };
  const files: JobFile[] = [];
  const rest: unknown[] = [];
  for (const part of last.content) {
    if (part?.type !== 'file') {
      rest.push(part);
      continue;
    }
    const data = typeof part.file?.file_data === 'string' ? DATA_URL.exec(part.file.file_data) : null;
    if (!data) return { error: 'Files must be sent as base64 "file_data".' };
    try {
      files.push({ name: safeName(String(part.file.filename ?? 'file')), type: data[1] || 'application/octet-stream', bytes: decode(data[2]!) });
    } catch {
      return { error: 'A file was not valid base64.' };
    }
  }
  if (!files.length) return { error: 'A file job needs at least one file.' };
  if (files.length > MAX_JOB_FILES) return { error: `At most ${MAX_JOB_FILES} files can be worked on at once.` };
  last.content = rest;
  return { files };
}

const root = (env: Env): string => (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');

export function jobHeaders(env: Env, json = false): Headers {
  const headers = new Headers({ 'anthropic-version': JOB_API_VERSION });
  if (json) headers.set('content-type', 'application/json');
  if (env.ANTHROPIC_API_KEY) headers.set('x-api-key', env.ANTHROPIC_API_KEY);
  if (env.CF_AIG_TOKEN) headers.set('cf-aig-authorization', `Bearer ${env.CF_AIG_TOKEN}`);
  return headers;
}

/** Uploads one file to Anthropic, set to expire on its own, and returns its id there. */
export async function uploadJobFile(env: Env, file: JobFile): Promise<string> {
  const form = new FormData();
  form.append('file', new File([file.bytes.slice().buffer as ArrayBuffer], file.name, { type: file.type }));
  form.append('expires_in_seconds', String(FILE_TTL_SECONDS));
  const res = await fetch(`${root(env)}/v1/files`, { method: 'POST', headers: jobHeaders(env), body: form });
  if (!res.ok) throw new Error(`file upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const id = ((await res.json()) as { id?: unknown }).id;
  if (typeof id !== 'string') throw new Error('file upload returned no id');
  return id;
}

/** A file Claude produced, or null if it cannot be fetched. */
export async function fetchJobFile(env: Env, id: string): Promise<JobFile | null> {
  const at = `${root(env)}/v1/files/${encodeURIComponent(id)}`;
  const [meta, content] = await Promise.all([fetch(at, { headers: jobHeaders(env) }), fetch(`${at}/content`, { headers: jobHeaders(env) })]);
  if (!meta.ok || !content.ok) return null;
  const info = (await meta.json()) as { filename?: string; mime_type?: string };
  return { name: safeName(info.filename ?? id), type: info.mime_type ?? 'application/octet-stream', bytes: new Uint8Array(await content.arrayBuffer()) };
}

/** Deletes files at Anthropic. Never throws: a file that survives this still expires on its own. */
export async function deleteJobFiles(env: Env, ids: string[]): Promise<void> {
  await Promise.allSettled(
    [...new Set(ids)].map(async (id) => {
      const res = await fetch(`${root(env)}/v1/files/${encodeURIComponent(id)}`, { method: 'DELETE', headers: jobHeaders(env) });
      if (!res.ok && res.status !== 404) console.error('job file not deleted; it will expire within the hour', id, res.status);
    }),
  );
}

/** The ids of the files one finished command left for the user, from its result block. */
export function producedFileIds(block: any): string[] {
  if (block?.type !== 'bash_code_execution_tool_result' || !Array.isArray(block.content?.content)) return [];
  return block.content.content.map((entry: any) => entry?.file_id).filter((id: unknown): id is string => typeof id === 'string');
}

// ---- research: Claude searches the web ----------------------------------------------------

/** Basic web search, called directly: available on every Claude model. */
export const WEB_SEARCH_TOOL = { type: 'web_search_20250305', name: 'web_search', max_uses: 15 };
/** What Anthropic charges per web search, in millionths of a dollar ($10 per 1,000). */
export const WEB_SEARCH_MICRO = 10_000;

export const RESEARCH_INSTRUCTIONS = [
  'The user asked for researched, up-to-date information. Search the web before answering, several times and from different angles when the question is broad, and check important claims against more than one source.',
  'Before each search, say in one short sentence what you are looking for.',
  'Then write a well-organised answer in the user\'s language: the conclusion first, then the detail, with dates for anything time-sensitive. Say plainly what you could not confirm or where sources disagree.',
].join('\n');

export interface Source {
  url: string;
  title: string;
}

/** Collects the web pages a research reply drew on, from the stream's events: cited ones first. */
export class Sources {
  private cited = new Map<string, Source>();
  private found = new Map<string, Source>();

  event(event: any): void {
    if (event?.type === 'content_block_start' && event.content_block?.type === 'web_search_tool_result' && Array.isArray(event.content_block.content)) {
      for (const result of event.content_block.content) this.add(this.found, result);
    } else if (event?.type === 'content_block_delta' && event.delta?.type === 'citations_delta') {
      this.add(this.cited, event.delta.citation);
    }
  }

  private add(to: Map<string, Source>, item: any): void {
    if (typeof item?.url !== 'string' || !/^https?:\/\//.test(item.url) || to.has(item.url)) return;
    to.set(item.url, { url: item.url, title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 200) : item.url });
  }

  /** The pages the answer cites; if it cites none, the pages the searches found. */
  list(): Source[] {
    return [...(this.cited.size ? this.cited : this.found).values()].slice(0, 30);
  }
}

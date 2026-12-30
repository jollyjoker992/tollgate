import { Hono } from 'hono';
import { sha256Hex } from './auth';
import { errorResponse } from './errors';
import {
  collectUnusedFiles, deleteObjects, encodeBase64, extractFiles, fileKey, isFileId, restoreFiles, storeFiles, UNSTORED,
  type ExtractedFile, type LoadedFile,
} from './files';
import { microToUsd } from './pricing';
import type { Reply } from './transcript';
import type { Api, AppEnv } from './types';
import type { Usage } from './usage';

/** A request carrying this header has its conversation stored. */
export const CONVERSATION_HEADER = 'x-tollgate-conversation-id';
export const CONVERSATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** D1 holds at most 2 MB per value. Files are stored apart, so only a huge text message hits this. */
const MAX_MESSAGE_BYTES = 1_000_000;
/** Most file bytes one read may return inline; beyond it, page or fetch files one by one. */
const MAX_INLINE_FILE_BYTES = 32 * 1024 * 1024;
const TITLE_LENGTH = 80;

export interface Turn {
  userId: string;
  conversationId: string;
  /** Where inline files go, and how many bytes of them this user may keep. */
  bucket: R2Bucket;
  storageLimit: number;
  api: Api;
  modelId: string;
  requestId: string;
  /** Anthropic's top-level system prompt, if the request had one. */
  system: unknown;
  /** The request's full message list: the conversation so far. */
  messages: unknown[];
  reply: Reply | null;
  usage: Usage;
  cost: number;
  complete: boolean;
  now: number;
}

interface StoredRef {
  role: string;
  hash: string;
}

const roleOf = (message: unknown): string =>
  message && typeof message === 'object' && typeof (message as any).role === 'string' ? (message as any).role : 'unknown';

/** The plain text of a message, for a default title. */
export function messageText(message: any): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join(' ');
}

/**
 * How many stored messages still match what the client now sends. Everything
 * from that position on is replaced, which is how an edited message or a
 * regenerated reply rewrites the tail of a conversation.
 *
 * A stored assistant message counts as matching whatever the client sends
 * back in its place: ours is the vendor's own reply and carries its metadata,
 * while clients often resend it reshaped.
 */
export function matchingPrefix(stored: StoredRef[], incoming: StoredRef[]): number {
  let i = 0;
  for (; i < incoming.length && i < stored.length; i++) {
    const have = stored[i]!;
    const want = incoming[i]!;
    if (have.role !== want.role) break;
    if (have.role !== 'assistant' && have.hash !== want.hash) break;
  }
  return i;
}

/**
 * The row to store for a message whose files have been taken out. A file that
 * was not kept has its reference id prefixed. A message still over D1's value
 * limit without its files is replaced by a placeholder.
 */
function storable(role: string, stripped: unknown, files: ExtractedFile[], kept: Set<string>) {
  let json = JSON.stringify(stripped);
  let truncated = 0;
  const hashes = new Set<string>();
  for (const { hash } of files) {
    if (kept.has(hash)) hashes.add(hash);
    else if (!json.includes(UNSTORED + hash)) {
      json = json.replaceAll(hash, UNSTORED + hash);
      truncated = 1;
    }
  }
  if (json.length <= MAX_MESSAGE_BYTES) return { content: json, truncated, hashes: [...hashes] };
  const note = `[Message not stored by tollgate: ${json.length} bytes is over the ${MAX_MESSAGE_BYTES}-byte limit.]`;
  return { content: JSON.stringify({ role, content: note }), truncated: 1, hashes: [] };
}

const renamed = (extracted: { message: unknown; files: ExtractedFile[] }) => ({ stripped: extracted.message, files: extracted.files });

export async function conversationApi(db: D1Database, userId: string, id: string): Promise<Api | null> {
  const row = await db.prepare('SELECT api FROM conversations WHERE user_id = ? AND id = ?').bind(userId, id).first<{ api: Api }>();
  return row?.api ?? null;
}

/** Brings the stored conversation in line with this request and appends its reply. */
export async function saveTurn(db: D1Database, t: Turn): Promise<void> {
  const key = [t.userId, t.conversationId] as const;
  const { results: stored } = await db
    .prepare('SELECT role, hash FROM messages WHERE user_id = ? AND conversation_id = ? ORDER BY seq')
    .bind(...key)
    .all<StoredRef>();

  const incoming = await Promise.all(
    t.messages.map(async (m) => ({ role: roleOf(m), hash: await sha256Hex(JSON.stringify(m)) })),
  );
  const keep = matchingPrefix(stored, incoming);

  const firstUser = t.messages.find((m) => roleOf(m) === 'user');
  const title = messageText(firstUser).replace(/\s+/g, ' ').trim().slice(0, TITLE_LENGTH) || null;

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO conversations (user_id, id, title, api, model_id, system, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, id) DO UPDATE SET
           title = COALESCE(conversations.title, excluded.title),
           model_id = excluded.model_id, system = excluded.system, updated_at = excluded.updated_at`,
      )
      .bind(...key, title, t.api, t.modelId, t.system === undefined ? null : JSON.stringify(t.system), t.now, t.now),
    db.prepare('DELETE FROM messages WHERE user_id = ? AND conversation_id = ? AND seq >= ?').bind(...key, keep),
    db.prepare('DELETE FROM message_files WHERE user_id = ? AND conversation_id = ? AND seq >= ?').bind(...key, keep),
  ];

  // Inline files in the messages being added go to R2; each message keeps a reference.
  // All of the turn's files are planned together, so making room for one
  // never deletes another the same turn uses.
  const adding: { seq: number; role: string; original: unknown; stripped: unknown; files: ExtractedFile[] }[] = [];
  for (let seq = keep; seq < t.messages.length; seq++) {
    const original = t.messages[seq];
    adding.push({ seq, role: incoming[seq]!.role, original, ...renamed(await extractFiles(original)) });
  }
  if (t.reply) {
    const reply = renamed(await extractFiles(t.reply.message));
    // Files the model produced are stored like any other file of the turn.
    // The message lists them by id; its hash stays that of the message alone.
    if (t.reply.outputs?.length) {
      const outputs = [];
      for (const output of t.reply.outputs) {
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', output.bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
        reply.files.push({ hash, mediaType: output.type, data: output.bytes });
        outputs.push({ name: output.name, type: output.type, file_id: hash, bytes: output.bytes.length });
      }
      reply.stripped = { ...(reply.stripped as object), tollgate_outputs: outputs };
    }
    if (t.reply.sources?.length) reply.stripped = { ...(reply.stripped as object), tollgate_sources: t.reply.sources };
    if (t.reply.steps?.length) reply.stripped = { ...(reply.stripped as object), tollgate_steps: t.reply.steps };
    adding.push({ seq: t.messages.length, role: 'assistant', original: t.reply.message, ...reply });
  }
  const plan = await storeFiles(db, t.bucket, t.userId, t.storageLimit, t.now, adding.flatMap((m) => m.files));

  const insert = `INSERT INTO messages (user_id, conversation_id, seq, role, content, hash, truncated, created_at`;
  const links: D1PreparedStatement[] = [];
  for (const m of adding) {
    const { content, truncated, hashes } = storable(m.role, m.stripped, m.files, plan.stored);
    for (const hash of hashes) {
      links.push(db.prepare('INSERT OR IGNORE INTO message_files (user_id, conversation_id, seq, hash) VALUES (?, ?, ?, ?)').bind(...key, m.seq, hash));
    }
    if (m.seq < t.messages.length || !t.reply) {
      statements.push(
        db.prepare(`${insert}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(...key, m.seq, m.role, content, incoming[m.seq]!.hash, truncated, t.now),
      );
      continue;
    }
    statements.push(
      db
        .prepare(
          `${insert}, vendor_id, model, stop_reason, request_id, input_tokens, output_tokens,
             cache_read_tokens, cache_write_tokens, cost_micro, complete)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          ...key, m.seq, 'assistant', content, await sha256Hex(JSON.stringify(m.original)), truncated, t.now,
          t.reply.vendorId, t.reply.model, t.reply.stopReason, t.requestId,
          t.usage.input, t.usage.output, t.usage.cacheRead, t.usage.cacheWrite, t.cost, t.complete ? 1 : 0,
        ),
    );
  }

  statements.push(...plan.statements, ...links);
  statements.push(
    db
      .prepare(
        `UPDATE conversations SET
           message_count = (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND conversation_id = ?2),
           input_tokens = input_tokens + ?3, output_tokens = output_tokens + ?4, cost_micro = cost_micro + ?5
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(...key, t.usage.input + t.usage.cacheRead + t.usage.cacheWrite, t.usage.output, t.cost),
  );

  await db.batch(statements);
  await deleteObjects(t.bucket, t.userId, plan.evicted);

  // Messages were replaced: their files may no longer be used by anything.
  if (keep < stored.length) await collectUnusedFiles(db, t.bucket, t.userId);
}

// ---- read API (each user sees only their own conversations) ------------------

interface ConversationRow {
  id: string;
  title: string | null;
  api: Api;
  model_id: string | null;
  system: string | null;
  message_count: number;
  input_tokens: number;
  output_tokens: number;
  cost_micro: number;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  seq: number;
  role: string;
  content: string;
  truncated: number;
  vendor_id: string | null;
  model: string | null;
  stop_reason: string | null;
  request_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  cost_micro: number | null;
  complete: number | null;
  created_at: number;
}

const presentConversation = (c: ConversationRow) => ({
  id: c.id,
  title: c.title,
  api: c.api,
  model: c.model_id,
  message_count: c.message_count,
  usage: { input_tokens: c.input_tokens, output_tokens: c.output_tokens, cost_usd: microToUsd(c.cost_micro) },
  created_at: c.created_at,
  updated_at: c.updated_at,
});

interface FileInfo {
  id: string;
  media_type: string;
  bytes: number;
}

function presentMessage(m: MessageRow, message: unknown, files: FileInfo[] | undefined) {
  const base = {
    seq: m.seq,
    role: m.role,
    message,
    ...(files ? { files } : {}),
    truncated: m.truncated === 1,
    created_at: m.created_at,
  };
  if (m.request_id === null) return base;
  return {
    ...base,
    vendor_id: m.vendor_id,
    model: m.model,
    stop_reason: m.stop_reason,
    request_id: m.request_id,
    complete: m.complete === 1,
    usage: {
      input_tokens: m.input_tokens,
      output_tokens: m.output_tokens,
      cache_read_tokens: m.cache_read_tokens,
      cache_write_tokens: m.cache_write_tokens,
      cost_usd: microToUsd(m.cost_micro ?? 0),
    },
  };
}

export const conversations = new Hono<AppEnv>();

const notFound = () => errorResponse('chat', 404, 'not_found_error', 'Conversation not found.');
const invalid = (message: string) => errorResponse('chat', 400, 'invalid_request_error', message);

/** Most recently active first. Page with `before=<updated_at of the last item>`. */
conversations.get('/', async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM conversations WHERE user_id = ? AND updated_at < ? ORDER BY updated_at DESC LIMIT ?',
  )
    .bind(c.get('auth').user.id, before, limit)
    .all<ConversationRow>();
  return c.json({
    conversations: results.map(presentConversation),
    next_before: results.length === limit ? results.at(-1)!.updated_at : null,
  });
});

/**
 * One conversation with its messages, in order. Page with `after=<seq>`.
 * Files appear as references unless `files=inline` asks for them in place.
 */
conversations.get('/:id', async (c) => {
  const userId = c.get('auth').user.id;
  const key = [userId, c.req.param('id')] as const;
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 1000, 1), 1000);
  const after = c.req.query('after') === undefined ? -1 : Number(c.req.query('after'));
  if (!Number.isInteger(after)) return invalid('"after" must be a message seq.');
  const inline = c.req.query('files') === 'inline';

  const [conv, msgs] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM conversations WHERE user_id = ? AND id = ?').bind(...key),
    c.env.DB.prepare('SELECT * FROM messages WHERE user_id = ? AND conversation_id = ? AND seq > ? ORDER BY seq LIMIT ?').bind(...key, after, limit),
  ]);
  const row = (conv?.results as ConversationRow[] | undefined)?.[0];
  if (!row) return notFound();
  const rows = (msgs?.results ?? []) as MessageRow[];

  const { results: links } = await c.env.DB.prepare(
    `SELECT mf.seq, f.hash AS id, f.media_type, f.bytes FROM message_files mf
       JOIN files f ON f.user_id = mf.user_id AND f.hash = mf.hash
     WHERE mf.user_id = ? AND mf.conversation_id = ? AND mf.seq > ? AND mf.seq <= ? ORDER BY mf.seq`,
  )
    .bind(...key, after, rows.at(-1)?.seq ?? after)
    .all<FileInfo & { seq: number }>();
  const filesBySeq = new Map<number, FileInfo[]>();
  for (const { seq, ...file } of links) filesBySeq.set(seq, [...(filesBySeq.get(seq) ?? []), file]);

  const loaded = new Map<string, LoadedFile>();
  if (inline) {
    // Files a model produced are downloaded one at a time from /v1/files/<id>, never put in place.
    const produced = new Set(rows.flatMap((m) => (JSON.parse(m.content).tollgate_outputs ?? []).map((o: { file_id: string }) => o.file_id)));
    const distinct = new Map(links.filter((f) => !produced.has(f.id)).map((f) => [f.id, f]));
    const total = [...distinct.values()].reduce((sum, f) => sum + f.bytes, 0);
    if (total > MAX_INLINE_FILE_BYTES) {
      return invalid(`These messages hold ${total} bytes of files, over the ${MAX_INLINE_FILE_BYTES}-byte inline limit. Page with "limit" and "after", or fetch files from /v1/files/<id>.`);
    }
    for (const file of distinct.values()) {
      const object = await c.env.FILES.get(fileKey(userId, file.id));
      if (object) loaded.set(file.id, { mediaType: file.media_type, base64: encodeBase64(new Uint8Array(await object.arrayBuffer())) });
    }
  }

  const messages = rows.map((m) => {
    const message = JSON.parse(m.content);
    return presentMessage(m, inline ? restoreFiles(message, loaded) : message, filesBySeq.get(m.seq));
  });
  return c.json({
    ...presentConversation(row),
    system: row.system === null ? null : JSON.parse(row.system),
    messages,
    next_after: messages.length === limit ? messages.at(-1)!.seq : null,
  });
});

conversations.patch('/:id', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : '';
  if (!title) return invalid('"title" must be a non-empty string.');
  const res = await c.env.DB.prepare('UPDATE conversations SET title = ? WHERE user_id = ? AND id = ?')
    .bind(title, c.get('auth').user.id, c.req.param('id'))
    .run();
  return res.meta.changes ? c.json({ id: c.req.param('id'), title }) : notFound();
});

conversations.delete('/:id', async (c) => {
  const userId = c.get('auth').user.id;
  const key = [userId, c.req.param('id')] as const;
  const res = (
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM message_files WHERE user_id = ? AND conversation_id = ?').bind(...key),
      c.env.DB.prepare('DELETE FROM messages WHERE user_id = ? AND conversation_id = ?').bind(...key),
      c.env.DB.prepare('DELETE FROM conversations WHERE user_id = ? AND id = ?').bind(...key),
    ])
  ).at(-1);
  if (!res?.meta.changes) return notFound();
  await collectUnusedFiles(c.env.DB, c.env.FILES, userId);
  return c.json({ deleted: true });
});

// ---- files (each user can fetch only their own) -------------------------------

export const files = new Hono<AppEnv>();

/** The bytes of one stored file, by the id a message refers to it with. */
files.get('/:id', async (c) => {
  const userId = c.get('auth').user.id;
  const id = c.req.param('id');
  const missing = () => errorResponse('chat', 404, 'not_found_error', 'File not found.');
  if (!isFileId(id)) return missing();
  const row = await c.env.DB.prepare('SELECT media_type, bytes FROM files WHERE user_id = ? AND hash = ?')
    .bind(userId, id)
    .first<{ media_type: string; bytes: number }>();
  const object = row && (await c.env.FILES.get(fileKey(userId, id)));
  if (!row || !object) return missing();
  return new Response(object.body, {
    headers: {
      'content-type': row.media_type,
      'content-length': String(row.bytes),
      // Stored files are user-supplied: never let a browser run one as a page.
      'x-content-type-options': 'nosniff',
      'content-disposition': 'attachment',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
});

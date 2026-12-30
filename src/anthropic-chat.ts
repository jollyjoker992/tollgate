/**
 * Serves Claude on the OpenAI-compatible endpoint by translating to and from
 * Anthropic's own Messages API. Anthropic offers an OpenAI-compatible endpoint
 * of its own, but describes it as meant for testing and comparison, not
 * production; the Messages API is the supported route.
 *
 * Covered: text, images, PDFs, system messages, stop sequences and streaming.
 * Sampling settings (temperature, top_p) are dropped: current Claude models
 * accept only their defaults and reject the request otherwise. Tool use is
 * not translated: use /v1/messages.
 */
import type { Reply } from './transcript';

/** Anthropic requires a limit on every request; this is used when the caller gives none. */
const DEFAULT_MAX_TOKENS = 16_384;
const DATA_URL = /^data:([^;,]+);base64,(.+)$/s;

export type Translated = { ok: true; body: Record<string, any> } | { ok: false; message: string };
const refuse = (message: string): Translated => ({ ok: false, message });

const positive = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? Math.floor(v) : undefined);

/** The plain text of an OpenAI message's content (a string, or text parts). */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n\n');
}

/** One OpenAI content part as an Anthropic content block, or a reason it cannot be sent. */
function block(part: any): { block?: Record<string, any>; error?: string } {
  if (part?.type === 'text') return typeof part.text === 'string' && part.text ? { block: { type: 'text', text: part.text } } : {};
  if (part?.type === 'refusal') return typeof part.refusal === 'string' && part.refusal ? { block: { type: 'text', text: part.refusal } } : {};

  if (part?.type === 'image_url') {
    const url = part.image_url?.url;
    if (typeof url !== 'string') return { error: 'An image part has no URL.' };
    const data = DATA_URL.exec(url);
    if (data) return { block: { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } } };
    if (/^https?:\/\//.test(url)) return { block: { type: 'image', source: { type: 'url', url } } };
    return { error: 'Image URLs must be http(s) or base64 data URLs.' };
  }

  if (part?.type === 'file') {
    const data = typeof part.file?.file_data === 'string' ? DATA_URL.exec(part.file.file_data) : null;
    if (!data) return { error: 'File parts must carry base64 "file_data"; uploaded file ids are not supported.' };
    if (data[1] !== 'application/pdf') return { error: `Claude reads PDF files; "${data[1]}" files must be sent as text.` };
    const document: Record<string, any> = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data[2] } };
    if (typeof part.file.filename === 'string' && part.file.filename) document.title = part.file.filename;
    return { block: document };
  }

  return { error: `Content of type "${String(part?.type)}" is not supported for Claude models.` };
}

/** An OpenAI chat completions request as an Anthropic Messages request. */
export function toAnthropicRequest(body: Record<string, any>): Translated {
  if (!Array.isArray(body.messages)) return refuse('"messages" must be an array.');
  if (body.tools || body.tool_choice || body.functions || body.function_call) {
    return refuse('Tool use with Claude models is not available on /v1/chat/completions. Use /v1/messages.');
  }
  if (typeof body.n === 'number' && body.n > 1) return refuse('"n" greater than 1 is not supported for Claude models.');

  const system: string[] = [];
  const messages: { role: string; content: Record<string, any>[] }[] = [];
  for (const message of body.messages) {
    const role = message?.role;
    // Anthropic takes instructions as one top-level system prompt, not as messages.
    if (role === 'system' || role === 'developer') {
      const text = textOf(message.content);
      if (text) system.push(text);
      continue;
    }
    if (role !== 'user' && role !== 'assistant') {
      return refuse(`Messages with role "${String(role)}" are not supported for Claude models on /v1/chat/completions.`);
    }
    const content: Record<string, any>[] = [];
    const parts = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : Array.isArray(message.content) ? message.content : [];
    for (const part of parts) {
      const { block: made, error } = block(part);
      if (error) return refuse(error);
      if (made) content.push(made);
    }
    if (content.length) messages.push({ role, content }); // an empty message would be rejected
  }
  if (!messages.length) return refuse('At least one user or assistant message with content is required.');

  const out: Record<string, any> = {
    model: body.model,
    max_tokens: positive(body.max_completion_tokens) ?? positive(body.max_tokens) ?? DEFAULT_MAX_TOKENS,
    messages,
  };
  if (system.length) out.system = system.join('\n\n');
  if (body.stream === true) out.stream = true;
  const stops = (Array.isArray(body.stop) ? body.stop : [body.stop]).filter((s: unknown) => typeof s === 'string' && s.trim());
  if (stops.length) out.stop_sequences = stops;
  return { ok: true, body: out };
}

const FINISH: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', refusal: 'content_filter', tool_use: 'tool_calls' };
const finishOf = (stopReason: unknown): string => FINISH[String(stopReason)] ?? 'stop';

function usageOf(u: any) {
  const cached = Number(u?.cache_read_input_tokens) || 0;
  const prompt = (Number(u?.input_tokens) || 0) + cached + (Number(u?.cache_creation_input_tokens) || 0);
  const completion = Number(u?.output_tokens) || 0;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, prompt_tokens_details: { cached_tokens: cached } };
}

const textBlocks = (content: unknown): string =>
  Array.isArray(content) ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('') : '';

/** A complete Anthropic response as an OpenAI chat completion, with the reply to store. */
export function fromAnthropicResponse(message: any, created: number): { completion: Record<string, any>; reply: Reply } {
  const content = textBlocks(message?.content);
  const finish = finishOf(message?.stop_reason);
  return {
    completion: {
      id: String(message?.id ?? ''),
      object: 'chat.completion',
      created,
      model: String(message?.model ?? ''),
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
      usage: usageOf(message?.usage),
    },
    reply: { message: { role: 'assistant', content }, vendorId: message?.id ?? null, model: message?.model ?? null, stopReason: finish },
  };
}

/** An Anthropic error body in OpenAI's error shape. */
export function fromAnthropicError(text: string): string {
  let message = 'The model provider returned an error.';
  let type = 'api_error';
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.error?.message === 'string') message = parsed.error.message;
    if (typeof parsed?.error?.type === 'string') type = parsed.error.type;
  } catch {
    // not JSON: keep the generic message
  }
  return JSON.stringify({ error: { message, type, param: null, code: type } });
}

/**
 * Turns an Anthropic event stream into OpenAI chat-completion chunks as it
 * passes. Feed it the upstream bytes; it returns the bytes to send on.
 */
export class ChatStream {
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  private buffer = '';
  private id = '';
  private model = '';
  private text = '';
  /** In a file job: what the model said before each run of code, one entry per step. */
  private steps: string[] = [];
  private finish: string | null = null;
  private usage: Record<string, any> = {};
  private closed = false;

  /**
   * `manual`: for a job that spans several upstream calls. The end of one
   * call does not end the stream; the caller ends it with `end()`.
   */
  constructor(private includeUsage: boolean, private created: number, private manual = false) {}

  /** A chunk carrying something of the gateway's own (a progress note, produced files). */
  custom(delta: Record<string, any>): Uint8Array {
    return this.encoder.encode(this.closed ? '' : this.chunk(delta, null));
  }

  push(bytes: Uint8Array): Uint8Array {
    this.buffer += this.decoder.decode(bytes, { stream: true });
    let out = '';
    let end: number;
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end).replace(/\r$/, '');
      this.buffer = this.buffer.slice(end + 1);
      if (!line.startsWith('data:')) continue;
      let event: any;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      out += this.event(event);
    }
    return this.encoder.encode(out);
  }

  /** What is left to send when the upstream ends: the closing lines, if they were never reached. */
  end(): Uint8Array {
    return this.encoder.encode(this.closed ? '' : this.close());
  }

  /** The reply so far, in the chat format, for storing. Null if nothing arrived. */
  reply(): Reply | null {
    if (!this.id && !this.text) return null;
    // If nothing followed the last run of code, the last step is the answer.
    const steps = [...this.steps];
    const text = this.text.trim() || !steps.length ? this.text : steps.pop()!;
    return { message: { role: 'assistant', content: text }, vendorId: this.id || null, model: this.model || null, stopReason: this.finish, ...(steps.length ? { steps } : {}) };
  }

  private chunk(delta: Record<string, any>, finish: string | null): string {
    const chunk = { id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finish }] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  }

  private close(): string {
    this.closed = true;
    let out = this.id ? this.chunk({}, this.finish ?? 'stop') : '';
    if (this.includeUsage && this.id) {
      out += `data: ${JSON.stringify({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: usageOf(this.usage) })}\n\n`;
    }
    return `${out}data: [DONE]\n\n`;
  }

  private event(e: any): string {
    if (this.closed) return '';
    switch (e?.type) {
      case 'message_start': {
        const first = !this.id;
        this.id ||= String(e.message?.id ?? '');
        this.model ||= String(e.message?.model ?? '');
        this.usage = { ...(e.message?.usage ?? {}) };
        return first ? this.chunk({ role: 'assistant', content: '' }, null) : '';
      }
      case 'content_block_start':
        // Claude started running code: let the client show that work is under way.
        if (!this.manual) return '';
        if (e.content_block?.type === 'server_tool_use') {
          // The model starts running code. What it has said so far was a step
          // on the way, not the answer: the client is told to set it apart.
          if (this.text.trim()) this.steps.push(this.text.trim());
          this.text = '';
          return this.chunk({ tollgate_status: 'working' }, null);
        }
        if (e.content_block?.type === 'text' && this.text && !this.text.endsWith('\n')) {
          // Two pieces of text in a row are separate paragraphs.
          this.text += '\n\n';
          return this.chunk({ content: '\n\n' }, null);
        }
        return '';
      case 'content_block_delta':
        if (e.delta?.type === 'text_delta' && typeof e.delta.text === 'string' && e.delta.text) {
          this.text += e.delta.text;
          return this.chunk({ content: e.delta.text }, null);
        }
        return '';
      case 'message_delta':
        if (e.delta?.stop_reason) this.finish = finishOf(e.delta.stop_reason);
        Object.assign(this.usage, e.usage ?? {});
        return '';
      case 'message_stop':
        return this.manual ? '' : this.close();
      case 'error': {
        const message = typeof e.error?.message === 'string' ? e.error.message : 'The model stopped with an error.';
        const type = typeof e.error?.type === 'string' ? e.error.type : 'api_error';
        return `data: ${JSON.stringify({ error: { message, type, param: null, code: type } })}\n\n`;
      }
      default:
        return '';
    }
  }
}

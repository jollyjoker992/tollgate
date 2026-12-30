import type { Api } from './types';

/** Token counts for one request, with cached tokens separated from fresh input. */
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const ZERO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

/** Anthropic reports cache reads and writes separately from input_tokens. */
export function usageFromAnthropic(u: any): Usage {
  return {
    input: count(u?.input_tokens),
    output: count(u?.output_tokens),
    cacheRead: count(u?.cache_read_input_tokens),
    cacheWrite: count(u?.cache_creation_input_tokens),
  };
}

/** OpenAI-style prompt_tokens includes cached tokens, so they are split out here. */
export function usageFromOpenAI(u: any): Usage {
  const prompt = count(u?.prompt_tokens);
  const cached = Math.min(prompt, count(u?.prompt_tokens_details?.cached_tokens));
  return {
    input: prompt - cached,
    output: count(u?.completion_tokens),
    cacheRead: cached,
    cacheWrite: 0,
  };
}

export function usageFromBody(api: Api, body: any): Usage | null {
  if (!body || typeof body !== 'object' || !body.usage) return null;
  return api === 'messages' ? usageFromAnthropic(body.usage) : usageFromOpenAI(body.usage);
}

/**
 * Reads a server-sent-event stream as it passes and collects the vendor's
 * usage report. If the stream ends before the final usage arrives (client
 * hung up, upstream dropped), output is estimated from the text seen so far.
 */
export class StreamMeter {
  private decoder = new TextDecoder();
  private buffer = '';
  private usage: Usage = { ...ZERO_USAGE };
  private chars = 0;
  private complete = false;

  /** `tap`, if given, is shown every parsed event (used to rebuild the reply). */
  constructor(private api: Api, private tap?: (event: any) => void) {}

  push(chunk: Uint8Array): void {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      this.line(line.endsWith('\r') ? line.slice(0, -1) : line);
    }
  }

  result(): { usage: Usage; complete: boolean } {
    if (this.buffer) {
      this.line(this.buffer);
      this.buffer = '';
    }
    const usage = { ...this.usage };
    if (!this.complete) usage.output = Math.max(usage.output, Math.ceil(this.chars / 4));
    return { usage, complete: this.complete };
  }

  private line(line: string): void {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let event: any;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (!event || typeof event !== 'object') return;
    this.tap?.(event);
    if (this.api === 'messages') this.anthropic(event);
    else this.openai(event);
  }

  private anthropic(event: any): void {
    if (event.type === 'message_start') {
      this.usage = usageFromAnthropic(event.message?.usage);
    } else if (event.type === 'message_delta' && event.usage) {
      // Counts here are cumulative; a field that is absent keeps its earlier value.
      const u = event.usage;
      if (typeof u.input_tokens === 'number') this.usage.input = count(u.input_tokens);
      if (typeof u.output_tokens === 'number') this.usage.output = count(u.output_tokens);
      if (typeof u.cache_read_input_tokens === 'number') this.usage.cacheRead = count(u.cache_read_input_tokens);
      if (typeof u.cache_creation_input_tokens === 'number') this.usage.cacheWrite = count(u.cache_creation_input_tokens);
      this.complete = true;
    } else if (event.type === 'content_block_delta') {
      const d = event.delta;
      const text = d?.text ?? d?.partial_json ?? d?.thinking;
      if (typeof text === 'string') this.chars += text.length;
    }
  }

  private openai(event: any): void {
    if (event.usage) {
      this.usage = usageFromOpenAI(event.usage);
      this.complete = true;
    }
    if (!Array.isArray(event.choices)) return;
    for (const choice of event.choices) {
      const delta = choice?.delta;
      if (typeof delta?.content === 'string') this.chars += delta.content.length;
      if (Array.isArray(delta?.tool_calls)) {
        for (const call of delta.tool_calls) {
          const args = call?.function?.arguments;
          if (typeof args === 'string') this.chars += args.length;
        }
      }
    }
  }
}

/** Tokens assumed for an inline image or other base64 payload, whose size says little about its cost. */
const INLINE_FILE_TOKENS = 1600;
const INLINE_PAYLOAD = /^(data:[^;,]{1,100};base64,|[A-Za-z0-9+/=]{4096,}$)/;

/**
 * A rough token count for a request body, used to hold budget while a request
 * runs and to charge a stream that was stopped before the vendor reported
 * usage. Text counts four characters to a token; inline files a flat amount.
 */
export function estimateTokens(value: unknown): number {
  if (typeof value === 'string') {
    return INLINE_PAYLOAD.test(value.length > 4200 ? value.slice(0, 4200) : value) ? INLINE_FILE_TOKENS : Math.ceil(value.length / 4);
  }
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + estimateTokens(item), 0);
  if (value && typeof value === 'object') return Object.values(value).reduce((sum: number, item) => sum + estimateTokens(item), 0);
  return 0;
}

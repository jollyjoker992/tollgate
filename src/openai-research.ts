/**
 * Research with OpenAI models. Web search for general OpenAI models is a tool
 * of the Responses API, not of Chat Completions, so a research request is sent
 * there and its event stream is turned back into chat-completion chunks.
 */
import type { Reply } from './transcript';
import type { Usage } from './usage';
import { RESEARCH_INSTRUCTIONS, type Source } from './sandbox';

/** A cap on searches in one turn, like the one used with Claude. */
const MAX_SEARCHES = 15;

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
      : '';

/** A chat-completions request (already carrying the vendor's model name) as a Responses request with web search. */
export function toResponsesRequest(body: Record<string, any>): Record<string, any> {
  const instructions: string[] = [];
  const input: Record<string, any>[] = [];
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    const role = message?.role;
    if (role === 'system' || role === 'developer') {
      const text = textOf(message.content);
      if (text) instructions.push(text);
    } else if (role === 'assistant') {
      const text = textOf(message.content);
      if (text) input.push({ role: 'assistant', content: text });
    } else if (role === 'user') {
      const parts = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : Array.isArray(message.content) ? message.content : [];
      const content: Record<string, any>[] = [];
      for (const part of parts) {
        if (part?.type === 'text' && typeof part.text === 'string' && part.text) content.push({ type: 'input_text', text: part.text });
        else if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') content.push({ type: 'input_image', image_url: part.image_url.url });
      }
      if (content.length) input.push({ role: 'user', content });
    }
  }
  instructions.push(RESEARCH_INSTRUCTIONS);
  const cap = typeof body.max_completion_tokens === 'number' ? body.max_completion_tokens : typeof body.max_tokens === 'number' ? body.max_tokens : null;
  return {
    model: body.model,
    instructions: instructions.join('\n\n'),
    input,
    tools: [{ type: 'web_search' }],
    include: ['web_search_call.action.sources'],
    max_tool_calls: MAX_SEARCHES,
    stream: true,
    store: false, // nothing is kept at the vendor for later turns
    ...(cap ? { max_output_tokens: cap } : {}),
    ...(typeof body.safety_identifier === 'string' ? { safety_identifier: body.safety_identifier } : {}),
  };
}

const host = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/**
 * Puts each citation into the text as a link, right after the passage it
 * supports. OpenAI requires citations to be shown inline as clickable links.
 * Positions count Unicode code points; `end_index` is just past the passage.
 */
export function withCitations(text: string, annotations: any[]): string {
  const points = [...text];
  const cites = (Array.isArray(annotations) ? annotations : [])
    .filter((a) => a?.type === 'url_citation' && typeof a.url === 'string' && /^https?:\/\//.test(a.url) && Number.isInteger(a.end_index))
    .sort((a, b) => b.end_index - a.end_index);
  const placed = new Set<string>();
  for (const cite of cites) {
    const at = Math.min(Math.max(cite.end_index, 0), points.length);
    if (placed.has(`${at}|${cite.url}`)) continue;
    placed.add(`${at}|${cite.url}`);
    points.splice(at, 0, ` ([${host(cite.url).replace(/[[\]]/g, '')}](${cite.url.replace(/[()\s]/g, (ch: string) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}))`);
  }
  return points.join('');
}

/** Turns a Responses event stream into chat-completion chunks as it passes. */
export class ResearchStream {
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  private buffer = '';
  private id = '';
  private model = '';
  private text = '';
  private steps: string[] = [];
  private searching = new Set<string>();
  private usageSeen: any = null;
  private finish: string | null = null;
  private opened = false;
  /** Set once the vendor says the response is complete. */
  complete = false;
  /** Set if the vendor reported a failure. */
  failed = false;
  searches = 0;
  sources: Source[] = [];

  constructor(private includeUsage: boolean, private created: number, private fallbackId: string) {}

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

  private chunk(delta: Record<string, any>, finish: string | null = null): string {
    const chunk = { id: this.id || this.fallbackId, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finish }] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  }

  private open(response?: any): string {
    if (typeof response?.id === 'string') this.id ||= response.id;
    if (typeof response?.model === 'string') this.model ||= response.model;
    if (this.opened) return '';
    this.opened = true;
    return this.chunk({ role: 'assistant', content: '' });
  }

  private event(e: any): string {
    const type = typeof e?.type === 'string' ? e.type : '';
    if (type === 'response.created' || type === 'response.in_progress') return this.open(e.response);
    if (type === 'response.output_text.delta' && typeof e.delta === 'string' && e.delta) {
      this.text += e.delta;
      return this.open() + this.chunk({ content: e.delta });
    }
    // A search starting: by the item that announces it, or by its own progress events.
    const searchItem = type === 'response.output_item.added' && e.item?.type === 'web_search_call' ? String(e.item.id ?? e.output_index) : null;
    const searchEvent = type.startsWith('response.web_search_call.') ? String(e.item_id ?? e.output_index) : null;
    const search = searchItem ?? searchEvent;
    if (search !== null) {
      if (this.searching.has(search)) return '';
      this.searching.add(search);
      // What was said so far was a step on the way, not the answer.
      if (this.text.trim()) this.steps.push(this.text.trim());
      this.text = '';
      return this.open() + this.chunk({ tollgate_status: 'searching' });
    }
    if (type === 'response.completed' || type === 'response.incomplete') return this.open(e.response) + this.done(e.response, type === 'response.completed');
    if (type === 'response.failed' || type === 'error') {
      this.failed = true;
      const message = e.response?.error?.message ?? e.message ?? 'The research could not be completed.';
      return `data: ${JSON.stringify({ error: { message: String(message), type: 'api_error', param: null, code: 'api_error' } })}\n\n`;
    }
    return '';
  }

  /** Reads the finished response: usage, searches, sources, and the answer with its citations in place. */
  private done(response: any, completed: boolean): string {
    this.complete = completed;
    this.finish = completed ? 'stop' : 'length';
    this.usageSeen = response?.usage ?? null;
    const output: any[] = Array.isArray(response?.output) ? response.output : [];
    const calls = output.filter((item) => item?.type === 'web_search_call');
    const counted = response?.tool_usage?.web_search?.num_requests;
    this.searches = typeof counted === 'number' ? counted : calls.filter((c) => (c.action?.type ?? 'search') === 'search').length;

    // The answer is what was written after the last search.
    let lastCall = -1;
    output.forEach((item, i) => {
      if (item?.type === 'web_search_call') lastCall = i;
    });
    const parts = output.slice(lastCall + 1).filter((item) => item?.type === 'message').flatMap((item) => (Array.isArray(item.content) ? item.content : [])).filter((part) => part?.type === 'output_text' && typeof part.text === 'string');
    const cited = new Map<string, Source>();
    for (const part of parts) {
      for (const a of Array.isArray(part.annotations) ? part.annotations : []) {
        if (a?.type === 'url_citation' && typeof a.url === 'string' && /^https?:\/\//.test(a.url) && !cited.has(a.url)) cited.set(a.url, { url: a.url, title: typeof a.title === 'string' && a.title.trim() ? a.title.trim().slice(0, 200) : a.url });
      }
    }
    const found = new Map<string, Source>();
    for (const call of calls) {
      for (const s of Array.isArray(call.action?.sources) ? call.action.sources : []) {
        if (typeof s?.url === 'string' && /^https?:\/\//.test(s.url) && !found.has(s.url)) found.set(s.url, { url: s.url, title: host(s.url) });
      }
    }
    this.sources = [...(cited.size ? cited : found).values()].slice(0, 30);

    let out = '';
    if (parts.length) {
      const answer = parts.map((part) => withCitations(part.text, part.annotations)).join('');
      if (answer !== this.text) {
        this.text = answer;
        out += this.chunk({ tollgate_text: answer }); // the answer again, now with its citations in place
      }
    }
    if (this.sources.length) out += this.chunk({ sources: this.sources });
    return out;
  }

  /** The closing lines of the stream. */
  end(): Uint8Array {
    let out = this.opened ? this.chunk({}, this.finish ?? 'stop') : '';
    if (this.includeUsage && this.opened) {
      const u = this.usage();
      const prompt = u.input + u.cacheRead;
      out += `data: ${JSON.stringify({ id: this.id || this.fallbackId, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: { prompt_tokens: prompt, completion_tokens: u.output, total_tokens: prompt + u.output } })}\n\n`;
    }
    return this.encoder.encode(`${out}data: [DONE]\n\n`);
  }

  usage(): Usage {
    const total = Number(this.usageSeen?.input_tokens) || 0;
    const cached = Math.min(total, Number(this.usageSeen?.input_tokens_details?.cached_tokens) || 0);
    return { input: total - cached, output: Number(this.usageSeen?.output_tokens) || 0, cacheRead: cached, cacheWrite: 0 };
  }

  /** The reply, in the chat format, for storing. Null if nothing arrived. */
  reply(): Reply | null {
    if (!this.opened) return null;
    const steps = [...this.steps];
    const text = this.text.trim() || !steps.length ? this.text : steps.pop()!;
    return {
      message: { role: 'assistant', content: text }, vendorId: this.id || null, model: this.model || null, stopReason: this.finish,
      ...(steps.length ? { steps } : {}),
      ...(this.sources.length ? { sources: this.sources } : {}),
    };
  }
}

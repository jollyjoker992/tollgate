import type { Api } from './types';

/** The assistant's answer to one request, in the vendor's own message format. */
export interface Reply {
  message: Record<string, any>;
  vendorId: string | null;
  model: string | null;
  stopReason: string | null;
  /**
   * Files the model produced alongside the message (a file job). Stored with
   * the conversation; the message lists them under `tollgate_outputs`.
   */
  outputs?: { name: string; type: string; bytes: Uint8Array }[];
  /** Web pages a research reply drew on. Stored as `tollgate_sources`. */
  sources?: { url: string; title: string }[];
  /** What the model said before each run of code in a file job. Stored as `tollgate_steps`. */
  steps?: string[];
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Reads the reply out of a complete (non-streamed) response body. */
export function replyFromBody(api: Api, body: any): Reply | null {
  if (!body || typeof body !== 'object') return null;
  if (api === 'messages') {
    if (!Array.isArray(body.content)) return null;
    return {
      message: { role: 'assistant', content: body.content },
      vendorId: str(body.id),
      model: str(body.model),
      stopReason: str(body.stop_reason),
    };
  }
  const choice = Array.isArray(body.choices) ? body.choices[0] : null;
  if (!choice?.message || typeof choice.message !== 'object') return null;
  return { message: choice.message, vendorId: str(body.id), model: str(body.model), stopReason: str(choice.finish_reason) };
}

/**
 * Rebuilds the reply from a stream's events, giving the same message a
 * non-streamed response would have carried. Feed it every parsed event.
 */
export class ReplyCollector {
  private vendorId: string | null = null;
  private model: string | null = null;
  private stopReason: string | null = null;

  // Anthropic: content blocks by index; tool input arrives as JSON text.
  private blocks: any[] = [];
  private inputJson: (string | undefined)[] = [];

  // OpenAI
  private text = '';
  private refusal = '';
  private toolCalls: any[] = [];
  /** Generated images, as some OpenAI-compatible vendors stream them. */
  private images: any[] = [];
  private sawChoice = false;

  constructor(private api: Api) {}

  event(event: any): void {
    if (this.api === 'messages') this.anthropic(event);
    else this.openai(event);
  }

  result(): Reply | null {
    const common = { vendorId: this.vendorId, model: this.model, stopReason: this.stopReason };
    if (this.api === 'messages') {
      // A stream cut mid-block leaves tool input unparsed: close it off.
      this.inputJson.forEach((_, i) => this.closeInput(i));
      const content = this.blocks.filter(Boolean);
      return content.length ? { message: { role: 'assistant', content }, ...common } : null;
    }
    if (!this.sawChoice) return null;
    const message: Record<string, any> = { role: 'assistant', content: this.text || null };
    if (this.refusal) message.refusal = this.refusal;
    const calls = this.toolCalls.filter(Boolean);
    if (calls.length) message.tool_calls = calls;
    if (this.images.length) message.images = this.images;
    return { message, ...common };
  }

  private closeInput(index: number): void {
    const json = this.inputJson[index];
    const block = this.blocks[index];
    if (json === undefined || !block) return;
    this.inputJson[index] = undefined;
    try {
      block.input = json ? JSON.parse(json) : {};
    } catch {
      block.input = {};
    }
  }

  private anthropic(e: any): void {
    const i = e.index;
    switch (e.type) {
      case 'message_start':
        this.vendorId = str(e.message?.id);
        this.model = str(e.message?.model);
        break;
      case 'content_block_start':
        if (typeof i === 'number' && e.content_block) {
          this.blocks[i] = { ...e.content_block };
          if ('input' in e.content_block) this.inputJson[i] = '';
        }
        break;
      case 'content_block_delta': {
        const block = this.blocks[i];
        const d = e.delta;
        if (!block || !d) break;
        if (d.type === 'text_delta') block.text = (block.text ?? '') + (d.text ?? '');
        else if (d.type === 'thinking_delta') block.thinking = (block.thinking ?? '') + (d.thinking ?? '');
        else if (d.type === 'signature_delta') block.signature = d.signature;
        else if (d.type === 'citations_delta') (block.citations ??= []).push(d.citation);
        else if (d.type === 'input_json_delta') this.inputJson[i] = (this.inputJson[i] ?? '') + (d.partial_json ?? '');
        break;
      }
      case 'content_block_stop':
        if (typeof i === 'number') this.closeInput(i);
        break;
      case 'message_delta':
        if (e.delta?.stop_reason) this.stopReason = str(e.delta.stop_reason);
        break;
    }
  }

  private openai(e: any): void {
    this.vendorId ??= str(e.id);
    this.model ??= str(e.model);
    const choice = Array.isArray(e.choices) ? e.choices[0] : null;
    if (!choice) return;
    this.sawChoice = true;
    if (choice.finish_reason) this.stopReason = str(choice.finish_reason);
    const d = choice.delta;
    if (!d) return;
    if (typeof d.content === 'string') this.text += d.content;
    if (typeof d.refusal === 'string') this.refusal += d.refusal;
    if (Array.isArray(d.images)) this.images.push(...d.images);
    if (!Array.isArray(d.tool_calls)) return;
    for (const part of d.tool_calls) {
      const i = typeof part?.index === 'number' ? part.index : 0;
      const call = (this.toolCalls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (part.id) call.id = part.id;
      if (part.type) call.type = part.type;
      if (part.function?.name) call.function.name += part.function.name;
      if (part.function?.arguments) call.function.arguments += part.function.arguments;
    }
  }
}

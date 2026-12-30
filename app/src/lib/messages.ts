import type { DocFile } from './documents';
import type { ChatMessage, Part, WireMessage } from './types';

let counter = 0;
export const newKey = (): string => `m${Date.now().toString(36)}${(counter++).toString(36)}`;

const showable = (url: unknown): url is string => typeof url === 'string' && /^(data:image\/|https?:\/\/)/.test(url);

/**
 * A document travels as its own text part, wrapped so the app can tell it
 * from what the user typed and show it as an attachment again later.
 */
const FILE_PART = /^<file name="([^"\n]*)">\n([\s\S]*)\n<\/file>$/;
const filePart = (file: DocFile): Part => ({ type: 'text', text: `<file name="${file.name.replace(/["<>\r\n]/g, '_')}">\n${file.text}\n</file>` });

/** A new message from the user: images first (as vendors recommend), then documents, then the text. */
export function userMessage(text: string, images: string[], files: DocFile[] = []): ChatMessage {
  const content: string | Part[] =
    images.length || files.length
      ? [...images.map((url): Part => ({ type: 'image_url', image_url: { url } })), ...files.map(filePart), ...(text ? [{ type: 'text', text } as Part] : [])]
      : text;
  return { key: newKey(), role: 'user', text, images, files, lostImages: 0, state: 'done', wire: { role: 'user', content } };
}

export function assistantMessage(text: string, images: string[], state: ChatMessage['state'], model?: string | null): ChatMessage {
  return { key: newKey(), role: 'assistant', text, images, files: [], lostImages: 0, state, model, wire: { role: 'assistant', content: text } };
}

/**
 * Turns a stored message into one the app can show. System and tool messages
 * have nothing to show and give null. An image reference the browser cannot
 * load (a file the gateway no longer stores) is counted, not shown.
 */
export function fromWire(wire: WireMessage, model?: string | null, complete = true): ChatMessage | null {
  if (wire.role !== 'user' && wire.role !== 'assistant') return null;
  const texts: string[] = [];
  const files: DocFile[] = [];
  const urls: unknown[] = [];
  if (typeof wire.content === 'string') texts.push(wire.content);
  else if (Array.isArray(wire.content)) {
    for (const part of wire.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const file = wire.role === 'user' ? FILE_PART.exec(part.text) : null;
        if (file) files.push({ name: file[1]!, text: file[2]! });
        else texts.push(part.text);
      }
      else if (part?.type === 'image_url') urls.push(part.image_url?.url);
    }
  }
  if (Array.isArray(wire.images)) for (const image of wire.images) urls.push(image?.image_url?.url);

  const images = urls.filter(showable);
  return {
    key: newKey(),
    role: wire.role,
    text: texts.join('\n\n'),
    images,
    files,
    lostImages: urls.length - images.length,
    state: complete ? 'done' : 'stopped',
    model: wire.role === 'assistant' ? model : undefined,
    wire,
  };
}

/** The history to send: every finished message, exactly as first sent or received. */
export function toHistory(messages: ChatMessage[]): WireMessage[] {
  return messages.filter((m) => m.state !== 'error' && (m.role === 'user' || m.text || m.images.length)).map((m) => m.wire);
}

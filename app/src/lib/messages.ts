import type { DocFile } from './documents';
import type { ChatMessage, OutputFile, Part, WireMessage } from './types';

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

/**
 * A file sent as it is, for the model to work on with code. Its bytes go once,
 * with the turn; what stays in the conversation is this note of its name.
 */
const SENT_PART = /^<attached-file name="([^"\n]*)" bytes="(\d+)" note="sent once as a real file to be worked on with code; not kept"\/>$/;
const sentPart = (file: { name: string; size: number }): Part => ({
  type: 'text',
  text: `<attached-file name="${file.name.replace(/["<>\r\n]/g, '_')}" bytes="${file.size}" note="sent once as a real file to be worked on with code; not kept"/>`,
});

/**
 * A message whose files go to the model as real files (a file job). The
 * request carries the files right after these parts; the gateway takes them
 * out, so what it stores is exactly this message.
 */
export function jobMessage(text: string, images: string[], sent: { name: string; size: number }[]): ChatMessage {
  const content: Part[] = [...images.map((url): Part => ({ type: 'image_url', image_url: { url } })), ...sent.map(sentPart), ...(text ? [{ type: 'text', text } as Part] : [])];
  return { key: newKey(), role: 'user', text, images, files: [], sent, lostImages: 0, state: 'done', wire: { role: 'user', content } };
}

/** The request form of a job message: the same parts, with the real files (as data URLs) placed before the typed text. */
export function withJobFiles(wire: WireMessage, files: { name: string; dataUrl: string }[]): WireMessage {
  const parts = wire.content as Part[];
  const at = parts.findLastIndex((p) => p.type === 'text' && SENT_PART.test(p.text)) + 1;
  const real = files.map((f) => ({ type: 'file', file: { filename: f.name, file_data: f.dataUrl } })) as unknown as Part[];
  return { ...wire, content: [...parts.slice(0, at), ...real, ...parts.slice(at)] };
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
  const sent: { name: string; size: number }[] = [];
  if (typeof wire.content === 'string') texts.push(wire.content);
  else if (Array.isArray(wire.content)) {
    for (const part of wire.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const file = wire.role === 'user' ? FILE_PART.exec(part.text) : null;
        const job = wire.role === 'user' ? SENT_PART.exec(part.text) : null;
        if (file) files.push({ name: file[1]!, text: file[2]! });
        else if (job) sent.push({ name: job[1]!, size: Number(job[2]) });
        else texts.push(part.text);
      }
      else if (part?.type === 'image_url') urls.push(part.image_url?.url);
    }
  }
  if (Array.isArray(wire.images)) for (const image of wire.images) urls.push(image?.image_url?.url);

  // Files the model produced are listed beside the message; they are not part of what is sent back as history.
  const { tollgate_outputs: listed, tollgate_steps: noted, tollgate_sources: cited, ...message } = wire;
  const sources = Array.isArray(cited) ? cited.filter((s) => typeof s?.url === 'string' && /^https?:\/\//.test(s.url)).map((s) => ({ url: s.url as string, title: String(s.title || s.url) })) : [];
  const steps = Array.isArray(noted) ? noted.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : [];
  const outputs: OutputFile[] = Array.isArray(listed)
    ? listed.filter((o) => typeof o?.name === 'string' && typeof o?.file_id === 'string').map((o) => ({ name: o.name, type: String(o.type ?? ''), id: o.file_id }))
    : [];

  const images = urls.filter(showable);
  return {
    key: newKey(),
    role: wire.role,
    text: texts.join('\n\n'),
    images,
    files,
    ...(sent.length ? { sent } : {}),
    ...(outputs.length ? { outputs } : {}),
    ...(steps.length ? { steps } : {}),
    ...(sources.length ? { sources } : {}),
    lostImages: urls.length - images.length,
    state: complete ? 'done' : 'stopped',
    model: wire.role === 'assistant' ? model : undefined,
    wire: listed === undefined && noted === undefined && cited === undefined ? wire : (message as WireMessage),
  };
}

/**
 * How each stored user message was sent is not stored; it shows in the reply
 * that followed (sources mean research, a picture with no text means an image
 * request). Knowing it lets "Try again" ask the same way.
 */
export function withModes(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m, i) => {
    const reply = messages[i + 1];
    if (m.role !== 'user' || reply?.role !== 'assistant') return m;
    const mode = reply.sources?.length ? 'research' : reply.images.length && !reply.text ? 'image' : undefined;
    return mode ? { ...m, mode } : m;
  });
}

/** The history to send: every finished message, exactly as first sent or received. */
export function toHistory(messages: ChatMessage[]): WireMessage[] {
  return messages.filter((m) => m.state !== 'error' && (m.role === 'user' || m.text || m.images.length)).map((m) => m.wire);
}

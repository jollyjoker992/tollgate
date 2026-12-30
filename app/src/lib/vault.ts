import { ApiError } from './api';
import { decryptBytes, decryptJson, encryptBytes, encryptJson, fileId, fromBase64, isKeyRecord, toBase64, type KeyRecord, type Keys } from './crypto';
import { strings } from './i18n';
import { newKey } from './messages';
import type { ChatMessage, ConversationMeta, Part, Session, WireMessage } from './types';

/**
 * The app's side of encrypted storage: turns conversations into ciphertext
 * before they go to the server's vault, and back when they are read.
 */
export interface Vault {
  session: Session;
  keys: Keys;
  userId: string;
}

/** What is kept, encrypted, about a conversation besides its messages. */
export interface Details {
  title: string;
  model: string | null;
  /** The custom instructions the conversation started with, if any. */
  system: WireMessage | null;
}

interface StoredImage {
  id: string;
  type: string;
}
/** A message as it is encrypted: the app's message, with each image replaced by the id of its (separately encrypted) file. */
type StoredMessage = Omit<ChatMessage, 'key' | 'images'> & { images: StoredImage[] };

const REF = 'vault:';
const DATA_URL = /^data:([^;,]+);base64,(.+)$/s;

async function call(v: Vault, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${v.session.server}/v1/vault${path}`, { ...init, headers: { 'x-api-key': v.session.key, ...init.headers } });
  } catch {
    throw new ApiError(0, strings().unreachable);
  }
  if (res.status === 401) throw new ApiError(401, strings().keyExpired);
  if (res.status === 413) throw new ApiError(413, strings().messageTooLarge);
  if (!res.ok && res.status !== 404) throw new ApiError(res.status, res.status >= 500 ? strings().serviceTrouble : strings().serverError(res.status));
  return res;
}
const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

// ---- the key record -----------------------------------------------------------------

export async function fetchKeyRecord(session: Session): Promise<KeyRecord | null> {
  const res = await call({ session } as Vault, '/key');
  const stored = (await res.json()).record;
  if (typeof stored !== 'string') return null;
  const record = JSON.parse(stored);
  if (!isKeyRecord(record)) throw new ApiError(0, strings().keyRecordDamaged);
  return record;
}

export async function saveKeyRecord(session: Session, record: KeyRecord): Promise<void> {
  await call({ session } as Vault, '/key', { method: 'PUT', ...json({ record: JSON.stringify(record) }) });
}

// ---- contexts: what each piece of ciphertext is bound to ---------------------------------

const detailsContext = (v: Vault, id: string) => `${v.userId}|${id}|details`;
const messageContext = (v: Vault, id: string, seq: number) => `${v.userId}|${id}|${seq}`;
const fileContext = (v: Vault, id: string) => `${v.userId}|file|${id}`;

// ---- files -------------------------------------------------------------------------------

/** Ids of files known to be on the server, so the same image is not uploaded again in one visit. */
const uploaded = new Set<string>();

async function storeImage(v: Vault, dataUrl: string): Promise<StoredImage | null> {
  const match = DATA_URL.exec(dataUrl);
  if (!match) return null;
  const bytes = fromBase64(match[2]!);
  const id = await fileId(v.keys, bytes);
  if (!uploaded.has(`${v.userId}|${id}`)) {
    const sealed = await encryptBytes(v.keys, bytes, fileContext(v, id));
    await call(v, `/files/${id}`, { method: 'PUT', body: sealed as unknown as BodyInit, headers: { 'content-type': 'application/octet-stream' } });
    uploaded.add(`${v.userId}|${id}`);
  }
  return { id, type: match[1]! };
}

/** The image as a data URL, or null if the server no longer has it (or it does not decrypt). */
async function loadImage(v: Vault, image: StoredImage): Promise<string | null> {
  try {
    const res = await call(v, `/files/${image.id}`);
    if (res.status === 404) return null;
    const bytes = await decryptBytes(v.keys, new Uint8Array(await res.arrayBuffer()), fileContext(v, image.id));
    uploaded.add(`${v.userId}|${image.id}`);
    return `data:${image.type};base64,${toBase64(bytes)}`;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    return null;
  }
}

// ---- messages ----------------------------------------------------------------------------

const isImagePart = (part: Part): part is Extract<Part, { type: 'image_url' }> => part?.type === 'image_url';

/** Takes the images out of a message, storing each as an encrypted file. */
async function seal(v: Vault, message: ChatMessage): Promise<{ stored: StoredMessage; files: string[] }> {
  const { key: _key, images: shown, ...rest } = message;
  const images: StoredImage[] = [];
  const byUrl = new Map<string, StoredImage>();
  for (const url of shown) {
    const image = await storeImage(v, url);
    if (image) {
      images.push(image);
      byUrl.set(url, image);
    }
  }
  const content = Array.isArray(rest.wire.content)
    ? rest.wire.content.map((part) => (isImagePart(part) && byUrl.has(part.image_url.url) ? { ...part, image_url: { ...part.image_url, url: REF + byUrl.get(part.image_url.url)!.id } } : part))
    : rest.wire.content;
  return { stored: { ...rest, wire: { ...rest.wire, content }, images }, files: images.map((i) => i.id) };
}

/** Puts a stored message's images back. One the server no longer has is counted as lost. */
async function unseal(v: Vault, stored: StoredMessage): Promise<ChatMessage> {
  const urls = new Map<string, string>();
  await Promise.all(
    stored.images.map(async (image) => {
      const url = await loadImage(v, image);
      if (url) urls.set(image.id, url);
    }),
  );
  const images = stored.images.map((i) => urls.get(i.id)).filter((u): u is string => Boolean(u));
  const content = Array.isArray(stored.wire.content)
    ? stored.wire.content.flatMap((part): Part[] => {
        if (!isImagePart(part) || !part.image_url.url.startsWith(REF)) return [part];
        const url = urls.get(part.image_url.url.slice(REF.length));
        return url ? [{ ...part, image_url: { ...part.image_url, url } }] : [];
      })
    : stored.wire.content;
  return { ...stored, key: newKey(), images, lostImages: stored.lostImages + (stored.images.length - images.length), wire: { ...stored.wire, content } };
}

// ---- conversations -------------------------------------------------------------------------

interface Row {
  id: string;
  meta: string;
  message_count: number;
  updated_at: number;
}

async function readDetails(v: Vault, row: Row): Promise<Details> {
  try {
    return await decryptJson<Details>(v.keys, row.meta, detailsContext(v, row.id));
  } catch {
    return { title: strings().unreadableChat, model: null, system: null };
  }
}

/** Every conversation, newest first, with its title decrypted. */
export async function listConversations(v: Vault): Promise<ConversationMeta[]> {
  const all: ConversationMeta[] = [];
  for (let before: number | null = null; ; ) {
    const page: { conversations: Row[]; next_before: number | null } = await (await call(v, `/conversations?limit=200${before ? `&before=${before}` : ''}`)).json();
    for (const row of page.conversations) {
      const details = await readDetails(v, row);
      all.push({ id: row.id, title: details.title, model: details.model, message_count: row.message_count, updated_at: row.updated_at });
    }
    before = page.next_before;
    if (!before) return all;
  }
}

export async function loadConversation(v: Vault, id: string): Promise<{ details: Details; messages: ChatMessage[] } | null> {
  const res = await call(v, `/conversations/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  const row: Row & { messages: { seq: number; body: string }[] } = await res.json();
  const details = await readDetails(v, row);
  const messages: ChatMessage[] = [];
  for (const { seq, body } of row.messages) {
    try {
      messages.push(await unseal(v, await decryptJson<StoredMessage>(v.keys, body, messageContext(v, id, seq))));
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // A message that does not decrypt (damaged, or moved from elsewhere) is shown as such, not dropped silently.
      messages.push({ key: newKey(), role: 'assistant', text: '', images: [], files: [], lostImages: 0, state: 'error', error: strings().unreadableMessage, wire: { role: 'assistant', content: '' } });
    }
  }
  return { details, messages };
}

/**
 * Saves a conversation. Messages before `keep` are already stored and stay;
 * the ones from `keep` on are encrypted and replace whatever was stored there.
 */
export async function saveConversation(v: Vault, id: string, details: Details, messages: ChatMessage[], keep: number): Promise<void> {
  const out: { seq: number; body: string; files: string[] }[] = [];
  for (let seq = keep; seq < messages.length; seq++) {
    const { stored, files } = await seal(v, messages[seq]!);
    out.push({ seq, body: await encryptJson(v.keys, stored, messageContext(v, id, seq)), files });
  }
  await call(v, `/conversations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    ...json({ meta: await encryptJson(v.keys, details, detailsContext(v, id)), keep, messages: out }),
  });
}

export async function saveDetails(v: Vault, id: string, details: Details): Promise<void> {
  await call(v, `/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', ...json({ meta: await encryptJson(v.keys, details, detailsContext(v, id)) }) });
}

/** The details of one conversation, for changing one of them (a rename). */
export async function loadDetails(v: Vault, id: string): Promise<Details | null> {
  const res = await call(v, `/conversations/${encodeURIComponent(id)}`);
  return res.status === 404 ? null : readDetails(v, await res.json());
}

export const removeConversation = async (v: Vault, id: string): Promise<void> => void (await call(v, `/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }));
export const removeEverything = async (v: Vault): Promise<void> => void (await call(v, '/conversations', { method: 'DELETE' }));

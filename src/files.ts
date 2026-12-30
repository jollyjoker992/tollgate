/**
 * Inline files in messages. Vendors carry files as base64 inside the JSON:
 *
 *   Anthropic   { "type": "base64", "media_type": "image/png", "data": "<base64>" }
 *   OpenAI      "data:image/png;base64,<base64>"   (image_url.url, file.file_data, …)
 *   OpenAI      { "input_audio": { "data": "<base64>", "format": "wav" } }
 *
 * For storage each is swapped for a small reference carrying the file's id
 * (the SHA-256 of its bytes), and swapped back when a conversation is read
 * with its files inline:
 *
 *   Anthropic   { "type": "tollgate_file", "file_id": "<id>", "media_type": "image/png", "bytes": 1234 }
 *   data URL    "tollgate-file:<id>"
 *   raw base64  "tollgate-file-raw:<id>"
 *
 * A file that could not be stored (over the user's storage limit) keeps its
 * reference, with the id prefixed "unstored-".
 */

/** Smaller payloads stay inline: not worth a separate object. */
const MIN_BASE64_CHARS = 4096;
const DATA_URL = /^data:([^;,]{1,100});base64,/;

export const REF = 'tollgate-file:';
export const RAW_REF = 'tollgate-file-raw:';
export const REF_TYPE = 'tollgate_file';
export const UNSTORED = 'unstored-';
const FILE_ID = /^[0-9a-f]{64}$/;

export interface ExtractedFile {
  hash: string;
  mediaType: string;
  data: Uint8Array;
}

export interface LoadedFile {
  mediaType: string;
  base64: string;
}

export const isFileId = (id: string): boolean => FILE_ID.test(id);
export const fileKey = (userId: string, hash: string): string => `${userId}/${hash}`;

export function decodeBase64(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function toFile(base64: string, mediaType: string): Promise<ExtractedFile | null> {
  const data = decodeBase64(base64);
  if (!data || !data.length) return null;
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { hash, mediaType: mediaType.trim().toLowerCase().slice(0, 100) || 'application/octet-stream', data };
}

/**
 * Returns a copy of `message` with every inline file replaced by a reference,
 * plus the files taken out. Anything that is not valid base64 is left as is.
 */
export async function extractFiles(message: unknown): Promise<{ message: unknown; files: ExtractedFile[] }> {
  const files: ExtractedFile[] = [];

  const walk = async (value: unknown): Promise<unknown> => {
    if (typeof value === 'string') {
      if (value.length < MIN_BASE64_CHARS) return value;
      const match = DATA_URL.exec(value.slice(0, 160));
      if (!match) return value;
      const file = await toFile(value.slice(match[0].length), match[1]!);
      if (!file) return value;
      files.push(file);
      return REF + file.hash;
    }
    if (Array.isArray(value)) {
      const out = [];
      for (const item of value) out.push(await walk(item));
      return out;
    }
    if (!value || typeof value !== 'object') return value;

    const obj = value as Record<string, any>;
    if (obj.type === 'base64' && typeof obj.data === 'string' && typeof obj.media_type === 'string' && obj.data.length >= MIN_BASE64_CHARS) {
      const file = await toFile(obj.data, obj.media_type);
      if (file) {
        files.push(file);
        return { type: REF_TYPE, file_id: file.hash, media_type: file.mediaType, bytes: file.data.length };
      }
    }

    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(obj)) {
      if (key === 'input_audio' && child && typeof child.data === 'string' && child.data.length >= MIN_BASE64_CHARS) {
        const file = await toFile(child.data, `audio/${typeof child.format === 'string' ? child.format : 'wav'}`);
        if (file) {
          files.push(file);
          out[key] = { ...child, data: RAW_REF + file.hash };
          continue;
        }
      }
      out[key] = await walk(child);
    }
    return out;
  };

  return { message: await walk(message), files };
}

/** Returns a copy of `message` with each reference to a loaded file turned back into its base64 form. */
export function restoreFiles(message: unknown, files: Map<string, LoadedFile>): unknown {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (value.startsWith(RAW_REF)) return files.get(value.slice(RAW_REF.length))?.base64 ?? value;
      if (value.startsWith(REF)) {
        const file = files.get(value.slice(REF.length));
        return file ? `data:${file.mediaType};base64,${file.base64}` : value;
      }
      return value;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    const obj = value as Record<string, any>;
    if (obj.type === REF_TYPE && typeof obj.file_id === 'string') {
      const file = files.get(obj.file_id);
      return file ? { type: 'base64', media_type: file.mediaType, data: file.base64 } : obj;
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, walk(v)]));
  };
  return walk(message);
}

/** Deletes a user's files that no stored message uses any more. */
export async function collectUnusedFiles(db: D1Database, bucket: R2Bucket, userId: string): Promise<void> {
  const { results } = await db
    .prepare(
      `DELETE FROM files WHERE user_id = ?1
         AND hash NOT IN (SELECT hash FROM message_files WHERE user_id = ?1)
       RETURNING hash`,
    )
    .bind(userId)
    .all<{ hash: string }>();
  await deleteObjects(bucket, userId, results.map((r) => r.hash));
}

export async function deleteObjects(bucket: R2Bucket, userId: string, hashes: string[]): Promise<void> {
  for (let i = 0; i < hashes.length; i += 1000) {
    await bucket.delete(hashes.slice(i, i + 1000).map((hash) => fileKey(userId, hash)));
  }
}

export async function storageUsed(db: D1Database, userId: string): Promise<number> {
  // Plain files from stored conversations and encrypted files in the vault share one limit.
  const row = await db
    .prepare(
      `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM files WHERE user_id = ?1)
            + (SELECT COALESCE(SUM(bytes), 0) FROM vault_files WHERE user_id = ?1) AS used`,
    )
    .bind(userId)
    .first<{ used: number }>();
  return row?.used ?? 0;
}

export interface FilePlan {
  /** Ids of this turn's files that are (now) stored. Any other file of the turn was not kept. */
  stored: Set<string>;
  /** Database changes to run together with the turn's messages. */
  statements: D1PreparedStatement[];
  /** Ids of older files removed to make room; delete their bytes once the statements have run. */
  evicted: string[];
}

/**
 * Stores the files of the messages being saved, within the user's storage
 * limit. A file the user already has is not stored again. When there is no
 * room, the user's oldest files are deleted to make it, but never a file
 * this same turn uses. A file larger than what that can free is not kept.
 *
 * A message that used a deleted file keeps its reference and is marked
 * truncated; the file no longer appears in its `files` list.
 */
export async function storeFiles(
  db: D1Database,
  bucket: R2Bucket,
  userId: string,
  limit: number,
  now: number,
  files: ExtractedFile[],
): Promise<FilePlan> {
  const plan: FilePlan = { stored: new Set(), statements: [], evicted: [] };
  const wanted = new Map(files.map((f) => [f.hash, f]));
  if (!wanted.size) return plan;

  const { results: existing } = await db
    .prepare('SELECT hash, bytes FROM files WHERE user_id = ? ORDER BY created_at, hash')
    .bind(userId)
    .all<{ hash: string; bytes: number }>();
  const have = new Set(existing.map((r) => r.hash));
  let used = existing.reduce((sum, r) => sum + r.bytes, 0);
  const evictable = existing.filter((r) => !wanted.has(r.hash)); // oldest first
  let freeable = evictable.reduce((sum, r) => sum + r.bytes, 0);

  for (const file of wanted.values()) {
    if (have.has(file.hash)) {
      plan.stored.add(file.hash);
      continue;
    }
    const size = file.data.length;
    if (used - freeable + size > limit) continue; // would not fit even with every older file gone

    while (used + size > limit) {
      const oldest = evictable.shift()!;
      used -= oldest.bytes;
      freeable -= oldest.bytes;
      plan.evicted.push(oldest.hash);
      plan.statements.push(
        db
          .prepare(
            `UPDATE messages SET truncated = 1 WHERE user_id = ?1 AND (conversation_id, seq) IN
               (SELECT conversation_id, seq FROM message_files WHERE user_id = ?1 AND hash = ?2)`,
          )
          .bind(userId, oldest.hash),
        db.prepare('DELETE FROM message_files WHERE user_id = ? AND hash = ?').bind(userId, oldest.hash),
        db.prepare('DELETE FROM files WHERE user_id = ? AND hash = ?').bind(userId, oldest.hash),
      );
    }

    await bucket.put(fileKey(userId, file.hash), file.data, { httpMetadata: { contentType: file.mediaType } });
    used += size;
    plan.stored.add(file.hash);
    plan.statements.push(
      db
        .prepare('INSERT OR IGNORE INTO files (user_id, hash, media_type, bytes, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(userId, file.hash, file.mediaType, size, now),
    );
  }
  return plan;
}

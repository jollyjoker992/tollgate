import { Hono } from 'hono';
import { errorResponse } from './errors';
import type { AppEnv } from './types';

/**
 * The vault API: storage for conversations and files the client encrypted.
 * Everything in `record`, `meta`, `body` and the file bytes is ciphertext to
 * this server. Each user reaches only their own rows.
 */
export const vault = new Hono<AppEnv>();

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const FILE_ID = /^[0-9a-f]{32,64}$/;
const MAX_KEY_RECORD = 4_000;
const MAX_META = 8_000;
/** D1 holds at most 2 MB per value. */
const MAX_MESSAGE = 1_500_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** An uploaded file is linked to its message a moment later; do not collect it in between. */
const UNLINKED_GRACE_MS = 10 * 60_000;

const invalid = (message: string) => errorResponse('chat', 400, 'invalid_request_error', message);
const notFound = (what: string) => errorResponse('chat', 404, 'not_found_error', `${what} not found.`);
const tooLarge = (message: string) => errorResponse('chat', 413, 'request_too_large', message);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const fileKey = (userId: string, id: string) => `vault/${userId}/${id}`;

async function removeObjects(bucket: R2Bucket, userId: string, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 1000) await bucket.delete(ids.slice(i, i + 1000).map((id) => fileKey(userId, id)));
}

/** Deletes a user's vault files that no message refers to (and that are not freshly uploaded). */
async function collectUnused(db: D1Database, bucket: R2Bucket, userId: string, now: number): Promise<void> {
  const { results } = await db
    .prepare(
      `DELETE FROM vault_files WHERE user_id = ?1 AND created_at < ?2
         AND id NOT IN (SELECT file_id FROM vault_message_files WHERE user_id = ?1)
       RETURNING id`,
    )
    .bind(userId, now - UNLINKED_GRACE_MS)
    .all<{ id: string }>();
  await removeObjects(bucket, userId, results.map((r) => r.id));
}

/** Everything a user has in the vault, for deleting the user. */
export async function purgeVault(db: D1Database, bucket: R2Bucket, userId: string): Promise<void> {
  const { results } = await db.prepare('SELECT id FROM vault_files WHERE user_id = ?').bind(userId).all<{ id: string }>();
  await db.batch(
    ['vault_message_files', 'vault_messages', 'vault_conversations', 'vault_files', 'vault_keys'].map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId),
    ),
  );
  await removeObjects(bucket, userId, results.map((r) => r.id));
}

// ---- the locked content key -------------------------------------------------------

vault.get('/key', async (c) => {
  const row = await c.env.DB.prepare('SELECT record, updated_at FROM vault_keys WHERE user_id = ?').bind(c.get('auth').user.id).first();
  // No key yet is an ordinary answer (a new user), not an error.
  return c.json(row ?? { record: null });
});

vault.put('/key', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  if (!text(body?.record, MAX_KEY_RECORD)) return invalid('"record" must be a non-empty string.');
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO vault_keys (user_id, record, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`,
  )
    .bind(c.get('auth').user.id, body.record, now, now)
    .run();
  return c.json({ saved: true });
});

// ---- conversations ------------------------------------------------------------------

vault.get('/conversations', async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 100, 1), 200);
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  const { results } = await c.env.DB.prepare(
    `SELECT id, meta, message_count, created_at, updated_at FROM vault_conversations
     WHERE user_id = ? AND updated_at < ? ORDER BY updated_at DESC LIMIT ?`,
  )
    .bind(c.get('auth').user.id, before, limit)
    .all<{ updated_at: number }>();
  return c.json({ conversations: results, next_before: results.length === limit ? results.at(-1)!.updated_at : null });
});

vault.get('/conversations/:id', async (c) => {
  const key = [c.get('auth').user.id, c.req.param('id')] as const;
  const [conversation, messages] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id, meta, message_count, created_at, updated_at FROM vault_conversations WHERE user_id = ? AND id = ?').bind(...key),
    c.env.DB.prepare('SELECT seq, body FROM vault_messages WHERE user_id = ? AND conversation_id = ? ORDER BY seq').bind(...key),
  ]);
  const row = conversation?.results[0];
  return row ? c.json({ ...row, messages: messages?.results ?? [] }) : notFound('Conversation');
});

/**
 * Saves a conversation: its (encrypted) details, and its messages from
 * position `keep` on. Messages before `keep` are left as they are; anything
 * stored from `keep` on is replaced, which is how an edit or a retry rewrites
 * the tail.
 */
vault.put('/conversations/:id', async (c) => {
  const userId = c.get('auth').user.id;
  const id = c.req.param('id');
  if (!ID.test(id)) return invalid('The conversation id must be 8-64 letters, digits, "-" or "_".');
  const body: any = await c.req.json().catch(() => null);
  if (!text(body?.meta, MAX_META)) return invalid('"meta" must be a non-empty string.');
  if (!Number.isInteger(body.keep) || body.keep < 0) return invalid('"keep" must be a whole number of messages to keep.');
  if (!Array.isArray(body.messages)) return invalid('"messages" must be an array.');

  const key = [userId, id] as const;
  const now = Date.now();
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO vault_conversations (user_id, id, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, id) DO UPDATE SET meta = excluded.meta, updated_at = excluded.updated_at`,
    ).bind(...key, body.meta, now, now),
    c.env.DB.prepare('DELETE FROM vault_messages WHERE user_id = ? AND conversation_id = ? AND seq >= ?').bind(...key, body.keep),
    c.env.DB.prepare('DELETE FROM vault_message_files WHERE user_id = ? AND conversation_id = ? AND seq >= ?').bind(...key, body.keep),
  ];
  for (const [i, message] of body.messages.entries()) {
    if (message?.seq !== body.keep + i) return invalid('Message positions must follow on from "keep", in order.');
    if (typeof message.body !== 'string' || !message.body) return invalid('Each message needs a "body".');
    if (message.body.length > MAX_MESSAGE) return tooLarge('A message is too large to store.');
    statements.push(c.env.DB.prepare('INSERT INTO vault_messages (user_id, conversation_id, seq, body) VALUES (?, ?, ?, ?)').bind(...key, message.seq, message.body));
    for (const fileId of Array.isArray(message.files) ? message.files : []) {
      if (typeof fileId !== 'string' || !FILE_ID.test(fileId)) return invalid('File ids must be 32-64 hex characters.');
      statements.push(c.env.DB.prepare('INSERT OR IGNORE INTO vault_message_files (user_id, conversation_id, seq, file_id) VALUES (?, ?, ?, ?)').bind(...key, message.seq, fileId));
    }
  }
  statements.push(
    c.env.DB.prepare(
      `UPDATE vault_conversations SET message_count = (SELECT COUNT(*) FROM vault_messages WHERE user_id = ?1 AND conversation_id = ?2)
       WHERE user_id = ?1 AND id = ?2`,
    ).bind(...key),
  );
  await c.env.DB.batch(statements);
  await collectUnused(c.env.DB, c.env.FILES, userId, now);
  return c.json({ id, updated_at: now });
});

/** Replaces the encrypted details (a rename) without touching the messages or the order. */
vault.patch('/conversations/:id', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  if (!text(body?.meta, MAX_META)) return invalid('"meta" must be a non-empty string.');
  const res = await c.env.DB.prepare('UPDATE vault_conversations SET meta = ? WHERE user_id = ? AND id = ?')
    .bind(body.meta, c.get('auth').user.id, c.req.param('id'))
    .run();
  return res.meta.changes ? c.json({ saved: true }) : notFound('Conversation');
});

vault.delete('/conversations/:id', async (c) => {
  const userId = c.get('auth').user.id;
  const key = [userId, c.req.param('id')] as const;
  const res = (
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM vault_message_files WHERE user_id = ? AND conversation_id = ?').bind(...key),
      c.env.DB.prepare('DELETE FROM vault_messages WHERE user_id = ? AND conversation_id = ?').bind(...key),
      c.env.DB.prepare('DELETE FROM vault_conversations WHERE user_id = ? AND id = ?').bind(...key),
    ])
  ).at(-1);
  if (!res?.meta.changes) return notFound('Conversation');
  // Deleting is deliberate, so its files go at once, not after the grace period.
  await collectUnused(c.env.DB, c.env.FILES, userId, Date.now() + UNLINKED_GRACE_MS);
  return c.json({ deleted: true });
});

/** Deletes every conversation and file the user has in the vault. Their key stays. */
vault.delete('/conversations', async (c) => {
  const userId = c.get('auth').user.id;
  const { results } = await c.env.DB.prepare('SELECT id FROM vault_files WHERE user_id = ?').bind(userId).all<{ id: string }>();
  await c.env.DB.batch(
    ['vault_message_files', 'vault_messages', 'vault_conversations', 'vault_files'].map((table) =>
      c.env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId),
    ),
  );
  await removeObjects(c.env.FILES, userId, results.map((r) => r.id));
  return c.json({ deleted: true });
});

// ---- files ----------------------------------------------------------------------------

/**
 * Stores an encrypted file. Within the user's storage limit; when full, the
 * user's oldest files are deleted to make room. A file already stored under
 * this id is left as it is.
 */
vault.put('/files/:id', async (c) => {
  const { user } = c.get('auth');
  const id = c.req.param('id');
  if (!FILE_ID.test(id)) return invalid('The file id must be 32-64 hex characters.');
  if (Number(c.req.header('content-length') ?? 0) > MAX_FILE_BYTES) return tooLarge('That file is too large to store.');
  const bytes = await c.req.arrayBuffer();
  if (!bytes.byteLength) return invalid('The file is empty.');
  if (bytes.byteLength > MAX_FILE_BYTES) return tooLarge('That file is too large to store.');
  if (bytes.byteLength > user.storage_limit_bytes) return tooLarge('That file is larger than your storage limit.');

  const { results: stored } = await c.env.DB.prepare('SELECT id, bytes FROM vault_files WHERE user_id = ? ORDER BY created_at, id')
    .bind(user.id)
    .all<{ id: string; bytes: number }>();
  if (stored.some((f) => f.id === id)) return c.json({ id, stored: true, existing: true });

  // Plain-text files from before the vault count against the same limit.
  const legacy = await c.env.DB.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM files WHERE user_id = ?').bind(user.id).first<{ n: number }>();
  let used = stored.reduce((sum, f) => sum + f.bytes, 0) + (legacy?.n ?? 0);
  const evicted: string[] = [];
  for (const oldest of stored) {
    if (used + bytes.byteLength <= user.storage_limit_bytes) break;
    used -= oldest.bytes;
    evicted.push(oldest.id);
  }

  await c.env.FILES.put(fileKey(user.id, id), bytes);
  await c.env.DB.batch([
    ...evicted.flatMap((old) => [
      c.env.DB.prepare('DELETE FROM vault_message_files WHERE user_id = ? AND file_id = ?').bind(user.id, old),
      c.env.DB.prepare('DELETE FROM vault_files WHERE user_id = ? AND id = ?').bind(user.id, old),
    ]),
    c.env.DB.prepare('INSERT OR IGNORE INTO vault_files (user_id, id, bytes, created_at) VALUES (?, ?, ?, ?)').bind(user.id, id, bytes.byteLength, Date.now()),
  ]);
  await removeObjects(c.env.FILES, user.id, evicted);
  return c.json({ id, stored: true, existing: false });
});

vault.get('/files/:id', async (c) => {
  const userId = c.get('auth').user.id;
  const id = c.req.param('id');
  if (!FILE_ID.test(id)) return notFound('File');
  const row = await c.env.DB.prepare('SELECT bytes FROM vault_files WHERE user_id = ? AND id = ?').bind(userId, id).first<{ bytes: number }>();
  const object = row && (await c.env.FILES.get(fileKey(userId, id)));
  if (!row || !object) return notFound('File');
  return new Response(object.body, {
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(row.bytes), 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable' },
  });
});

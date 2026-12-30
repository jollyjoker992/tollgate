import type { AuthContext, UserRow } from './types';

export const KEY_PREFIX = 'tg_';

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(bytes: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const newId = (prefix: string): string =>
  `${prefix}_${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

export const newApiKey = (): string => KEY_PREFIX + randomToken(32);

/** Accepts the key the way either SDK sends it: `x-api-key` or `Authorization: Bearer`. */
export function extractKey(headers: Headers): string | null {
  const direct = headers.get('x-api-key');
  if (direct) return direct.trim();
  const auth = headers.get('authorization');
  if (auth && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  return null;
}

export async function authenticate(db: D1Database, key: string): Promise<AuthContext | null> {
  if (!key.startsWith(KEY_PREFIX)) return null;
  const row = await db
    .prepare(
      `SELECT k.id AS key_id, u.* FROM api_keys k JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
    )
    .bind(await sha256Hex(key))
    .first<UserRow & { key_id: string }>();
  if (!row || row.status !== 'active') return null;
  const { key_id, ...user } = row;
  return { user, keyId: key_id };
}

/** Compares hashes so the time taken does not depend on how much of the token matched. */
export async function tokenMatches(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!given || !expected) return false;
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function allowedModels(user: UserRow): string[] {
  try {
    const list = JSON.parse(user.allowed_models);
    return Array.isArray(list) ? list.filter((m): m is string => typeof m === 'string') : [];
  } catch {
    return [];
  }
}

export function mayUse(user: UserRow, modelId: string): boolean {
  const list = allowedModels(user);
  return list.includes('*') || list.includes(modelId);
}

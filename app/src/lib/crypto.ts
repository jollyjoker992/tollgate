/**
 * End-to-end encrypted storage: everything the app stores on the server is
 * encrypted here first, with a key the server never sees.
 *
 *   content key   32 random bytes, made on the user's device. Never stored or
 *                 sent as it is.
 *   working keys  derived from it (HKDF): one to encrypt content (AES-256-GCM),
 *                 one to name files (HMAC). Held as non-extractable keys, so
 *                 script can use them but cannot read them out.
 *   key record    the content key locked twice, once under the passphrase
 *                 (PBKDF2) and once under the recovery code. This is what the
 *                 server keeps; it is useless without one of the two.
 *
 * Uses only the Web Crypto API, which browsers and the desktop web view share.
 */
export interface Keys {
  enc: CryptoKey;
  mac: CryptoKey;
}

interface Locked {
  iv: string;
  ct: string;
}
export interface KeyRecord {
  v: 1;
  salt: string;
  iterations: number;
  passphrase: Locked;
  recovery: Locked;
}

/** OWASP's current floor for PBKDF2-HMAC-SHA256. */
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSPHRASE = 8;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const buf = (bytes: Uint8Array): BufferSource => bytes as unknown as BufferSource;

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// ---- recovery code: 160 random bits as 8 groups of 4, without look-alike characters ----

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function formatRecoveryCode(bytes: Uint8Array): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  const chars = bits.match(/.{5}/g)!.map((five) => ALPHABET[parseInt(five, 2)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/** The bytes of a typed recovery code, forgiving of case, spaces and dashes; null if it cannot be one. */
export function parseRecoveryCode(text: string): Uint8Array | null {
  const chars = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (chars.length !== 32) return null;
  let bits = '';
  for (const ch of chars) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0) return null;
    bits += value.toString(2).padStart(5, '0');
  }
  return new Uint8Array(bits.match(/.{8}/g)!.map((eight) => parseInt(eight, 2)));
}

// ---- keys ----------------------------------------------------------------------------

async function workingKeys(contentKey: Uint8Array): Promise<Keys> {
  const base = await crypto.subtle.importKey('raw', buf(contentKey), 'HKDF', false, ['deriveKey']);
  const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: buf(new Uint8Array(32)), info: buf(utf8.encode(info)) }, base, algorithm, false, usages);
  return {
    enc: await derive('parley content v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    mac: await derive('parley file ids v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
  };
}

async function passphraseLock(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', buf(utf8.encode(passphrase.normalize('NFKC'))), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: buf(salt), iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** The recovery code is already 160 random bits, so it needs no slow stretching. */
async function recoveryLock(code: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', buf(code), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: buf(salt), info: buf(utf8.encode('parley recovery v1')) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function lock(key: CryptoKey, contentKey: Uint8Array): Promise<Locked> {
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv) }, key, buf(contentKey));
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ct)) };
}

/** The content key, or null if this lock was not made with that key (a wrong passphrase or code). */
async function unlock(key: CryptoKey, locked: Locked): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(fromBase64(locked.iv)) }, key, buf(fromBase64(locked.ct))));
  } catch {
    return null;
  }
}

export function isKeyRecord(value: any): value is KeyRecord {
  const locked = (l: any) => typeof l?.iv === 'string' && typeof l?.ct === 'string';
  return value?.v === 1 && typeof value.salt === 'string' && Number.isInteger(value.iterations) && locked(value.passphrase) && locked(value.recovery);
}

/** First-time setup: a new content key, locked under the passphrase and a new recovery code. */
export async function createKey(passphrase: string, iterations = PBKDF2_ITERATIONS): Promise<{ record: KeyRecord; recoveryCode: string; keys: Keys }> {
  const contentKey = random(32);
  const salt = random(16);
  const code = random(20);
  const record: KeyRecord = {
    v: 1,
    salt: toBase64(salt),
    iterations,
    passphrase: await lock(await passphraseLock(passphrase, salt, iterations), contentKey),
    recovery: await lock(await recoveryLock(code, salt), contentKey),
  };
  return { record, recoveryCode: formatRecoveryCode(code), keys: await workingKeys(contentKey) };
}

export async function unlockWithPassphrase(record: KeyRecord, passphrase: string): Promise<Keys | null> {
  const contentKey = await unlock(await passphraseLock(passphrase, fromBase64(record.salt), record.iterations), record.passphrase);
  return contentKey && workingKeys(contentKey);
}

/**
 * Sets a new passphrase, proving the right to with the current passphrase or
 * the recovery code. Returns the new record and working keys, or null if the
 * proof was wrong. The recovery code keeps working.
 */
export async function changePassphrase(
  record: KeyRecord,
  proof: { passphrase: string } | { recoveryCode: string },
  next: string,
): Promise<{ record: KeyRecord; keys: Keys } | null> {
  const salt = fromBase64(record.salt);
  let contentKey: Uint8Array | null;
  if ('passphrase' in proof) {
    contentKey = await unlock(await passphraseLock(proof.passphrase, salt, record.iterations), record.passphrase);
  } else {
    const code = parseRecoveryCode(proof.recoveryCode);
    contentKey = code && (await unlock(await recoveryLock(code, salt), record.recovery));
  }
  if (!contentKey) return null;
  return {
    record: { ...record, iterations: PBKDF2_ITERATIONS, passphrase: await lock(await passphraseLock(next, salt, PBKDF2_ITERATIONS), contentKey) },
    keys: await workingKeys(contentKey),
  };
}

// ---- content ---------------------------------------------------------------------------

/**
 * Encrypts bytes. `context` says what and where the content is (which user,
 * conversation and position); it is checked on decryption, so the server
 * cannot pass one record off as another.
 */
export async function encryptBytes(keys: Keys, bytes: Uint8Array, context: string): Promise<Uint8Array> {
  const iv = random(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(utf8.encode(context)) }, keys.enc, buf(bytes)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

/** Throws if the content was altered, belongs somewhere else, or was made with another key. */
export async function decryptBytes(keys: Keys, sealed: Uint8Array, context: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(sealed.subarray(0, 12)), additionalData: buf(utf8.encode(context)) }, keys.enc, buf(sealed.subarray(12))),
  );
}

export const encryptJson = async (keys: Keys, value: unknown, context: string): Promise<string> =>
  toBase64(await encryptBytes(keys, utf8.encode(JSON.stringify(value)), context));

export const decryptJson = async <T>(keys: Keys, sealed: string, context: string): Promise<T> =>
  JSON.parse(fromUtf8.decode(await decryptBytes(keys, fromBase64(sealed), context)));

/**
 * A file's name on the server: the same for the same bytes (so a file is
 * stored once), but computed with a key, so it says nothing about the content.
 */
export async function fileId(keys: Keys, bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf(bytes));
  const tag = new Uint8Array(await crypto.subtle.sign('HMAC', keys.mac, digest));
  return [...tag.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

import type { Keys } from './crypto';

/**
 * Keeps the working keys on this device between visits, in the browser's
 * IndexedDB. The keys are non-extractable: the browser will use them for the
 * app but will not hand their bytes to script. (The desktop app will use the
 * system keychain instead.)
 */
const DB = 'parley';
const STORE = 'keys';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

const slot = (server: string, userId: string) => `${server}|${userId}`;

export async function loadKeys(server: string, userId: string): Promise<Keys | null> {
  try {
    const value = await run<Keys | undefined>('readonly', (s) => s.get(slot(server, userId)));
    return value?.enc && value?.mac ? value : null;
  } catch {
    return null; // storage unavailable: the user unlocks with the passphrase instead
  }
}

export async function rememberKeys(server: string, userId: string, keys: Keys): Promise<void> {
  try {
    await run('readwrite', (s) => s.put(keys, slot(server, userId)));
  } catch {
    // not remembered; the keys still work for this visit
  }
}

/** Forgets every key kept on this device (on sign-out, or "lock this device"). */
export async function forgetKeys(): Promise<void> {
  try {
    await run('readwrite', (s) => s.clear());
  } catch {
    // nothing was stored
  }
}

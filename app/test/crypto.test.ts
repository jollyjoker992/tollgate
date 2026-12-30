import { describe, expect, it } from 'vitest';
import {
  changePassphrase, createKey, decryptBytes, decryptJson, encryptBytes, encryptJson, fileId, formatRecoveryCode, isKeyRecord,
  parseRecoveryCode, toBase64, unlockWithPassphrase,
} from '../src/lib/crypto';

// Far fewer rounds than the app uses, so the tests run quickly. The record carries its own count.
const FAST = 1000;
const setup = (passphrase = 'correct horse battery') => createKey(passphrase, FAST);

describe('key setup and unlocking', () => {
  it('makes a key record that only the passphrase or the recovery code opens', async () => {
    const { record, recoveryCode, keys } = await setup();
    expect(isKeyRecord(record)).toBe(true);
    expect(recoveryCode).toMatch(/^([A-HJ-NP-Z2-9]{4}-){7}[A-HJ-NP-Z2-9]{4}$/);

    const sealed = await encryptJson(keys, { hello: 'xin chào' }, 'ctx');
    const again = await unlockWithPassphrase(record, 'correct horse battery');
    expect(await decryptJson(again!, sealed, 'ctx')).toEqual({ hello: 'xin chào' });
    expect(await unlockWithPassphrase(record, 'wrong passphrase')).toBeNull();
    expect(await unlockWithPassphrase(record, 'correct horse battery ')).toBeNull();
  });

  it('keeps the content key out of the record and out of reach of script', async () => {
    const { record, keys } = await setup();
    expect(keys.enc.extractable).toBe(false);
    expect(keys.mac.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', keys.enc)).rejects.toThrow();
    expect(JSON.stringify(record)).not.toContain('correct horse');
    // Two setups never share a key, even with the same passphrase.
    const other = await setup();
    const sealed = await encryptJson(keys, 'secret', 'ctx');
    await expect(decryptJson(other.keys, sealed, 'ctx')).rejects.toThrow();
  });

  it('changes the passphrase with the old one, keeping the same content and the recovery code', async () => {
    const { record, recoveryCode, keys } = await setup('old passphrase');
    const sealed = await encryptJson(keys, 'kept', 'ctx');
    expect(await changePassphrase(record, { passphrase: 'not the old one' }, 'new passphrase')).toBeNull();

    const changed = await changePassphrase(record, { passphrase: 'old passphrase' }, 'new passphrase');
    expect(await unlockWithPassphrase(changed!.record, 'old passphrase')).toBeNull();
    expect(await decryptJson((await unlockWithPassphrase(changed!.record, 'new passphrase'))!, sealed, 'ctx')).toBe('kept');
    // The recovery code still opens it afterwards.
    expect(await changePassphrase(changed!.record, { recoveryCode }, 'third passphrase')).not.toBeNull();
  });

  it('resets a forgotten passphrase with the recovery code, however it is typed', async () => {
    const { record, recoveryCode, keys } = await setup('forgotten');
    const sealed = await encryptJson(keys, 'still here', 'ctx');
    const typed = ` ${recoveryCode.toLowerCase().replace(/-/g, ' ')} `;
    const reset = await changePassphrase(record, { recoveryCode: typed }, 'brand new one');
    expect(await decryptJson(reset!.keys, sealed, 'ctx')).toBe('still here');
    expect(await decryptJson((await unlockWithPassphrase(reset!.record, 'brand new one'))!, sealed, 'ctx')).toBe('still here');

    const wrong = recoveryCode.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
    expect(await changePassphrase(record, { recoveryCode: wrong }, 'x'.repeat(10))).toBeNull();
    expect(await changePassphrase(record, { recoveryCode: 'too-short' }, 'x'.repeat(10))).toBeNull();
  });

  it('round-trips recovery codes and rejects malformed ones', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    expect(parseRecoveryCode(formatRecoveryCode(bytes))).toEqual(bytes);
    expect(parseRecoveryCode('ABCD')).toBeNull();
    expect(parseRecoveryCode('O'.repeat(32))).toBeNull(); // "O" is left out of the alphabet as a look-alike
  });

  it('recognises a damaged key record', () => {
    expect(isKeyRecord({ v: 1, salt: 'x', iterations: 1, passphrase: { iv: 'a', ct: 'b' } })).toBe(false);
    expect(isKeyRecord(null)).toBe(false);
  });
});

describe('content encryption', () => {
  it('gives different ciphertext each time, with nothing readable in it', async () => {
    const { keys } = await setup();
    const a = await encryptJson(keys, { text: 'The launch code name is HERON' }, 'ctx');
    const b = await encryptJson(keys, { text: 'The launch code name is HERON' }, 'ctx');
    expect(a).not.toBe(b);
    expect(atob(a)).not.toContain('HERON');
    expect(await decryptJson(keys, a, 'ctx')).toEqual(await decryptJson(keys, b, 'ctx'));
  });

  it('refuses content that was altered or moved to another place', async () => {
    const { keys } = await setup();
    const sealed = await encryptBytes(keys, new TextEncoder().encode('message two'), 'user|conv|2');
    expect(new TextDecoder().decode(await decryptBytes(keys, sealed, 'user|conv|2'))).toBe('message two');
    // The server cannot pass it off as a different message, conversation or user.
    await expect(decryptBytes(keys, sealed, 'user|conv|3')).rejects.toThrow();
    await expect(decryptBytes(keys, sealed, 'user|other|2')).rejects.toThrow();
    const flipped = new Uint8Array(sealed);
    flipped[20]! ^= 1;
    await expect(decryptBytes(keys, flipped, 'user|conv|2')).rejects.toThrow();
  });

  it('names a file by its content, in a way only the key holder can compute', async () => {
    const [a, b] = [await setup(), await setup()];
    const bytes = crypto.getRandomValues(new Uint8Array(5000));
    const id = await fileId(a.keys, bytes);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await fileId(a.keys, bytes)).toBe(id);
    expect(await fileId(a.keys, bytes.slice(1))).not.toBe(id);
    expect(await fileId(b.keys, bytes)).not.toBe(id);
    const plainHash = toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    expect(plainHash).not.toContain(id);
  });
});

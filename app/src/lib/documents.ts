import { strings, type UnreadableKind } from './i18n';
import { officeText } from './office';
import { isZip } from './unzip';

/**
 * Turns an attached file into text a model can read. Every vendor accepts
 * text, so this works the same for all of them: text and code files are read
 * as they are, and PDF, Word, PowerPoint and Excel files have their text
 * taken out. Programs and other files with no readable text are refused.
 */
export interface DocFile {
  name: string;
  text: string;
}

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** About 75,000 tokens: one file should not eat a whole budget by accident. */
export const MAX_DOC_CHARS = 300_000;
/** Keeps a message with several files inside what the gateway stores. */
export const MAX_TOTAL_DOC_CHARS = 600_000;
export const MAX_DOCS = 10;

const PROGRAMS = new Set([
  'exe', 'dll', 'com', 'msi', 'msp', 'scr', 'sys', 'drv', 'cpl', 'ocx', 'pif', 'lnk', 'hta', 'gadget',
  'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa', 'appimage',
  'so', 'dylib', 'bin', 'o', 'a', 'lib', 'elf', 'class', 'jar', 'war', 'wasm', 'iso', 'img', 'vhd', 'vmdk',
]);

type NoText = UnreadableKind | 'oldOffice';
const kinds = (kind: NoText, ...extensions: string[]): [string, NoText][] => extensions.map((ext) => [ext, kind]);
/** Files with no text to read, by kind. */
const NO_TEXT = new Map<string, NoText>([
  ...kinds('archive', 'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'),
  ...kinds('audio', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'),
  ...kinds('video', 'mp4', 'mov', 'avi', 'mkv', 'webm'),
  ...kinds('oldOffice', 'doc', 'xls', 'ppt'),
  ...kinds('font', 'ttf', 'otf', 'woff', 'woff2'),
  ...kinds('database', 'sqlite', 'db'),
  ...kinds('design', 'psd', 'sketch', 'fig'),
]);

export const extensionOf = (name: string): string => /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

const starts = (bytes: Uint8Array, ...signature: number[]): boolean => signature.every((byte, i) => bytes[i] === byte);

/** Recognises compiled programs by their first bytes, so a renamed one is still refused. */
export function isProgram(bytes: Uint8Array): boolean {
  return (
    starts(bytes, 0x4d, 0x5a) || // Windows (MZ)
    starts(bytes, 0x7f, 0x45, 0x4c, 0x46) || // Linux (ELF)
    starts(bytes, 0xfe, 0xed, 0xfa) || starts(bytes, 0xcf, 0xfa, 0xed, 0xfe) || starts(bytes, 0xce, 0xfa, 0xed, 0xfe) || // macOS (Mach-O)
    starts(bytes, 0xca, 0xfe, 0xba, 0xbe) || // macOS universal binary, Java class
    starts(bytes, 0x00, 0x61, 0x73, 0x6d) // WebAssembly
  );
}

/** Decodes text, or returns null for anything that is not text. */
export function decodeText(bytes: Uint8Array): string | null {
  const utf16 = starts(bytes, 0xff, 0xfe) ? 'utf-16le' : starts(bytes, 0xfe, 0xff) ? 'utf-16be' : null;
  try {
    const text = new TextDecoder(utf16 ?? 'utf-8', { fatal: true }).decode(bytes);
    // Real text has no NUL characters and almost no other control characters.
    let odd = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 0) return null;
      if (code < 32 && code !== 9 && code !== 10 && code !== 13 && code !== 12 && code !== 27) odd++;
    }
    return odd > text.length / 100 ? null : text;
  } catch {
    return null;
  }
}

class Refused extends Error {}

/**
 * Refuses what may never be attached in any form: programs and system files
 * (by name or by content), empty files, and files over the size limit. Throws
 * an Error whose message says why, in the user's language.
 */
export async function assertAttachable(file: File): Promise<void> {
  const t = strings();
  const name = file.name || t.thatFile;
  if (PROGRAMS.has(extensionOf(name))) throw new Refused(t.isProgram(name));
  if (file.size > MAX_FILE_BYTES) throw new Refused(t.over20Mb(name));
  if (file.size === 0) throw new Refused(t.isEmpty(name));
  if (isProgram(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) throw new Refused(t.isProgram(name));
}

/** Sound, video and fonts: code in the sandbox can do little a user would want with these, so they stay refused. */
export const worthWorkingOn = (name: string): boolean => !['audio', 'video', 'font'].includes(NO_TEXT.get(extensionOf(name)) ?? '');

/** Files that are worked on as files by default, because their text alone loses too much (formulas, layout). */
export const isSpreadsheet = (name: string): boolean => ['xlsx', 'xlsm', 'xls'].includes(extensionOf(name));

/** Reads one attached file as text. Throws an Error whose message says, in the user's language, why it could not be. */
export async function readDocument(file: File): Promise<DocFile> {
  await assertAttachable(file);
  const t = strings();
  const name = file.name || t.thatFile;
  const ext = extensionOf(name);
  const bytes = new Uint8Array(await file.arrayBuffer());

  let text: string | null;
  const kind = NO_TEXT.get(ext);
  if (starts(bytes, 0x25, 0x50, 0x44, 0x46)) {
    // %PDF
    try {
      text = await (await import('./pdf')).pdfText(bytes);
    } catch (e) {
      throw new Refused((e as Error)?.name === 'PasswordException' ? t.pdfLocked(name) : t.cannotOpen(name));
    }
    if (!text.trim()) throw new Refused(t.pdfNoText(name));
  } else if (isZip(bytes)) {
    try {
      text = await officeText(bytes);
    } catch {
      throw new Refused(t.cannotOpen(name));
    }
    if (text === null) throw new Refused(t.isArchive(name));
    if (!text.trim()) throw new Refused(t.hasNoText(name));
  } else if (kind) {
    throw new Refused(kind === 'oldOffice' ? t.oldOffice(name) : t.unreadable(name, kind));
  } else {
    text = decodeText(bytes);
    if (text === null) throw new Refused(t.notText(name));
  }

  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Refused(t.isEmpty(name));
  if (text.length > MAX_DOC_CHARS) throw new Refused(t.tooLong(name, text.length, MAX_DOC_CHARS));
  return { name, text };
}

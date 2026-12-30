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

const kinds = (phrase: string, ...extensions: string[]): [string, string][] => extensions.map((ext) => [ext, phrase]);
/** Files with no text to read, and how to name each kind. */
const NO_TEXT = new Map<string, string>([
  ...kinds('an archive', 'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'),
  ...kinds('an audio file', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'),
  ...kinds('a video file', 'mp4', 'mov', 'avi', 'mkv', 'webm'),
  ...kinds('in an old Office format; save it as .docx, .xlsx or .pptx first', 'doc', 'xls', 'ppt'),
  ...kinds('a font', 'ttf', 'otf', 'woff', 'woff2'),
  ...kinds('a database', 'sqlite', 'db'),
  ...kinds('a design file', 'psd', 'sketch', 'fig'),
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

/** Reads one attached file. Throws an Error whose message says why a file was refused. */
export async function readDocument(file: File): Promise<DocFile> {
  const name = file.name || 'file';
  const ext = extensionOf(name);
  if (PROGRAMS.has(ext)) throw new Refused(`${name} is a program or system file. Those can't be attached.`);
  if (file.size > MAX_FILE_BYTES) throw new Refused(`${name} is larger than 20 MB.`);
  if (file.size === 0) throw new Refused(`${name} is empty.`);

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isProgram(bytes)) throw new Refused(`${name} is a program or system file. Those can't be attached.`);

  let text: string | null;
  if (starts(bytes, 0x25, 0x50, 0x44, 0x46)) {
    // %PDF
    try {
      text = await (await import('./pdf')).pdfText(bytes);
    } catch (e) {
      const why = (e as Error)?.name === 'PasswordException' ? 'is password-protected' : 'could not be opened';
      throw new Refused(`${name} ${why}.`);
    }
    if (!text.trim()) throw new Refused(`${name} has no selectable text (it may be a scan). Attach images of its pages instead.`);
  } else if (isZip(bytes)) {
    try {
      text = await officeText(bytes);
    } catch {
      throw new Refused(`${name} could not be opened.`);
    }
    if (text === null) throw new Refused(`${name} is an archive. Attach the files inside it instead.`);
    if (!text.trim()) throw new Refused(`${name} has no text in it.`);
  } else if (NO_TEXT.has(ext)) {
    throw new Refused(`${name} is ${NO_TEXT.get(ext)}, which can't be read.`);
  } else {
    text = decodeText(bytes);
    if (text === null) throw new Refused(`${name} isn't a kind of file that can be read: it has no text in it.`);
  }

  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Refused(`${name} is empty.`);
  if (text.length > MAX_DOC_CHARS) {
    throw new Refused(`${name} is too long to send (${text.length.toLocaleString('en-US')} characters; the limit is ${MAX_DOC_CHARS.toLocaleString('en-US')}).`);
  }
  return { name, text };
}

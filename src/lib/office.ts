import { listZip, type ZipEntry } from './unzip';

/** Text of Word, PowerPoint and Excel files, read from the XML inside them. */

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
export const unescapeXml = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|quot|apos|amp));/gi, (_, dec, hex, name) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name.toLowerCase()]!,
  );

const tidy = (s: string): string => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

const numbered = (entries: ZipEntry[], pattern: RegExp): ZipEntry[] =>
  entries
    .map((entry) => ({ entry, n: Number(pattern.exec(entry.name)?.[1]) }))
    .filter((x) => Number.isFinite(x.n))
    .sort((a, b) => a.n - b.n)
    .map((x) => x.entry);

const xml = async (entry: ZipEntry | undefined): Promise<string> => (entry ? new TextDecoder().decode(await entry.read()) : '');

/** Word: runs of text, with paragraphs on their own lines and each table row as tab-separated cells. */
export function docxText(document: string): string {
  let out = '';
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>|<\/w:p>|<\/w:tc>|<\/w:tr>/g;
  for (let m; (m = token.exec(document)); ) {
    if (m[1] !== undefined) out += unescapeXml(m[1]);
    else if (m[0].startsWith('<w:tab')) out += '\t';
    else if (m[0] === '</w:tc>') out = out.replace(/\n$/, '') + '\t';
    else if (m[0] === '</w:tr>') out = out.replace(/\t$/, '') + '\n';
    else out += '\n';
  }
  return tidy(out);
}

/** PowerPoint: the text of one slide, a line per paragraph. */
export function slideText(slide: string): string {
  let out = '';
  for (let m, token = /<a:t>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<\/a:p>/g; (m = token.exec(slide)); ) {
    out += m[1] !== undefined ? unescapeXml(m[1]) : '\n';
  }
  return tidy(out);
}

const columnIndex = (ref: string): number => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
const inlineText = (s: string): string => [...s.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1]!)).join('');

/** Excel: shared strings are stored once and referred to by index. */
export const sharedStrings = (source: string): string[] => [...source.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => inlineText(m[1]!));

/** Excel: one sheet as tab-separated rows, keeping each value in its own column. */
export function sheetText(sheet: string, strings: string[]): string {
  const rows: string[] = [];
  for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cell of row[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1]!;
      const body = cell[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      const value = type === 's' ? (strings[Number(raw)] ?? '') : type === 'inlineStr' ? inlineText(body) : unescapeXml(raw ?? '');
      cells[ref ? columnIndex(ref) : cells.length] = value.replace(/[\t\n]+/g, ' ');
    }
    rows.push(Array.from(cells, (c) => c ?? '').join('\t').trimEnd());
  }
  return rows.join('\n').trim();
}

export type OfficeKind = 'docx' | 'pptx' | 'xlsx';

export function officeKind(entries: ZipEntry[]): OfficeKind | null {
  const names = new Set(entries.map((e) => e.name));
  if (names.has('word/document.xml')) return 'docx';
  if (names.has('xl/workbook.xml')) return 'xlsx';
  if ([...names].some((n) => n.startsWith('ppt/slides/'))) return 'pptx';
  return null;
}

/** The text of an Office file, or null if the archive is not one. */
export async function officeText(bytes: Uint8Array): Promise<string | null> {
  const entries = listZip(bytes);
  const find = (name: string) => entries.find((e) => e.name === name);
  switch (officeKind(entries)) {
    case 'docx':
      return docxText(await xml(find('word/document.xml')));
    case 'pptx': {
      const slides = numbered(entries, /^ppt\/slides\/slide(\d+)\.xml$/);
      const texts = await Promise.all(slides.map(xml));
      return texts.map((t, i) => `Slide ${i + 1}\n${slideText(t)}`).join('\n\n');
    }
    case 'xlsx': {
      const strings = sharedStrings(await xml(find('xl/sharedStrings.xml')));
      const names = [...(await xml(find('xl/workbook.xml'))).matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => unescapeXml(m[1]!));
      const sheets = numbered(entries, /^xl\/worksheets\/sheet(\d+)\.xml$/);
      const texts = await Promise.all(sheets.map(xml));
      return texts.map((t, i) => `Sheet: ${names[i] ?? i + 1}\n${sheetText(t, strings)}`).join('\n\n');
    }
    default:
      return null;
  }
}

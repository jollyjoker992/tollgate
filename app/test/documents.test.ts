import { deflateRawSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeText, isProgram, readDocument } from '../src/lib/documents';
import { setLanguage } from '../src/lib/i18n';
import { fromWire, userMessage } from '../src/lib/messages';
import { docxText, officeText, sharedStrings, sheetText, slideText } from '../src/lib/office';
import { isZip, listZip } from '../src/lib/unzip';

// The refusal messages below are checked in English; test/i18n.test.ts covers Vietnamese.
beforeAll(() => setLanguage('en'));

/** A minimal ZIP writer, to build Office files for the tests. */
function zip(files: Record<string, string>, compress = true): Uint8Array {
  const chunks: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = compress ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(compress ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(compress ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, Buffer.from(name), data);
    directory.push(central, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, dir, end]));
}
const file = (name: string, content: string | Uint8Array, type = '') => new File([content as BlobPart], name, { type });
const refusal = (f: File) => readDocument(f).then(() => 'accepted', (e: Error) => e.message);

const DOCX = '<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> world</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Bye</w:t></w:r></w:p></w:body></w:document>';

describe('unzip', () => {
  it('lists and reads compressed and stored entries', async () => {
    for (const compress of [true, false]) {
      const bytes = zip({ 'a.txt': 'alpha '.repeat(50), 'dir/b.txt': 'beta' }, compress);
      expect(isZip(bytes)).toBe(true);
      const entries = listZip(bytes);
      expect(entries.map((e) => e.name)).toEqual(['a.txt', 'dir/b.txt']);
      expect(new TextDecoder().decode(await entries[0]!.read())).toBe('alpha '.repeat(50));
      expect(new TextDecoder().decode(await entries[1]!.read())).toBe('beta');
    }
  });

  it('rejects bytes that are not an archive', () => {
    expect(() => listZip(new TextEncoder().encode('PK\u0003\u0004 but not really'))).toThrow();
  });
});

describe('office text', () => {
  it('reads Word paragraphs, tabs, entities and table cells', () => {
    expect(docxText(DOCX)).toBe('Hello & welcome\t world\nA\tB\nBye');
  });

  it('reads PowerPoint slides in numeric order', async () => {
    const slide = (t: string) => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p><a:p><a:r><a:t>point</a:t></a:r></a:p></p:sld>`;
    expect(slideText(slide('Title'))).toBe('Title\npoint');
    const bytes = zip({ 'ppt/slides/slide10.xml': slide('Ten'), 'ppt/slides/slide2.xml': slide('Two'), 'ppt/slides/slide1.xml': slide('One') });
    expect(await officeText(bytes)).toBe('Slide 1\nOne\npoint\n\nSlide 2\nTwo\npoint\n\nSlide 3\nTen\npoint');
  });

  it('reads Excel cells into their columns, resolving shared strings', async () => {
    const strings = '<sst><si><t>Name</t></si><si><r><t>Rich </t></r><r><t>text</t></r></si></sst>';
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>42</v></c><c r="B2" t="inlineStr"><is><t>in&lt;line</t></is></c><c r="C2"/></row></sheetData></worksheet>';
    expect(sharedStrings(strings)).toEqual(['Name', 'Rich text']);
    expect(sheetText(sheet, sharedStrings(strings))).toBe('Name\t\tRich text\n42\tin<line');
    const bytes = zip({ 'xl/workbook.xml': '<workbook><sheets><sheet name="Q4 &amp; plan" sheetId="1"/></sheets></workbook>', 'xl/sharedStrings.xml': strings, 'xl/worksheets/sheet1.xml': sheet });
    expect(await officeText(bytes)).toBe('Sheet: Q4 & plan\nName\t\tRich text\n42\tin<line');
  });

  it('says an archive that is not an Office file is not one', async () => {
    expect(await officeText(zip({ 'readme.txt': 'hi' }))).toBeNull();
  });
});

describe('readDocument', () => {
  it('reads text and code files as they are, whatever the extension', async () => {
    expect(await readDocument(file('notes.md', '# Title\r\n\r\nBody\r\n'))).toEqual({ name: 'notes.md', text: '# Title\n\nBody' });
    expect((await readDocument(file('deploy.sh', '#!/bin/sh\necho hi\n'))).text).toBe('#!/bin/sh\necho hi');
    expect((await readDocument(file('data.unknownext', 'a,b\n1,2'))).text).toBe('a,b\n1,2');
    expect((await readDocument(file('tiếng việt.txt', 'xin chào'))).text).toBe('xin chào');
  });

  it('reads UTF-16 text that starts with a byte-order mark', async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...'hi'].flatMap((c) => [c.charCodeAt(0), 0])]);
    expect((await readDocument(file('win.txt', utf16))).text).toBe('hi');
  });

  it('reads a Word file', async () => {
    expect(await readDocument(file('letter.docx', zip({ 'word/document.xml': DOCX })))).toEqual({ name: 'letter.docx', text: 'Hello & welcome\t world\nA\tB\nBye' });
  });

  it('refuses programs by extension, and by content when renamed', async () => {
    expect(await refusal(file('setup.exe', 'anything'))).toMatch(/program or system file/);
    expect(await refusal(file('lib.dylib', 'anything'))).toMatch(/program or system file/);
    expect(await refusal(file('holiday.txt', new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0])))).toMatch(/program or system file/);
    expect(await refusal(file('notes.pdf', new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1])))).toMatch(/program or system file/);
    expect(isProgram(new Uint8Array([0xcf, 0xfa, 0xed, 0xfe]))).toBe(true);
    expect(isProgram(new TextEncoder().encode('#!/bin/sh'))).toBe(false);
  });

  it('refuses files with no readable text, saying what they are', async () => {
    expect(await refusal(file('song.mp3', new Uint8Array([0x49, 0x44, 0x33, 0, 0, 0xff])))).toBe("song.mp3 is an audio file, which can't be read.");
    expect(await refusal(file('old.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])))).toMatch(/old Office format\. Save it as \.docx/);
    expect(await refusal(file('bundle.zip', zip({ 'a.txt': 'x' })))).toMatch(/is an archive\. Attach the files inside/);
    expect(await refusal(file('mystery.dat', new Uint8Array([1, 2, 3, 0, 0xff, 0xfe, 0x80])))).toMatch(/has no text in it/);
    expect(await refusal(file('empty.txt', ''))).toMatch(/is empty/);
  });

  it('refuses a file too long to send', async () => {
    expect(await refusal(file('huge.log', 'x'.repeat(300_001)))).toMatch(/too long to send \(300,001 characters; the limit is 300,000\)/);
    expect(await refusal(file('ok.log', 'x'.repeat(300_000)))).toBe('accepted');
  });

  it('tells text from binary', () => {
    expect(decodeText(new TextEncoder().encode('plain\ttext\n'))).toBe('plain\ttext\n');
    expect(decodeText(new Uint8Array([0x68, 0x00, 0x69]))).toBeNull();
    expect(decodeText(new Uint8Array([0xc3, 0x28]))).toBeNull();
  });
});

describe('documents in messages', () => {
  const doc = { name: 'plan "v2".md', text: 'line one\nline <b>two</b>' };

  it('sends each document as its own part, between the images and the typed text', () => {
    const m = userMessage('Summarise this', ['data:image/png;base64,AA'], [doc]);
    expect(m.wire.content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
      { type: 'text', text: '<file name="plan _v2_.md">\nline one\nline <b>two</b>\n</file>' },
      { type: 'text', text: 'Summarise this' },
    ]);
    expect(m.text).toBe('Summarise this');
  });

  it('shows a stored document as an attachment again, not as typed text', () => {
    const back = fromWire(userMessage('Summarise this', [], [doc]).wire)!;
    expect(back.files).toEqual([{ name: 'plan _v2_.md', text: doc.text }]);
    expect(back.text).toBe('Summarise this');
  });

  it('leaves text that only looks like a document alone in replies', () => {
    const reply = fromWire({ role: 'assistant', content: [{ type: 'text', text: '<file name="x">\nhi\n</file>' }] })!;
    expect(reply.files).toEqual([]);
    expect(reply.text).toContain('<file name="x">');
  });
});

import { describe, expect, it } from 'vitest';
import { encodeBase64, extractFiles, restoreFiles, type LoadedFile } from '../src/files';

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const png = encodeBase64(bytes(5000, 1));
const pdf = encodeBase64(bytes(6000, 2));
const wav = encodeBase64(bytes(7000, 3));

/** What a read would load back for the files taken out of a message. */
const loadedFrom = (files: { hash: string; mediaType: string; data: Uint8Array }[]) =>
  new Map<string, LoadedFile>(files.map((f) => [f.hash, { mediaType: f.mediaType, base64: encodeBase64(f.data) }]));

describe('extractFiles', () => {
  it('takes Anthropic base64 sources out, including ones nested in tool results', async () => {
    const message = {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
        { type: 'tool_result', tool_use_id: 't', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf } }] },
        { type: 'text', text: 'hi' },
      ],
    };
    const { message: stripped, files } = await extractFiles(message);
    expect(files.map((f) => [f.mediaType, f.data.length])).toEqual([['image/png', 5000], ['application/pdf', 6000]]);
    expect((stripped as any).content[0].source).toEqual({ type: 'tollgate_file', file_id: files[0]!.hash, media_type: 'image/png', bytes: 5000 });
    expect(JSON.stringify(stripped)).not.toContain(png.slice(0, 100));
    expect(restoreFiles(stripped, loadedFrom(files))).toEqual(message);
  });

  it('takes OpenAI data URLs and input audio out', async () => {
    const message = {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png}`, detail: 'high' } },
        { type: 'file', file: { filename: 'a.pdf', file_data: `data:application/pdf;base64,${pdf}` } },
        { type: 'input_audio', input_audio: { data: wav, format: 'wav' } },
      ],
    };
    const { message: stripped, files } = await extractFiles(message);
    expect(files.map((f) => f.mediaType)).toEqual(['image/png', 'application/pdf', 'audio/wav']);
    const content = (stripped as any).content;
    expect(content[0].image_url).toEqual({ url: `tollgate-file:${files[0]!.hash}`, detail: 'high' });
    expect(content[1].file.file_data).toBe(`tollgate-file:${files[1]!.hash}`);
    expect(content[2].input_audio).toEqual({ data: `tollgate-file-raw:${files[2]!.hash}`, format: 'wav' });
    expect(restoreFiles(stripped, loadedFrom(files))).toEqual(message);
  });

  it('gives the same id to the same bytes, however they were sent', async () => {
    const a = await extractFiles({ source: { type: 'base64', media_type: 'image/png', data: png } });
    const b = await extractFiles({ url: `data:image/png;base64,${png}` });
    expect(a.files[0]!.hash).toBe(b.files[0]!.hash);
    expect(a.files[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('leaves small payloads, plain text and invalid base64 alone', async () => {
    const message = {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '!'.repeat(5000) } },
        { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
        { type: 'text', text: 'x'.repeat(10000) },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${'*'.repeat(5000)}` } },
      ],
    };
    const { message: stripped, files } = await extractFiles(message);
    expect(files).toEqual([]);
    expect(stripped).toEqual(message);
  });

  it('does not change the message it is given', async () => {
    const message = { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] };
    const before = JSON.stringify(message);
    await extractFiles(message);
    expect(JSON.stringify(message)).toBe(before);
  });
});

describe('restoreFiles', () => {
  it('leaves a reference in place when its file was not loaded', async () => {
    const { message: stripped } = await extractFiles({ a: { type: 'base64', media_type: 'image/png', data: png }, b: `data:image/png;base64,${png}` });
    expect(restoreFiles(stripped, new Map())).toEqual(stripped);
  });
});

import { describe, expect, it } from 'vitest';
import { assistantMessage, fromWire, toHistory, userMessage } from '../src/lib/messages';
import { parseLine, sseEvents } from '../src/lib/sse';
import { groupByRecency } from '../src/lib/time';

const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
const collect = async (chunks: string[]) => {
  const out = [];
  for await (const event of sseEvents(stream(chunks))) out.push(event);
  return out;
};

describe('sseEvents', () => {
  it('yields each data line as JSON and skips the rest', async () => {
    expect(await collect(['event: x\ndata: {"a":1}\n\n: note\ndata: {"a":2}\r\n\ndata: [DONE]\n\n'])).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('joins events split across chunks, even inside a multi-byte character', async () => {
    const bytes = new TextEncoder().encode('data: {"t":"xin chào"}\n\n');
    const cut = bytes.indexOf(0xc3) + 1; // between the two bytes of "à"
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(bytes.slice(0, cut)); c.enqueue(bytes.slice(cut)); c.close(); },
    });
    const out = [];
    for await (const e of sseEvents(body)) out.push(e);
    expect(out).toEqual([{ t: 'xin chào' }]);
  });

  it('yields a final event that has no trailing newline', async () => {
    expect(await collect(['data: {"a":1}'])).toEqual([{ a: 1 }]);
  });

  it('ignores lines that are not valid JSON', () => {
    expect(parseLine('data: nope')).toBeUndefined();
    expect(parseLine('data:')).toBeUndefined();
  });
});

describe('messages', () => {
  const png = 'data:image/png;base64,AAAA';

  it('sends a plain message as a string and one with images as parts, images first', () => {
    expect(userMessage('hi', []).wire).toEqual({ role: 'user', content: 'hi' });
    expect(userMessage('look', [png]).wire).toEqual({
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: png } }, { type: 'text', text: 'look' }],
    });
    expect(userMessage('', [png]).wire.content).toEqual([{ type: 'image_url', image_url: { url: png } }]);
  });

  it('reads stored messages back, keeping the original for history', () => {
    const stored = { role: 'user', content: [{ type: 'image_url' as const, image_url: { url: png } }, { type: 'text' as const, text: 'look' }] };
    const m = fromWire(stored)!;
    expect([m.role, m.text, m.images, m.lostImages]).toEqual(['user', 'look', [png], 0]);
    expect(m.wire).toBe(stored);
  });

  it('counts images the gateway no longer stores instead of showing a broken image', () => {
    const m = fromWire({ role: 'user', content: [{ type: 'image_url', image_url: { url: 'tollgate-file:abc' } }, { type: 'text', text: 'x' }] })!;
    expect(m.images).toEqual([]);
    expect(m.lostImages).toBe(1);
  });

  it('shows images a model generated, and marks a cut-off reply', () => {
    const m = fromWire({ role: 'assistant', content: 'done', images: [{ image_url: { url: png } }] }, 'model-x', false)!;
    expect([m.images, m.model, m.state]).toEqual([[png], 'model-x', 'stopped']);
  });

  it('has nothing to show for system and tool messages', () => {
    expect(fromWire({ role: 'system', content: 'be brief' })).toBeNull();
    expect(fromWire({ role: 'tool', content: '{}' })).toBeNull();
  });

  it('leaves failed and empty replies out of the history it sends', () => {
    const history = toHistory([
      userMessage('one', []),
      { ...assistantMessage('partial', [], 'error'), error: 'boom' },
      userMessage('two', []),
      assistantMessage('', [], 'stopped'),
      assistantMessage('kept', [], 'stopped'),
    ]);
    expect(history).toEqual([{ role: 'user', content: 'one' }, { role: 'user', content: 'two' }, { role: 'assistant', content: 'kept' }]);
  });
});

describe('groupByRecency', () => {
  it('groups under the usual headings, in order', () => {
    const now = new Date(2026, 11, 30, 15).getTime();
    const at = (daysAgo: number, id: string) => ({ id, title: id, model: null, message_count: 2, updated_at: now - daysAgo * 86_400_000 });
    const groups = groupByRecency([at(0, 'a'), at(0.5, 'b'), at(1, 'c'), at(3, 'd'), at(20, 'e'), at(90, 'f')], now);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ['today', ['a', 'b']],
      ['yesterday', ['c']],
      ['last7', ['d']],
      ['last30', ['e']],
      ['older', ['f']],
    ]);
  });

  it('gives nothing for an empty list', () => {
    expect(groupByRecency([], Date.now())).toEqual([]);
  });
});

describe('cleanTitle', () => {
  it('strips what models wrap a title in', async () => {
    const { cleanTitle } = await import('../src/lib/api');
    expect(cleanTitle('"Caching approaches compared."')).toBe('Caching approaches compared');
    expect(cleanTitle('\n**Tiêu đề:** Gộp sáu tệp Excel\n\nGiải thích…')).toBe('Gộp sáu tệp Excel');
    expect(cleanTitle('# Title: Coffee exports in 2026')).toBe('Coffee exports in 2026');
    expect(cleanTitle('  \n ')).toBeNull();
    expect(cleanTitle('x'.repeat(200))!.length).toBe(80);
  });
});

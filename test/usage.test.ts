import { describe, expect, it } from 'vitest';
import { costMicro } from '../src/pricing';
import { StreamMeter, usageFromAnthropic, usageFromOpenAI } from '../src/usage';

const enc = new TextEncoder();
const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');

const ANTHROPIC_STREAM = sse([
  { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 1 } } },
  { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello there, this is text.' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } },
  { type: 'message_stop' },
]);

describe('usage parsing', () => {
  it('reads Anthropic usage', () => {
    expect(usageFromAnthropic({ input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 3 })).toEqual({
      input: 5, output: 7, cacheRead: 3, cacheWrite: 0,
    });
  });

  it('splits cached tokens out of OpenAI prompt_tokens', () => {
    expect(usageFromOpenAI({ prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } })).toEqual({
      input: 40, output: 20, cacheRead: 60, cacheWrite: 0,
    });
  });
});

describe('StreamMeter', () => {
  it('collects final usage from an Anthropic stream', () => {
    const meter = new StreamMeter('messages');
    meter.push(enc.encode(ANTHROPIC_STREAM));
    expect(meter.result()).toEqual({ usage: { input: 100, output: 50, cacheRead: 40, cacheWrite: 10 }, complete: true });
  });

  it('gives the same answer when the stream arrives one byte at a time', () => {
    const meter = new StreamMeter('messages');
    for (const byte of enc.encode(ANTHROPIC_STREAM)) meter.push(new Uint8Array([byte]));
    expect(meter.result().usage.output).toBe(50);
  });

  it('estimates output when the stream is cut before the final usage', () => {
    const meter = new StreamMeter('messages');
    meter.push(enc.encode(ANTHROPIC_STREAM.slice(0, ANTHROPIC_STREAM.indexOf('data: {"type":"message_delta"'))));
    const { usage, complete } = meter.result();
    expect(complete).toBe(false);
    expect(usage.input).toBe(100);
    expect(usage.output).toBe(Math.ceil('Hello there, this is text.'.length / 4));
  });

  it('collects usage from an OpenAI-style stream', () => {
    const meter = new StreamMeter('chat');
    meter.push(
      enc.encode(
        sse([
          { choices: [{ delta: { content: 'Hi' } }] },
          { choices: [], usage: { prompt_tokens: 30, completion_tokens: 9 } },
          '[DONE]',
        ]),
      ),
    );
    expect(meter.result()).toEqual({ usage: { input: 30, output: 9, cacheRead: 0, cacheWrite: 0 }, complete: true });
  });

  it('ignores lines that are not JSON data', () => {
    const meter = new StreamMeter('chat');
    meter.push(enc.encode('event: ping\n: comment\ndata: not json\n\n'));
    expect(meter.result().usage.output).toBe(0);
  });
});

describe('costMicro', () => {
  const sonnet = { input_price: 2, output_price: 10, cache_read_price: 0.1, cache_write_price: 2.5, tier_threshold_tokens: null, tier_multiplier: null };

  it('prices each kind of token at its own rate', () => {
    // 1M of each: 2 + 10 + 0.10 + 2.50 USD
    const m = 1_000_000;
    expect(costMicro({ input: m, output: m, cacheRead: m, cacheWrite: m }, sonnet)).toBe(14_600_000);
  });

  it('falls back to the input price when cache prices are unset', () => {
    expect(costMicro({ input: 0, output: 0, cacheRead: 1000, cacheWrite: 0 }, { ...sonnet, cache_read_price: null })).toBe(2000);
  });

  it('applies the long-prompt multiplier only above the threshold', () => {
    const haiku = { input_price: 0.1, output_price: 0.5, cache_read_price: 0.01, cache_write_price: 0.125, tier_threshold_tokens: 100_000, tier_multiplier: 5 };
    const base = { output: 1000, cacheRead: 0, cacheWrite: 0 };
    expect(costMicro({ ...base, input: 100_000 }, haiku)).toBe(10_500);
    expect(costMicro({ ...base, input: 100_001 }, haiku)).toBe(Math.ceil((100_001 * 0.1 + 500) * 5));
  });

  it('rounds a fractional cost up', () => {
    expect(costMicro({ input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, { ...sonnet, input_price: 0.1 })).toBe(1);
  });
});

describe('estimateTokens', () => {
  it('counts four characters of text to a token, across a whole request body', async () => {
    const { estimateTokens } = await import('../src/usage');
    expect(estimateTokens({ model: 'abcd', messages: [{ role: 'user', content: 'x'.repeat(400) }] })).toBe(1 + 1 + 100);
    expect(estimateTokens({ max_tokens: 1000, stream: true })).toBe(0);
  });

  it('counts an inline image as a flat amount, not by its size', async () => {
    const { estimateTokens } = await import('../src/usage');
    const big = 'A'.repeat(2_000_000);
    expect(estimateTokens({ url: `data:image/png;base64,${big}` })).toBe(1600);
    expect(estimateTokens({ type: 'base64', data: big })).toBe(2 + 1600); // "base64" itself is 6 characters
    // Long ordinary text is still counted by length.
    expect(estimateTokens('word '.repeat(2000))).toBe(2500);
  });
});

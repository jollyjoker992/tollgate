import { describe, expect, it } from 'vitest';
import { ChatStream, fromAnthropicError, fromAnthropicResponse, toAnthropicRequest } from '../src/anthropic-chat';

const ok = (body: Record<string, any>) => {
  const t = toAnthropicRequest(body);
  if (!t.ok) throw new Error(t.message);
  return t.body;
};
const refused = (body: Record<string, any>) => {
  const t = toAnthropicRequest(body);
  return t.ok ? 'accepted' : t.message;
};
const user = (content: unknown) => ({ role: 'user', content });

describe('toAnthropicRequest', () => {
  it('moves system messages to the top-level system prompt and keeps the rest in order', () => {
    expect(ok({ model: 'claude-x', messages: [{ role: 'system', content: 'Be brief.' }, user('hi'), { role: 'assistant', content: 'hello' }, { role: 'developer', content: [{ type: 'text', text: 'In Vietnamese.' }] }, user('more')] })).toEqual({
      model: 'claude-x',
      max_tokens: 16384,
      system: 'Be brief.\n\nIn Vietnamese.',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
        { role: 'user', content: [{ type: 'text', text: 'more' }] },
      ],
    });
  });

  it('turns images and PDFs into Anthropic blocks', () => {
    const body = ok({ model: 'm', messages: [user([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } },
      { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } },
      { type: 'file', file: { filename: 'r.pdf', file_data: 'data:application/pdf;base64,JVBERg==' } },
      { type: 'text', text: 'look' },
    ])] });
    expect(body.messages[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'image', source: { type: 'url', url: 'https://example.com/a.jpg' } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' }, title: 'r.pdf' },
      { type: 'text', text: 'look' },
    ]);
  });

  it('carries over the output limit and stop sequences, and drops sampling settings', () => {
    expect(ok({ model: 'm', messages: [user('x')], max_completion_tokens: 500, max_tokens: 900 }).max_tokens).toBe(500);
    expect(ok({ model: 'm', messages: [user('x')], max_tokens: 900 }).max_tokens).toBe(900);
    const body = ok({ model: 'm', messages: [user('x')], temperature: 1.7, top_p: 0.9, stop: ['END', ' ', 'STOP'], stream: true, stream_options: { include_usage: true }, response_format: { type: 'text' } });
    expect(body).toMatchObject({ stop_sequences: ['END', 'STOP'], stream: true });
    // Current Claude models reject sampling settings other than their defaults, so none are sent.
    for (const dropped of ['temperature', 'top_p', 'stream_options', 'response_format']) expect(body).not.toHaveProperty(dropped);
    expect(ok({ model: 'm', messages: [user('x')], stop: 'END' }).stop_sequences).toEqual(['END']);
  });

  it('drops empty messages, which Anthropic would reject', () => {
    expect(ok({ model: 'm', messages: [user('a'), { role: 'assistant', content: null }, { role: 'assistant', content: '' }, user('b')] }).messages).toHaveLength(2);
  });

  it('refuses what it cannot translate, saying why', () => {
    expect(refused({ model: 'm', messages: [user('x')], tools: [{ type: 'function' }] })).toMatch(/Tool use with Claude .* Use \/v1\/messages/);
    expect(refused({ model: 'm', messages: [{ role: 'tool', content: '{}' }] })).toMatch(/role "tool"/);
    expect(refused({ model: 'm', messages: [user([{ type: 'input_audio', input_audio: { data: 'x', format: 'wav' } }])] })).toMatch(/"input_audio" is not supported/);
    expect(refused({ model: 'm', messages: [user([{ type: 'file', file: { file_id: 'file-1' } }])] })).toMatch(/base64 "file_data"/);
    expect(refused({ model: 'm', messages: [user([{ type: 'file', file: { file_data: 'data:text/csv;base64,YQ==' } }])] })).toMatch(/must be sent as text/);
    expect(refused({ model: 'm', messages: [user([{ type: 'image_url', image_url: { url: 'ftp://x/a.png' } }])] })).toMatch(/http\(s\) or base64/);
    expect(refused({ model: 'm', messages: [{ role: 'system', content: 'only this' }] })).toMatch(/At least one/);
    expect(refused({ model: 'm', messages: 'nope' })).toMatch(/must be an array/);
    expect(refused({ model: 'm', messages: [user('x')], n: 2 })).toMatch(/"n" greater than 1/);
  });
});

describe('fromAnthropicResponse', () => {
  it('gives an OpenAI chat completion and the reply to store', () => {
    const { completion, reply } = fromAnthropicResponse({
      id: 'msg_1', model: 'claude-x', stop_reason: 'max_tokens',
      content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'there' }],
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 30, cache_creation_input_tokens: 2 },
    }, 1700000000);
    expect(completion).toEqual({
      id: 'msg_1', object: 'chat.completion', created: 1700000000, model: 'claude-x',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello there' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 42, completion_tokens: 5, total_tokens: 47, prompt_tokens_details: { cached_tokens: 30 } },
    });
    expect(reply).toEqual({ message: { role: 'assistant', content: 'Hello there' }, vendorId: 'msg_1', model: 'claude-x', stopReason: 'length' });
  });

  it('maps each stop reason', () => {
    const finish = (stop_reason: string) => fromAnthropicResponse({ stop_reason, content: [] }, 0).completion.choices[0].finish_reason;
    expect(['end_turn', 'stop_sequence', 'max_tokens', 'refusal', 'something_new'].map(finish)).toEqual(['stop', 'stop', 'length', 'content_filter', 'stop']);
  });

  it('rewraps an Anthropic error in OpenAI\'s shape', () => {
    expect(JSON.parse(fromAnthropicError('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'))).toEqual({
      error: { message: 'Overloaded', type: 'overloaded_error', param: null, code: 'overloaded_error' },
    });
    expect(JSON.parse(fromAnthropicError('<html>bad gateway</html>')).error.type).toBe('api_error');
  });
});

describe('ChatStream', () => {
  const sse = (events: unknown[]) => events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const EVENTS = [
    { type: 'message_start', message: { id: 'msg_1', model: 'claude-x', usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'ping' },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Xin ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'chào' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' },
  ];
  const run = (stream: ChatStream, bytes: Uint8Array, step: number) => {
    let out = '';
    const decoder = new TextDecoder();
    for (let i = 0; i < bytes.length; i += step) out += decoder.decode(stream.push(bytes.subarray(i, i + step)), { stream: true });
    return out + decoder.decode(stream.end());
  };
  const parse = (out: string) => out.split('\n\n').filter(Boolean).map((line) => (line === 'data: [DONE]' ? '[DONE]' : JSON.parse(line.slice(6))));

  it('produces OpenAI chunks: a role, the text, a finish reason, then [DONE]', () => {
    const stream = new ChatStream(false, 1700000000);
    const chunks = parse(run(stream, new TextEncoder().encode(sse(EVENTS)), 1 << 20));
    expect(chunks.map((c) => (c === '[DONE]' ? c : [c.choices[0].delta, c.choices[0].finish_reason]))).toEqual([
      [{ role: 'assistant', content: '' }, null],
      [{ content: 'Xin ' }, null],
      [{ content: 'chào' }, null],
      [{}, 'stop'],
      '[DONE]',
    ]);
    expect(chunks[0]).toMatchObject({ id: 'msg_1', object: 'chat.completion.chunk', created: 1700000000, model: 'claude-x' });
    expect(stream.reply()).toEqual({ message: { role: 'assistant', content: 'Xin chào' }, vendorId: 'msg_1', model: 'claude-x', stopReason: 'stop' });
  });

  it('adds the usage chunk only when the caller asked for it', () => {
    const chunks = parse(run(new ChatStream(true, 0), new TextEncoder().encode(sse(EVENTS)), 1 << 20));
    expect(chunks.at(-2)).toMatchObject({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 7, total_tokens: 17 } });
    expect(chunks.at(-1)).toBe('[DONE]');
  });

  it('gives the same output however the bytes are split, even inside a character', () => {
    const bytes = new TextEncoder().encode(sse(EVENTS));
    const whole = run(new ChatStream(true, 0), bytes, 1 << 20);
    expect(run(new ChatStream(true, 0), bytes, 1)).toBe(whole);
    expect(run(new ChatStream(true, 0), bytes, 7)).toBe(whole);
  });

  it('closes the stream properly when the upstream is cut short, keeping the partial reply', () => {
    const stream = new ChatStream(false, 0);
    const chunks = parse(run(stream, new TextEncoder().encode(sse(EVENTS.slice(0, 5))), 1 << 20));
    expect(chunks.at(-1)).toBe('[DONE]');
    expect(chunks.at(-2).choices[0]).toEqual({ index: 0, delta: {}, finish_reason: 'stop' });
    expect(stream.reply()).toEqual({ message: { role: 'assistant', content: 'Xin ' }, vendorId: 'msg_1', model: 'claude-x', stopReason: null });
  });

  it('passes on an error raised mid-stream, in OpenAI\'s shape', () => {
    const out = run(new ChatStream(false, 0), new TextEncoder().encode(sse([EVENTS[0], { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }])), 1 << 20);
    expect(parse(out)[1]).toEqual({ error: { message: 'Overloaded', type: 'overloaded_error', param: null, code: 'overloaded_error' } });
  });

  it('has no reply when nothing arrived', () => {
    const stream = new ChatStream(false, 0);
    expect(new TextDecoder().decode(stream.end())).toBe('data: [DONE]\n\n');
    expect(stream.reply()).toBeNull();
  });
});

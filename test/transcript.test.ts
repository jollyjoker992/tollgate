import { describe, expect, it } from 'vitest';
import { matchingPrefix, messageText } from '../src/conversations';
import { ReplyCollector, replyFromBody } from '../src/transcript';

const feed = (api: 'messages' | 'chat', events: unknown[]) => {
  const collector = new ReplyCollector(api);
  for (const e of events) collector.event(e);
  return collector.result();
};

describe('ReplyCollector (Anthropic)', () => {
  const events = [
    { type: 'message_start', message: { id: 'msg_1', model: 'claude-x' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'there' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'get', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '1}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
  ];

  it('rebuilds the same message a non-streamed response carries', () => {
    expect(feed('messages', events)).toEqual({
      vendorId: 'msg_1',
      model: 'claude-x',
      stopReason: 'tool_use',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hm', signature: 'sig' },
          { type: 'text', text: 'Hi there' },
          { type: 'tool_use', id: 't1', name: 'get', input: { a: 1 } },
        ],
      },
    });
  });

  it('keeps what arrived when the stream is cut mid tool call', () => {
    const cut = feed('messages', events.slice(0, 11));
    expect(cut?.stopReason).toBeNull();
    expect(cut?.message.content[2]).toEqual({ type: 'tool_use', id: 't1', name: 'get', input: {} });
    expect(cut?.message.content[1].text).toBe('Hi there');
  });

  it('gives nothing when no content arrived', () => {
    expect(feed('messages', [events[0]])).toBeNull();
  });
});

describe('ReplyCollector (OpenAI)', () => {
  it('joins text and tool call fragments', () => {
    const reply = feed('chat', [
      { id: 'c1', model: 'gpt-x', choices: [{ delta: { role: 'assistant', content: 'He' } }] },
      { id: 'c1', choices: [{ delta: { content: 'y' } }] },
      { id: 'c1', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get', arguments: '{"a"' } }] } }] },
      { id: 'c1', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] } }] },
      { id: 'c1', choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      { id: 'c1', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ]);
    expect(reply).toEqual({
      vendorId: 'c1',
      model: 'gpt-x',
      stopReason: 'tool_calls',
      message: {
        role: 'assistant',
        content: 'Hey',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get', arguments: '{"a":1}' } }],
      },
    });
  });
});

describe('replyFromBody', () => {
  it('reads an Anthropic response', () => {
    expect(replyFromBody('messages', { id: 'm', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'a' }] })).toEqual({
      vendorId: 'm', model: 'x', stopReason: 'end_turn', message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
    });
  });

  it('reads an OpenAI response and gives nothing for an unexpected body', () => {
    expect(replyFromBody('chat', { id: 'c', model: 'x', choices: [{ message: { role: 'assistant', content: 'a' }, finish_reason: 'stop' }] })?.stopReason).toBe('stop');
    expect(replyFromBody('chat', { choices: [] })).toBeNull();
    expect(replyFromBody('messages', 'nope')).toBeNull();
  });
});

describe('matchingPrefix', () => {
  const u = (hash: string) => ({ role: 'user', hash });
  const a = (hash: string) => ({ role: 'assistant', hash });

  it('keeps everything when the client continues the conversation', () => {
    expect(matchingPrefix([u('1'), a('2')], [u('1'), a('2'), u('3')])).toBe(2);
  });

  it('accepts a reshaped copy of a stored assistant message', () => {
    expect(matchingPrefix([u('1'), a('ours')], [u('1'), a('theirs'), u('3')])).toBe(2);
  });

  it('stops at an edited user message', () => {
    expect(matchingPrefix([u('1'), a('2'), u('3'), a('4')], [u('1'), a('2'), u('edited')])).toBe(2);
    expect(matchingPrefix([u('1'), a('2')], [u('other')])).toBe(0);
  });

  it('stops where roles differ, and never runs past what was sent', () => {
    expect(matchingPrefix([u('1'), a('2')], [u('1'), u('2')])).toBe(1);
    expect(matchingPrefix([u('1'), a('2'), u('3'), a('4')], [u('1')])).toBe(1);
    expect(matchingPrefix([], [u('1')])).toBe(0);
  });
});

describe('messageText', () => {
  it('reads string and block content, ignoring non-text parts', () => {
    expect(messageText({ content: 'plain' })).toBe('plain');
    expect(messageText({ content: [{ type: 'image' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })).toBe('a b');
    expect(messageText(undefined)).toBe('');
  });
});

// A stand-in for the vendors, for local end-to-end runs. It answers the
// Anthropic Messages and OpenAI Chat Completions endpoints with fixed token
// counts and records every request it receives.
import http from 'node:http';

export const USAGE = { input: 100, output: 50 };
/** A stand-in generated image: 6000 bytes, returned when the last user message is "draw". */
export const DRAWING = Buffer.alloc(6000, 7);
const drawingUrl = `data:image/png;base64,${DRAWING.toString('base64')}`;

export function startFakeUpstream(port) {
  const seen = [];

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    seen.push({ path: req.url, headers: req.headers, body });

    const sse = (events) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of events) res.write(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`);
      res.end();
    };
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (body.model === 'boom') return json(500, { type: 'error', error: { type: 'api_error', message: 'boom' } });

    if (req.url === '/v1/messages') {
      const usage = { input_tokens: USAGE.input, output_tokens: USAGE.output };
      if (!body.stream) {
        return json(200, { id: 'msg_fake', model: 'claude-test-0001', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', usage });
      }
      return sse([
        { type: 'message_start', message: { id: 'msg_fake_stream', model: 'claude-test-0001', usage: { input_tokens: USAGE.input, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hel' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"q":' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"x"}' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: USAGE.output } },
        { type: 'message_stop' },
      ]);
    }

    if (req.url === '/v1/messages/count_tokens') return json(200, { input_tokens: USAGE.input });

    if (req.url === '/chat/completions' || req.url === '/v1/chat/completions') {
      const usage = { prompt_tokens: USAGE.input, completion_tokens: USAGE.output };
      const draw = body.messages?.at(-1)?.content === 'draw';
      const images = [{ type: 'image_url', image_url: { url: drawingUrl } }];
      if (!body.stream) {
        if (draw) {
          return json(200, { id: 'chatcmpl-draw', model: 'gpt-test-0001', choices: [{ message: { role: 'assistant', content: 'done', images }, finish_reason: 'stop' }], usage });
        }
        return json(200, { id: 'chatcmpl-fake', model: 'gpt-test-0001', object: 'chat.completion', choices: [{ message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }], usage });
      }
      const meta = { id: 'chatcmpl-fake-stream', model: 'gpt-test-0001' };
      const events = [
        { ...meta, choices: [{ delta: { role: 'assistant', content: 'hel' } }] },
        { ...meta, choices: [{ delta: { content: 'lo' } }] },
        ...(draw ? [{ ...meta, choices: [{ delta: { images } }] }] : []),
        { ...meta, choices: [{ delta: {}, finish_reason: 'stop' }] },
      ];
      // Like the real API: token counts are streamed only when asked for.
      if (body.stream_options?.include_usage) events.push({ choices: [], usage });
      return sse([...events, '[DONE]']);
    }

    json(404, { error: 'fake upstream: no such route' });
  });

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, seen })));
}

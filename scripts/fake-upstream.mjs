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
  /** Paths of slow streams the caller hung up on before they finished. */
  const cutOff = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const lastTextOf = (message) => {
    const c = message?.content;
    return typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p?.type === 'text').map((p) => p.text).join('') : '';
  };
  /** The text of the last message, whether its content is a string or a list of parts. */
  const lastText = (body) => lastTextOf(body.messages?.at(-1));

  /** The fake Files API: id -> { filename, bytes, expires, generated, deleted }. */
  const files = new Map();
  let fileCount = 0;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBytes = Buffer.concat(chunks);
    const isJson = (req.headers['content-type'] ?? '').includes('application/json');
    const body = isJson && rawBytes.length ? JSON.parse(rawBytes.toString()) : {};
    seen.push({ path: req.url, method: req.method, headers: req.headers, body });

    // ---- Files API ----
    if (req.url === '/v1/files' && req.method === 'POST') {
      const text = rawBytes.toString('latin1');
      const filename = /name="file"; filename="([^"]*)"/.exec(text)?.[1] ?? 'unnamed';
      const expires = Number(/name="expires_in_seconds"\r\n\r\n(\d+)/.exec(text)?.[1] ?? 0);
      const start = text.indexOf('\r\n\r\n', text.indexOf('name="file"')) + 4;
      const bytes = rawBytes.subarray(start, text.indexOf('\r\n--', start));
      const id = `file_up_${++fileCount}`;
      files.set(id, { filename, bytes, expires, generated: false, deleted: false });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id, type: 'file', filename, downloadable: false }));
    }
    const fileRoute = /^\/v1\/files\/([^/]+)(\/content)?$/.exec(req.url);
    if (fileRoute) {
      const file = files.get(fileRoute[1]);
      const missing = () => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"type":"error","error":{"type":"not_found_error","message":"File not found."}}'); };
      if (!file || file.deleted) return missing();
      if (req.method === 'DELETE') { file.deleted = true; res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
      if (fileRoute[2]) {
        if (!file.generated) { res.writeHead(400); return res.end('{"type":"error","error":{"type":"invalid_request_error","message":"not downloadable"}}'); }
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(file.bytes);
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: fileRoute[1], filename: file.filename, mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', downloadable: file.generated }));
    }

    // ---- a code-execution job: "merges" the uploaded files into one ----
    if (req.url === '/v1/messages' && body.tools?.some((t) => t.name === 'code_execution')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let finished = false;
      res.on('close', () => { if (!finished) cutOff.push('job'); });
      const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      const resumed = body.messages.at(-1).role === 'assistant';
      const inputs = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'container_upload').map((b) => b.file_id);
      const asked = body.messages.filter((m) => m.role === 'user').map(lastTextOf);
      const run = async () => {
        send({ type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'bash_code_execution' } });
        send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command": "python merge.py"}' } });
        send({ type: 'content_block_stop', index: 0 });
        if (asked.includes('slow job')) await sleep(6000);
        const out = `file_out_${++fileCount}`;
        const parts = inputs.map((id) => files.get(id)).filter((f) => f && !f.deleted);
        files.set(out, { filename: 'merged.xlsx', bytes: Buffer.concat([Buffer.from(`MERGED ${parts.map((f) => f.filename).join('+')}:`), ...parts.map((f) => f.bytes)]), generated: true, deleted: false });
        send({ type: 'content_block_start', index: 1, content_block: { type: 'bash_code_execution_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'bash_code_execution_result', stdout: 'merged.xlsx', stderr: '', return_code: 0, content: [{ file_id: out }] } } });
        send({ type: 'content_block_stop', index: 1 });
      };
      send({ type: 'message_start', message: { id: resumed ? 'msg_job_2' : 'msg_job', model: 'claude-test-0001', container: { id: 'container_1' }, usage: { input_tokens: USAGE.input, output_tokens: 1 } } });
      if (asked.includes('long job') && !resumed) {
        // A long turn: the API pauses it; the caller must send it back to continue.
        send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Working. ' } });
        send({ type: 'content_block_stop', index: 0 });
        send({ type: 'message_delta', delta: { stop_reason: 'pause_turn' }, usage: { output_tokens: USAGE.output } });
      } else {
        await run();
        if (!res.destroyed) {
          send({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } });
          send({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: `Merged ${inputs.length} files.` } });
          send({ type: 'content_block_stop', index: 2 });
          send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: USAGE.output } });
        }
      }
      if (res.destroyed) return;
      send({ type: 'message_stop' });
      finished = true;
      return res.end();
    }

    const sse = (events) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of events) res.write(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`);
      res.end();
    };
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    // "slow": 40 pieces of text, one every 50 ms, so a test can stop part-way.
    if (lastText(body) === 'slow' && body.stream) {
      let finished = false;
      res.on('close', () => { if (!finished) cutOff.push(req.url); });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const anthropic = req.url === '/v1/messages';
      const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      if (anthropic) {
        send({ type: 'message_start', message: { id: 'msg_slow', model: 'claude-test-0001', usage: { input_tokens: USAGE.input, output_tokens: 1 } } });
        send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      }
      for (let i = 0; i < 40 && !res.destroyed; i++) {
        send(anthropic ? { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `piece-${i} ` } } : { id: 'chatcmpl-slow', model: 'gpt-test-0001', choices: [{ delta: { content: `piece-${i} ` } }] });
        await sleep(50);
      }
      if (res.destroyed) return;
      if (anthropic) { send({ type: 'content_block_stop', index: 0 }); send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: USAGE.output } }); send({ type: 'message_stop' }); }
      else { send({ id: 'chatcmpl-slow', choices: [{ delta: {}, finish_reason: 'stop' }] }); send({ choices: [], usage: { prompt_tokens: USAGE.input, completion_tokens: USAGE.output } }); res.write('data: [DONE]\n\n'); }
      finished = true;
      return res.end();
    }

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

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, seen, cutOff, files })));
}

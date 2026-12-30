// End-to-end check: runs the real Worker locally (wrangler dev, with its D1
// database and Durable Object) against a fake vendor, then exercises the
// admin API, both proxy endpoints, metering and every limit.
//
//   npm run smoke
import { spawn, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { startFakeUpstream, DRAWING } from './fake-upstream.mjs';

const GATEWAY_PORT = 8797;
const UPSTREAM_PORT = 8799;
const STATE = '.wrangler/smoke';
const ADMIN = 'smoke-admin-token';
const MAX_BODY = 20000;
const base = `http://127.0.0.1:${GATEWAY_PORT}`;
const fake = `http://127.0.0.1:${UPSTREAM_PORT}`;

rmSync(STATE, { recursive: true, force: true });
// The Worker serves the built site, so build it first.
execFileSync('node', ['scripts/build-site.mjs'], { stdio: 'ignore' });
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'tollgate', '--local', '--persist-to', STATE], {
  stdio: 'ignore',
  env: { ...process.env, CI: '1' },
});

const { server: upstream, seen, cutOff, files: vendorFiles } = await startFakeUpstream(UPSTREAM_PORT);
const vars = {
  ADMIN_TOKEN: ADMIN,
  ANTHROPIC_API_KEY: 'vendor-anthropic',
  OPENAI_API_KEY: 'vendor-openai',
  ANTHROPIC_BASE_URL: fake,
  OPENAI_BASE_URL: fake,
  MAX_BODY_BYTES: String(MAX_BODY),
};
const wrangler = spawn(
  'npx',
  ['wrangler', 'dev', '--port', String(GATEWAY_PORT), '--persist-to', STATE, '--show-interactive-dev-session=false',
    ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
  { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } },
);
let log = '';
wrangler.stdout.on('data', (d) => (log += d));
wrangler.stderr.on('data', (d) => (log += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, { key, admin, body, headers } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(admin ? { authorization: `Bearer ${ADMIN}` } : {}),
      ...(key ? { 'x-api-key': key } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
};

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
};
/** Usage is settled after the response is sent, so wait for it to land. */
const spent = async (key, expected) => {
  for (let i = 0; i < 50; i++) {
    const me = (await call('GET', '/v1/me', { key })).json;
    if (Math.abs(me.spent_usd - expected) < 1e-9) return me;
    await sleep(100);
  }
  assert.fail(`spend never reached ${expected}: ${JSON.stringify((await call('GET', '/v1/me', { key })).json)}`);
};

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + '/healthz')).ok) break; } catch {}
    if (i > 150) throw new Error('wrangler dev did not start');
    await sleep(200);
  }

  const msg = (over = {}) => ({ model: 'claude-test', max_tokens: 1000, messages: [{ role: 'user', content: 'hi' }], ...over });
  let userId, key;

  await check('admin API requires the admin token', async () => {
    assert.equal((await call('GET', '/admin/users')).status, 401);
    assert.equal((await call('GET', '/admin/users', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  });

  await check('admin creates models, a user and a key', async () => {
    // $1 / $2 per million tokens: one fake call (100 in, 50 out) costs $0.0002.
    const price = { input_price: 1, output_price: 2, max_output_tokens: 4000 };
    assert.equal((await call('PUT', '/admin/models/anthropic/claude-test', { admin: true, body: price })).status, 200);
    assert.equal((await call('PUT', '/admin/models/openai/gpt-test', { admin: true, body: price })).status, 200);
    assert.equal((await call('PUT', '/admin/models/anthropic/claude-secret', { admin: true, body: price })).status, 200);
    assert.equal((await call('PUT', '/admin/models/anthropic/boom', { admin: true, body: price })).status, 200);
    assert.equal((await call('PUT', '/admin/models/nope/x', { admin: true, body: price })).status, 400);

    const user = await call('POST', '/admin/users', {
      admin: true,
      body: { name: 'Smoke', monthly_budget_usd: 0.001, rpm: 0, allowed_models: ['anthropic/claude-test', 'openai/gpt-test', 'anthropic/boom'] },
    });
    assert.equal(user.status, 201);
    userId = user.json.id;
    const issued = await call('POST', `/admin/users/${userId}/keys`, { admin: true, body: { name: 'laptop' } });
    assert.equal(issued.status, 201);
    key = issued.json.key;
    assert.match(key, /^tg_/);
  });

  await check('requests without a valid key are refused in each API\'s error shape', async () => {
    const a = await call('POST', '/v1/messages', { body: msg() });
    assert.equal(a.status, 401);
    assert.equal(a.json.error.type, 'authentication_error');
    assert.equal(a.json.type, 'error');
    const o = await call('POST', '/v1/chat/completions', { key: 'tg_wrong', body: msg() });
    assert.equal(o.status, 401);
    assert.equal(o.json.error.code, 'authentication_error');
  });

  await check('/v1/models lists only what the key may use', async () => {
    const ids = (await call('GET', '/v1/models', { key })).json.data.map((m) => m.id);
    assert.deepEqual(ids, ['anthropic/boom', 'anthropic/claude-test', 'openai/gpt-test']);
  });

  await check('a model outside the allowlist is refused; an unknown one is not found', async () => {
    assert.equal((await call('POST', '/v1/messages', { key, body: msg({ model: 'claude-secret' }) })).status, 403);
    assert.equal((await call('POST', '/v1/messages', { key, body: msg({ model: 'claude-nope' }) })).status, 404);
    assert.equal((await call('POST', '/v1/messages', { key, body: msg({ model: 'openai/gpt-test' }) })).status, 400);
    assert.equal(seen.length, 0, 'refused requests must not reach the vendor');
  });

  await check('/v1/messages proxies, swaps in the vendor key, and meters', async () => {
    const res = await call('POST', '/v1/messages', { key, body: msg(), headers: { 'anthropic-beta': 'some-beta' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.content[0].text, 'hello');
    assert.ok(res.headers.get('x-tollgate-request-id'));
    const sent = seen.at(-1);
    assert.equal(sent.path, '/v1/messages');
    assert.equal(sent.headers['x-api-key'], 'vendor-anthropic');
    assert.equal(sent.headers['anthropic-beta'], 'some-beta');
    assert.equal(sent.headers['anthropic-version'], '2023-06-01');
    assert.equal(sent.body.model, 'claude-test');
    await spent(key, 0.0002);
  });

  await check('max_tokens above the cap is clamped', async () => {
    await call('POST', '/v1/messages', { key, body: msg({ max_tokens: 999999 }) });
    assert.equal(seen.at(-1).body.max_tokens, 4000);
    await spent(key, 0.0004);
  });

  await check('streamed /v1/messages passes through intact and is metered', async () => {
    const res = await call('POST', '/v1/messages', { key, body: msg({ stream: true }) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    assert.match(res.text, /"type":"message_stop"/);
    await spent(key, 0.0006);
  });

  await check('/v1/chat/completions routes by provider prefix and meters a stream', async () => {
    const res = await call('POST', '/v1/chat/completions', {
      key,
      headers: { authorization: `Bearer ${key}`, 'x-api-key': '' },
      body: { model: 'openai/gpt-test', stream: true, messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(res.status, 200);
    assert.match(res.text, /\[DONE\]/);
    const sent = seen.at(-1);
    assert.equal(sent.path, '/chat/completions');
    assert.equal(sent.headers.authorization, 'Bearer vendor-openai');
    assert.equal(sent.body.model, 'gpt-test');
    assert.equal(sent.body.stream_options.include_usage, true);
    assert.equal(sent.body.max_completion_tokens, 4000);
    await spent(key, 0.0008);
  });

  await check('a vendor error is passed through and costs nothing', async () => {
    const res = await call('POST', '/v1/messages', { key, body: msg({ model: 'boom' }) });
    assert.equal(res.status, 500);
    assert.equal(res.json.error.message, 'boom');
    await sleep(300);
    await spent(key, 0.0008);
  });

  await check('count_tokens is proxied and free', async () => {
    const res = await call('POST', '/v1/messages/count_tokens', { key, body: msg() });
    assert.equal(res.json.input_tokens, 100);
    await spent(key, 0.0008);
  });

  await check('the budget stops requests once it is spent', async () => {
    assert.equal((await call('POST', '/v1/messages', { key, body: msg() })).status, 200);
    await spent(key, 0.001);
    const before = seen.length;
    const res = await call('POST', '/v1/messages', { key, body: msg() });
    assert.equal(res.status, 402);
    assert.equal(res.json.error.type, 'billing_error');
    assert.equal(seen.length, before, 'an over-budget request must not reach the vendor');
  });

  await check('usage is recorded per request and summarised', async () => {
    const rows = (await call('GET', `/admin/usage?user_id=${userId}`, { admin: true })).json.usage;
    assert.equal(rows.length, 6);
    assert.equal(rows.filter((r) => r.status === 200).length, 5);
    assert.ok(rows.every((r) => r.complete === 1));
    const summary = (await call('GET', '/admin/usage/summary', { admin: true })).json.rows;
    const total = summary.reduce((sum, r) => sum + r.cost_usd, 0);
    assert.ok(Math.abs(total - 0.001) < 1e-9);
    const detail = (await call('GET', `/admin/users/${userId}`, { admin: true })).json;
    assert.equal(detail.usage.spent_usd, 0.001);
    assert.equal(detail.usage.reserved_usd, 0);
  });

  await check('raising the budget lets requests through again', async () => {
    await call('PATCH', `/admin/users/${userId}`, { admin: true, body: { monthly_budget_usd: 1 } });
    assert.equal((await call('POST', '/v1/messages', { key, body: msg() })).status, 200);
  });

  await check('an oversized body is refused before reaching the vendor', async () => {
    const before = seen.length;
    const res = await call('POST', '/v1/messages', { key, body: msg({ system: 'x'.repeat(MAX_BODY) }) });
    assert.equal(res.status, 413);
    assert.equal(res.json.error.type, 'request_too_large');
    assert.equal(seen.length, before);
  });

  await check('requests per minute are limited, with a retry-after', async () => {
    const u = (await call('POST', '/admin/users', {
      admin: true, body: { name: 'Fast', monthly_budget_usd: 1, rpm: 2, allowed_models: ['*'] },
    })).json;
    const k = (await call('POST', `/admin/users/${u.id}/keys`, { admin: true })).json.key;
    assert.equal((await call('POST', '/v1/messages', { key: k, body: msg() })).status, 200);
    assert.equal((await call('POST', '/v1/messages', { key: k, body: msg() })).status, 200);
    const limited = await call('POST', '/v1/messages', { key: k, body: msg() });
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error.type, 'rate_limit_error');
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
  });

  await check('parallel requests cannot overspend a nearly-empty budget', async () => {
    const other = (await call('POST', '/admin/users', {
      admin: true, body: { name: 'Parallel', monthly_budget_usd: 0.0002, rpm: 0, allowed_models: ['*'] },
    })).json;
    const k = (await call('POST', `/admin/users/${other.id}/keys`, { admin: true })).json.key;
    const results = await Promise.all(Array.from({ length: 8 }, () => call('POST', '/v1/messages', { key: k, body: msg() })));
    const okCount = results.filter((r) => r.status === 200).length;
    assert.equal(okCount, 1, `exactly one of 8 parallel requests fits the budget, got ${okCount}`);
    assert.ok(results.every((r) => [200, 429, 402].includes(r.status)));
    await spent(k, 0.0002);
  });

  await check('a revoked key and a disabled user stop working', async () => {
    const keys = (await call('GET', `/admin/users/${userId}/keys`, { admin: true })).json.keys;
    assert.equal(keys[0].key_prefix, key.slice(0, 10));
    const second = (await call('POST', `/admin/users/${userId}/keys`, { admin: true })).json;
    assert.equal((await call('DELETE', `/admin/keys/${keys[0].id}`, { admin: true })).status, 200);
    assert.equal((await call('GET', '/v1/me', { key })).status, 401);
    assert.equal((await call('GET', '/v1/me', { key: second.key })).status, 200);
    await call('PATCH', `/admin/users/${userId}`, { admin: true, body: { status: 'disabled' } });
    assert.equal((await call('GET', '/v1/me', { key: second.key })).status, 401);
  });

  // ---- conversation history ---------------------------------------------------

  const CONV = 'x-tollgate-conversation-id';
  const newUser = async (name) => {
    const u = (await call('POST', '/admin/users', {
      admin: true, body: { name, monthly_budget_usd: 1, rpm: 0, allowed_models: ['*'] },
    })).json;
    return { id: u.id, key: (await call('POST', `/admin/users/${u.id}/keys`, { admin: true })).json.key };
  };
  const writer = await newUser('Writer');
  const wkey = writer.key;
  /** Storage happens after the response is sent, so wait for the expected message count. */
  const conversation = async (id, count, k = wkey) => {
    for (let i = 0; i < 50; i++) {
      const res = await call('GET', `/v1/conversations/${id}`, { key: k });
      if (res.status === 200 && res.json.message_count === count && res.json.messages.length === count) return res.json;
      await sleep(100);
    }
    assert.fail(`conversation ${id} never reached ${count} messages: ${(await call('GET', `/v1/conversations/${id}`, { key: k })).text}`);
  };
  const user = (content) => ({ role: 'user', content });
  const turn = (id, messages, over = {}) =>
    call('POST', '/v1/messages', { key: wkey, headers: { [CONV]: id }, body: msg({ messages, system: 'Be brief.', ...over }) });

  await check('a request without the conversation header stores nothing', async () => {
    assert.equal((await call('POST', '/v1/messages', { key: wkey, body: msg() })).status, 200);
    await spent(wkey, 0.0002);
    assert.deepEqual((await call('GET', '/v1/conversations', { key: wkey })).json.conversations, []);
  });

  await check('a turn is stored with the vendor\'s own reply and metadata', async () => {
    const res = await turn('conv-alpha-1', [user('What is a tollgate?')]);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(CONV), 'conv-alpha-1');
    const c = await conversation('conv-alpha-1', 2);
    assert.equal(c.title, 'What is a tollgate?');
    assert.equal(c.api, 'messages');
    assert.equal(c.model, 'anthropic/claude-test');
    assert.equal(c.system, 'Be brief.');
    assert.deepEqual(c.usage, { input_tokens: 100, output_tokens: 50, cost_usd: 0.0002 });
    assert.deepEqual(c.messages[0].message, user('What is a tollgate?'));
    assert.equal(c.messages[0].vendor_id, undefined);
    const reply = c.messages[1];
    assert.deepEqual(reply.message, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] });
    assert.equal(reply.vendor_id, 'msg_fake');
    assert.equal(reply.model, 'claude-test-0001');
    assert.equal(reply.stop_reason, 'end_turn');
    assert.equal(reply.complete, true);
    assert.equal(reply.request_id, res.headers.get('x-tollgate-request-id'));
    assert.deepEqual(reply.usage, { input_tokens: 100, output_tokens: 50, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.0002 });
  });

  await check('the next turn appends, and keeps the earlier reply\'s metadata', async () => {
    // The client sends the reply back reshaped (a plain string); ours must survive.
    await turn('conv-alpha-1', [user('What is a tollgate?'), { role: 'assistant', content: 'hello' }, user('And a turnpike?')]);
    const c = await conversation('conv-alpha-1', 4);
    assert.deepEqual(c.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
    assert.equal(c.messages[1].vendor_id, 'msg_fake');
    assert.deepEqual(c.messages[1].message.content, [{ type: 'text', text: 'hello' }]);
    assert.deepEqual(c.messages[2].message, user('And a turnpike?'));
    assert.equal(c.usage.cost_usd, 0.0004);
    assert.equal(c.title, 'What is a tollgate?');
  });

  await check('regenerating a reply replaces the tail instead of duplicating it', async () => {
    await turn('conv-alpha-1', [user('What is a tollgate?'), { role: 'assistant', content: 'hello' }, user('And a turnpike?')]);
    const c = await conversation('conv-alpha-1', 4);
    assert.equal(c.usage.cost_usd, 0.0006, 'every turn is still counted in the totals');
  });

  await check('editing an earlier message rewrites the conversation from that point', async () => {
    await turn('conv-alpha-1', [user('What is a toll road?')]);
    const c = await conversation('conv-alpha-1', 2);
    assert.deepEqual(c.messages[0].message, user('What is a toll road?'));
  });

  await check('a streamed reply is rebuilt as the full message, tool calls included', async () => {
    const res = await turn('conv-stream-1', [user('stream it')], { stream: true });
    assert.match(res.text, /message_stop/);
    const reply = (await conversation('conv-stream-1', 2)).messages[1];
    assert.deepEqual(reply.message, {
      role: 'assistant',
      content: [{ type: 'text', text: 'hello' }, { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: { q: 'x' } }],
    });
    assert.equal(reply.vendor_id, 'msg_fake_stream');
    assert.equal(reply.stop_reason, 'end_turn');
    assert.equal(reply.usage.output_tokens, 50);
  });

  await check('chat completions conversations are stored too, streamed or not', async () => {
    const chat = (id, stream) => call('POST', '/v1/chat/completions', {
      key: wkey, headers: { [CONV]: id },
      body: { model: 'openai/gpt-test', stream, messages: [{ role: 'system', content: 'Be brief.' }, user('hi there')] },
    });
    assert.equal((await chat('conv-chat-plain', false)).status, 200);
    assert.equal((await chat('conv-chat-stream', true)).status, 200);
    const plain = await conversation('conv-chat-plain', 3);
    assert.equal(plain.api, 'chat');
    assert.equal(plain.title, 'hi there');
    assert.deepEqual(plain.messages[2].message, { role: 'assistant', content: 'hello' });
    assert.equal(plain.messages[2].vendor_id, 'chatcmpl-fake');
    assert.equal(plain.messages[2].stop_reason, 'stop');
    const streamed = (await conversation('conv-chat-stream', 3)).messages[2];
    assert.deepEqual(streamed.message, { role: 'assistant', content: 'hello' });
    assert.equal(streamed.vendor_id, 'chatcmpl-fake-stream');
    assert.equal(streamed.model, 'gpt-test-0001');
    assert.equal(streamed.stop_reason, 'stop');
  });

  await check('a conversation cannot switch API format, and bad ids are refused', async () => {
    const before = seen.length;
    const res = await call('POST', '/v1/chat/completions', {
      key: wkey, headers: { [CONV]: 'conv-alpha-1' }, body: { model: 'openai/gpt-test', messages: [user('hi')] },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error.message, /started on \/v1\/messages/);
    assert.equal((await turn('short', [user('hi')])).status, 400);
    assert.equal((await turn('has spaces in it', [user('hi')])).status, 400);
    assert.equal(seen.length, before);
  });

  await check('a failed request stores nothing', async () => {
    assert.equal((await turn('conv-failed-1', [user('hi')], { model: 'boom' })).status, 500);
    await sleep(400);
    assert.equal((await call('GET', '/v1/conversations/conv-failed-1', { key: wkey })).status, 404);
  });

  await check('the list is newest first, pages, and can be retitled', async () => {
    const list = (await call('GET', '/v1/conversations', { key: wkey })).json;
    assert.deepEqual(list.conversations.map((c) => c.id).sort(), ['conv-alpha-1', 'conv-chat-plain', 'conv-chat-stream', 'conv-stream-1']);
    assert.ok(list.conversations.every((c, i, all) => i === 0 || all[i - 1].updated_at >= c.updated_at));
    assert.equal(list.conversations[0].messages, undefined, 'the list carries metadata only');
    const page = (await call('GET', '/v1/conversations?limit=1', { key: wkey })).json;
    assert.equal(page.conversations.length, 1);
    assert.equal(page.next_before, page.conversations[0].updated_at);
    const rest = (await call('GET', `/v1/conversations?before=${page.next_before}`, { key: wkey })).json;
    assert.ok(!rest.conversations.some((c) => c.id === page.conversations[0].id));
    assert.equal((await call('PATCH', '/v1/conversations/conv-alpha-1', { key: wkey, body: { title: 'Toll roads' } })).status, 200);
    assert.equal((await conversation('conv-alpha-1', 2)).title, 'Toll roads');
    const tail = (await call('GET', '/v1/conversations/conv-alpha-1?after=0', { key: wkey })).json;
    assert.deepEqual(tail.messages.map((m) => m.seq), [1]);
  });

  await check('one user cannot read, reuse or delete another user\'s conversation', async () => {
    const other = await newUser('Reader');
    assert.equal((await call('GET', '/v1/conversations/conv-alpha-1', { key: other.key })).status, 404);
    assert.equal((await call('DELETE', '/v1/conversations/conv-alpha-1', { key: other.key })).status, 404);
    assert.deepEqual((await call('GET', '/v1/conversations', { key: other.key })).json.conversations, []);
    // The same id under another user is a separate conversation.
    await call('POST', '/v1/messages', { key: other.key, headers: { [CONV]: 'conv-alpha-1' }, body: msg({ messages: [user('mine')] }) });
    assert.equal((await conversation('conv-alpha-1', 2, other.key)).title, 'mine');
    assert.equal((await conversation('conv-alpha-1', 2)).title, 'Toll roads');
  });

  await check('deleting a conversation, or its user, removes the stored messages', async () => {
    assert.equal((await call('DELETE', '/v1/conversations/conv-stream-1', { key: wkey })).status, 200);
    assert.equal((await call('GET', '/v1/conversations/conv-stream-1', { key: wkey })).status, 404);
    assert.equal((await call('DELETE', `/admin/users/${writer.id}`, { admin: true })).status, 200);
    assert.equal((await call('GET', '/v1/conversations', { key: wkey })).status, 401);
    const left = execFileSync('npx', ['wrangler', 'd1', 'execute', 'tollgate', '--local', '--persist-to', STATE, '--json',
      '--command', `SELECT (SELECT COUNT(*) FROM messages WHERE user_id = '${writer.id}') + (SELECT COUNT(*) FROM conversations WHERE user_id = '${writer.id}') AS n`],
      { env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    assert.equal(JSON.parse(left)[0].results[0].n, 0);
  });

  // ---- files inside conversations ---------------------------------------------

  const IMAGE = randomBytes(6000);
  const imageId = createHash('sha256').update(IMAGE).digest('hex');
  const drawingId = createHash('sha256').update(DRAWING).digest('hex');
  const b64 = IMAGE.toString('base64');
  const imageMsg = { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } }, { type: 'text', text: 'What is this?' }] };
  const artist = await newUser('Artist');
  const akey = artist.key;
  const send = (id, messages, k = akey) => call('POST', '/v1/messages', { key: k, headers: { [CONV]: id }, body: msg({ messages }) });
  const stored = async (expected, k = akey) => {
    for (let i = 0; i < 50; i++) {
      if ((await call('GET', '/v1/me', { key: k })).json.storage_used_bytes === expected) return;
      await sleep(100);
    }
    assert.fail(`storage never reached ${expected}: ${(await call('GET', '/v1/me', { key: k })).text}`);
  };
  const file = async (id, k = akey) => {
    const res = await fetch(`${base}/v1/files/${id}`, { headers: { 'x-api-key': k } });
    return { status: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
  };

  await check('an image sent in a message is stored as a file, and the vendor still gets it whole', async () => {
    assert.equal((await send('conv-files-1', [imageMsg])).status, 200);
    assert.deepEqual(seen.at(-1).body.messages[0], imageMsg);
    const c = await conversation('conv-files-1', 2, akey);
    assert.deepEqual(c.messages[0].message.content[0].source, { type: 'tollgate_file', file_id: imageId, media_type: 'image/png', bytes: 6000 });
    assert.deepEqual(c.messages[0].files, [{ id: imageId, media_type: 'image/png', bytes: 6000 }]);
    assert.equal(c.messages[0].truncated, false);
    assert.equal(c.messages[1].files, undefined);
    assert.equal(c.title, 'What is this?');
    await stored(6000);
    const f = await file(imageId);
    assert.equal(f.status, 200);
    assert.equal(f.type, 'image/png');
    assert.ok(f.bytes.equals(IMAGE));
  });

  await check('reading with files=inline returns the message exactly as it was sent', async () => {
    const c = (await call('GET', '/v1/conversations/conv-files-1?files=inline', { key: akey })).json;
    assert.deepEqual(c.messages[0].message, imageMsg);
  });

  await check('the same file sent again, in any conversation, is stored once', async () => {
    await send('conv-files-1', [imageMsg, { role: 'assistant', content: 'hello' }, user('More?')]);
    await conversation('conv-files-1', 4, akey);
    await send('conv-files-2', [imageMsg]);
    await conversation('conv-files-2', 2, akey);
    await stored(6000);
  });

  await check('data-URL files and model-generated images are stored, streamed or not', async () => {
    const dataUrlMsg = { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } }] };
    const draw = (id, stream) => call('POST', '/v1/chat/completions', {
      key: akey, headers: { [CONV]: id }, body: { model: 'openai/gpt-test', stream, messages: [dataUrlMsg, user('draw')] },
    });
    assert.equal((await draw('conv-draw-plain', false)).status, 200);
    assert.equal((await draw('conv-draw-stream', true)).status, 200);
    for (const id of ['conv-draw-plain', 'conv-draw-stream']) {
      const c = await conversation(id, 3, akey);
      assert.equal(c.messages[0].message.content[0].image_url.url, `tollgate-file:${imageId}`);
      assert.deepEqual(c.messages[2].message.images, [{ type: 'image_url', image_url: { url: `tollgate-file:${drawingId}` } }]);
      assert.deepEqual(c.messages[2].files, [{ id: drawingId, media_type: 'image/png', bytes: 6000 }]);
      const whole = (await call('GET', `/v1/conversations/${id}?files=inline`, { key: akey })).json;
      assert.deepEqual(whole.messages[0].message, dataUrlMsg);
      assert.equal(whole.messages[2].message.images[0].image_url.url, `data:image/png;base64,${DRAWING.toString('base64')}`);
    }
    await stored(12000);
    assert.ok((await file(drawingId)).bytes.equals(DRAWING));
  });

  await check('a file belongs to its user: nobody else can fetch it', async () => {
    const other = await newUser('Snoop');
    assert.equal((await file(imageId, other.key)).status, 404);
    assert.equal((await file('not-a-file-id')).status, 404);
    assert.equal((await fetch(`${base}/v1/files/${imageId}`)).status, 401);
  });

  await check('a file is deleted once no message uses it, and not before', async () => {
    const del = (id) => call('DELETE', `/v1/conversations/${id}`, { key: akey });
    await del('conv-draw-plain');
    await stored(12000);
    await del('conv-draw-stream');
    await stored(6000);
    assert.equal((await file(drawingId)).status, 404);
    await del('conv-files-2');
    assert.equal((await file(imageId)).status, 200, 'still used by conv-files-1');
    // Editing the conversation so the image is gone removes the file too.
    await send('conv-files-1', [user('No image this time')]);
    await conversation('conv-files-1', 2, akey);
    await stored(0);
    assert.equal((await file(imageId)).status, 404);
  });

  await check('a file bigger than the whole storage limit is not kept; the request still works', async () => {
    const tight = await newUser('Tight');
    assert.equal((await call('PATCH', `/admin/users/${tight.id}`, { admin: true, body: { storage_limit_mb: 1 / 1024 } })).json.storage_limit_mb, 1 / 1024); // 1024 bytes
    assert.equal((await send('conv-tight-1', [imageMsg], tight.key)).status, 200);
    const c = await conversation('conv-tight-1', 2, tight.key);
    assert.equal(c.messages[0].truncated, true);
    assert.equal(c.messages[0].message.content[0].source.file_id, `unstored-${imageId}`);
    assert.equal(c.messages[0].files, undefined);
    assert.deepEqual(c.messages[0].message.content[1], { type: 'text', text: 'What is this?' });
    await stored(0, tight.key);
  });

  await check('when storage is full the oldest files are deleted to make room for new ones', async () => {
    // Room for two 6000-byte files, not three.
    const u = await newUser('Rolling');
    await call('PATCH', `/admin/users/${u.id}`, { admin: true, body: { storage_limit_mb: 13000 / 1048576 } });
    const picture = () => {
      const data = randomBytes(6000);
      return {
        id: createHash('sha256').update(data).digest('hex'),
        block: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: data.toString('base64') } },
      };
    };
    const [p1, p2, p3, p4, p5] = Array.from({ length: 5 }, picture);
    const post = async (conv, pictures, count = 2) => {
      assert.equal((await send(conv, [{ role: 'user', content: [...pictures.map((p) => p.block), { type: 'text', text: 'look' }] }], u.key)).status, 200);
      return conversation(conv, count, u.key);
    };
    const has = async (p) => (await file(p.id, u.key)).status === 200;

    await post('conv-roll-1', [p1]);
    await post('conv-roll-2', [p2]);
    await stored(12000, u.key);

    // A third file: the oldest (p1) goes, p2 stays.
    const third = await post('conv-roll-3', [p3]);
    assert.deepEqual(third.messages[0].files, [{ id: p3.id, media_type: 'image/png', bytes: 6000 }]);
    assert.equal(third.messages[0].truncated, false);
    await stored(12000, u.key);
    assert.deepEqual([await has(p1), await has(p2), await has(p3)], [false, true, true]);

    // The conversation that lost its file says so: flagged, and the file is no longer listed.
    const first = await conversation('conv-roll-1', 2, u.key);
    assert.equal(first.messages[0].truncated, true);
    assert.equal(first.messages[0].files, undefined);
    assert.equal(first.messages[0].message.content[0].source.file_id, p1.id);
    assert.equal((await conversation('conv-roll-2', 2, u.key)).messages[0].truncated, false);

    // Two new files in one message: both older files go, and neither new one pushes the other out.
    const both = await post('conv-roll-4', [p4, p5]);
    assert.deepEqual(both.messages[0].files.map((f) => f.id).sort(), [p4.id, p5.id].sort());
    assert.equal(both.messages[0].truncated, false);
    await stored(12000, u.key);
    assert.deepEqual([await has(p2), await has(p3), await has(p4), await has(p5)], [false, false, true, true]);

    // A file already stored is reused, never evicted to make room for its own turn's new file.
    const reuse = await post('conv-roll-5', [p5, p1]);
    assert.deepEqual(reuse.messages[0].files.map((f) => f.id).sort(), [p5.id, p1.id].sort());
    assert.deepEqual([await has(p4), await has(p5), await has(p1)], [false, true, true]);
    await stored(12000, u.key);
  });

  await check('deleting a user removes their files', async () => {
    await send('conv-files-3', [imageMsg]);
    await conversation('conv-files-3', 2, akey);
    await stored(6000);
    const detail = (await call('GET', `/admin/users/${artist.id}`, { admin: true })).json;
    assert.equal(detail.storage_used_bytes, 6000);
    assert.equal(detail.storage_limit_mb, 1024);
    assert.equal((await call('DELETE', `/admin/users/${artist.id}`, { admin: true })).status, 200);
    const left = execFileSync('npx', ['wrangler', 'd1', 'execute', 'tollgate', '--local', '--persist-to', STATE, '--json',
      '--command', `SELECT (SELECT COUNT(*) FROM files WHERE user_id = '${artist.id}') + (SELECT COUNT(*) FROM message_files WHERE user_id = '${artist.id}') AS n`],
      { env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    assert.equal(JSON.parse(left)[0].results[0].n, 0);
    // The bytes are gone from the bucket too: a new user sending the same image stores it afresh.
    const again = await newUser('Again');
    await send('conv-again-1', [imageMsg], again.key);
    await stored(6000, again.key);
    assert.equal((await file(imageId, again.key)).status, 200);
  });

  // ---- stopping a reply ---------------------------------------------------------

  await check('when the client stops, the vendor call is ended and the partial reply is charged and stored', async () => {
    const stopper = await newUser('Stopper');
    /** Starts a slow streamed reply, reads a little, then hangs up like an app's Stop button. */
    const startAndStop = async (path, body, conv) => {
      const abort = new AbortController();
      const res = await fetch(base + path, {
        method: 'POST', signal: abort.signal,
        headers: { 'x-api-key': stopper.key, 'content-type': 'application/json', [CONV]: conv },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      let got = '';
      while (!got.includes('piece-4')) {
      const { done, value } = await reader.read();
      assert.ok(!done, `the stream ended before the test could stop it: ${got.slice(0, 200)}`);
      got += new TextDecoder().decode(value);
    }
      abort.abort();
      return res.headers.get('x-tollgate-request-id');
    };
    const row = async (id) => {
      for (let i = 0; i < 60; i++) {
        const found = (await call('GET', `/admin/usage?user_id=${stopper.id}`, { admin: true })).json.usage.find((r) => r.id === id);
        if (found) return found;
        await sleep(100);
      }
      assert.fail(`no usage row for ${id}`);
    };

    const before = cutOff.length;
    const started = Date.now();
    const m = await row(await startAndStop('/v1/messages', msg({ stream: true, messages: [user('slow')] }), 'conv-stop-msg'));
    const c = await row(await startAndStop('/v1/chat/completions', { model: 'openai/gpt-test', stream: true, messages: [user('slow')] }, 'conv-stop-chat'));
    assert.ok(Date.now() - started < 3500, 'settled well before the 2 s streams would have ended on their own, twice');
    assert.deepEqual(cutOff.slice(before), ['/v1/messages', '/chat/completions'], 'the vendor saw both calls cut off');

    // Anthropic reports input up front, so only output is estimated; the chat API reports nothing until the end.
    assert.deepEqual([m.complete, m.input_tokens, m.status], [0, 100, 200]);
    assert.ok(m.output_tokens >= 10 && m.output_tokens < 50, `output estimated from the text received, got ${m.output_tokens}`);
    assert.equal(c.complete, 0);
    assert.ok(c.input_tokens > 0 && c.input_tokens < 100, `input estimated from the request, got ${c.input_tokens}`);
    assert.ok(c.output_tokens >= 10 && c.output_tokens < 50);
    assert.ok(m.cost_micro > 0 && c.cost_micro > 0);

    for (const conv of ['conv-stop-msg', 'conv-stop-chat']) {
      const stored = await conversation(conv, 2, stopper.key);
      const reply = stored.messages[1];
      assert.equal(reply.complete, false);
      assert.equal(reply.stop_reason, null);
      const text = typeof reply.message.content === 'string' ? reply.message.content : reply.message.content[0].text;
      assert.match(text, /^piece-0 piece-1 /);
      assert.doesNotMatch(text, /piece-39/, 'the rest was never generated');
    }
    const me = (await call('GET', '/v1/me', { key: stopper.key })).json;
    assert.ok(Math.abs(me.spent_usd - (m.cost_micro + c.cost_micro) / 1e6) < 1e-9, 'the budget holds exactly what was charged, nothing left reserved');
    assert.equal((await call('GET', `/admin/users/${stopper.id}`, { admin: true })).json.usage.reserved_usd, 0);
  });

  await check('a reply that is not stopped still streams to the end with exact usage', async () => {
    const patient = await newUser('Patient');
    const res = await call('POST', '/v1/chat/completions', { key: patient.key, body: { model: 'openai/gpt-test', stream: true, messages: [user('slow')] } });
    assert.match(res.text, /piece-39 /);
    assert.match(res.text, /\[DONE\]/);
    await spent(patient.key, 0.0002);
  });

  // ---- Claude on the chat endpoint ------------------------------------------------

  await check("Claude on the chat endpoint goes through Anthropic's own API and comes back in chat form", async () => {
    const u = await newUser('Translator');
    const chat = (body, headers) => call('POST', '/v1/chat/completions', { key: u.key, headers, body: { model: 'anthropic/claude-test', ...body } });
    const messages = [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: 'hi' }] }];

    const res = await chat({ messages, temperature: 1.5, stop: 'END' }, { [CONV]: 'conv-claude-chat' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.choices, [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }]);
    assert.deepEqual([res.json.object, res.json.id, res.json.model], ['chat.completion', 'msg_fake', 'claude-test-0001']);
    assert.deepEqual(res.json.usage, { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, prompt_tokens_details: { cached_tokens: 0 } });

    const sent = seen.at(-1);
    assert.equal(sent.path, '/v1/messages', "Anthropic's own endpoint, not its OpenAI-compatible one");
    assert.equal(sent.headers['x-api-key'], 'vendor-anthropic');
    assert.equal(sent.headers['anthropic-version'], '2023-06-01');
    assert.match(sent.body.metadata.user_id, /^[0-9a-f]{32}$/);
    const { metadata, ...rest } = sent.body;
    assert.deepEqual(rest, {
      model: 'claude-test', max_tokens: 4000, system: 'Be brief.', stop_sequences: ['END'],
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'hi' }] }],
    });
    await spent(u.key, 0.0002);

    // Stored as the chat conversation the caller had, with what Anthropic reported.
    const stored = await conversation('conv-claude-chat', 3, u.key);
    assert.equal(stored.api, 'chat');
    assert.deepEqual(stored.messages.map((m) => m.role), ['system', 'user', 'assistant']);
    assert.deepEqual(stored.messages[2].message, { role: 'assistant', content: 'hello' });
    assert.deepEqual([stored.messages[2].vendor_id, stored.messages[2].stop_reason, stored.messages[2].usage.input_tokens], ['msg_fake', 'stop', 100]);

    // Streamed: OpenAI chunks, ending with [DONE]; usage only when asked for.
    const lines = (text) => text.split('\n\n').filter(Boolean).map((l) => (l === 'data: [DONE]' ? '[DONE]' : JSON.parse(l.slice(6))));
    const plain = lines((await chat({ messages, stream: true })).text);
    assert.deepEqual(plain.map((c) => (c === '[DONE]' ? c : c.choices[0]?.delta?.content ?? c.choices[0]?.finish_reason)), ['', 'hel', 'lo', 'stop', '[DONE]']);
    assert.equal(seen.at(-1).body.stream, true);
    assert.equal(seen.at(-1).body.stream_options, undefined);
    const withUsage = lines((await chat({ messages, stream: true, stream_options: { include_usage: true } }, { [CONV]: 'conv-claude-stream' })).text);
    assert.deepEqual(withUsage.at(-2).usage, { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, prompt_tokens_details: { cached_tokens: 0 } });
    assert.deepEqual((await conversation('conv-claude-stream', 3, u.key)).messages[2].message, { role: 'assistant', content: 'hello' });
    await spent(u.key, 0.0006);

    // What cannot be translated is refused before the vendor is called; a vendor error comes back in chat shape.
    const before = seen.length;
    const tools = await chat({ messages, tools: [{ type: 'function', function: { name: 'x' } }] });
    assert.equal(tools.status, 400);
    assert.match(tools.json.error.message, /Use \/v1\/messages/);
    assert.equal(seen.length, before);
    const boom = await call('POST', '/v1/chat/completions', { key: u.key, body: { model: 'anthropic/boom', messages } });
    assert.equal(boom.status, 500);
    assert.deepEqual(boom.json, { error: { message: 'boom', type: 'api_error', param: null, code: 'api_error' } });
  });

  await check('stopping a Claude chat reply ends the vendor call too', async () => {
    const u = await newUser('ClaudeStopper');
    const before = cutOff.length;
    const abort = new AbortController();
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', signal: abort.signal, headers: { 'x-api-key': u.key, 'content-type': 'application/json', [CONV]: 'conv-claude-stop' },
      body: JSON.stringify({ model: 'anthropic/claude-test', stream: true, messages: [user('slow')] }),
    });
    const reader = res.body.getReader();
    let got = '';
    while (!got.includes('piece-4')) {
      const { done, value } = await reader.read();
      assert.ok(!done, `the stream ended before the test could stop it: ${got.slice(0, 200)}`);
      got += new TextDecoder().decode(value);
    }
    assert.match(got, /"object":"chat.completion.chunk"/);
    abort.abort();
    const stored = await conversation('conv-claude-stop', 2, u.key);
    assert.deepEqual(cutOff.slice(before), ['/v1/messages']);
    assert.equal(stored.messages[1].complete, false);
    assert.match(stored.messages[1].message.content, /^piece-0 piece-1 /);
    assert.doesNotMatch(stored.messages[1].message.content, /piece-39/);
  });

  await check('each vendor request carries an opaque id for the gateway user', async () => {
    const [a, b] = [await newUser('TagA'), await newUser('TagB')];
    const idOf = async (key, path, body) => { await call('POST', path, { key, body }); return seen.at(-1).body; };
    const a1 = (await idOf(a.key, '/v1/messages', msg())).metadata.user_id;
    const a2 = (await idOf(a.key, '/v1/chat/completions', { model: 'anthropic/claude-test', messages: [user('hi')] })).metadata.user_id;
    const b1 = (await idOf(b.key, '/v1/messages', msg())).metadata.user_id;
    assert.match(a1, /^[0-9a-f]{32}$/);
    assert.equal(a1, a2, 'the same user gets the same id on every route');
    assert.notEqual(a1, b1);
    assert.ok(!a1.includes(a.id.slice(4)), 'the id is a hash, not the gateway user id');
    assert.equal((await idOf(a.key, '/v1/chat/completions', { model: 'openai/gpt-test', messages: [user('hi')] })).safety_identifier, a1);
    // A caller that sets its own id (an app with its own users) keeps it.
    assert.equal((await idOf(a.key, '/v1/messages', msg({ metadata: { user_id: 'app-user-7' } }))).metadata.user_id, 'app-user-7');
  });

  // ---- admin page --------------------------------------------------------------

  // ---- file jobs: Claude works on real files with code ---------------------------------

  await check('a file job uploads the files, lets Claude run code on them, returns the result file, and leaves nothing at the vendor', async () => {
    const u = await newUser('Merger');
    const book = (n) => randomBytes(3000 + n);
    const [a, b] = [book(1), book(2)];
    const part = (name, bytes) => ({ type: 'file', file: { filename: name, file_data: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${bytes.toString('base64')}` } });
    const job = (text, parts, over = {}) => call('POST', '/v1/chat/completions', {
      key: u.key,
      body: { model: 'anthropic/claude-test', stream: true, tollgate_code_execution: true, temperature: 0.2, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: [...parts, { type: 'text', text }] }], ...over },
    });
    const lines = (text) => text.split('\n\n').filter(Boolean).map((l) => (l === 'data: [DONE]' ? '[DONE]' : JSON.parse(l.slice(6))));
    const live = () => [...vendorFiles.values()].filter((f) => !f.deleted).length;

    const before = seen.length;
    const res = await job('Merge these into one workbook', [part('jan.xlsx', a), part('feb "final".xlsx', b)]);
    assert.equal(res.status, 200);
    const out = lines(res.text);
    assert.equal(out.at(-1), '[DONE]');
    assert.equal(out.filter((c) => c.choices?.[0]?.delta?.content).map((c) => c.choices[0].delta.content).join(''), 'Merged 2 files.');
    assert.ok(out.some((c) => c.choices?.[0]?.delta?.tollgate_status === 'working'), 'the client is told work is under way');
    const made = out.find((c) => c.choices?.[0]?.delta?.files).choices[0].delta.files;
    assert.deepEqual(made.map((f) => f.name), ['merged.xlsx']);
    const expected = Buffer.concat([Buffer.from('MERGED jan.xlsx+feb _final_.xlsx:'), a, b]);
    assert.ok(Buffer.from(made[0].data, 'base64').equals(expected), 'the file Claude made arrives intact, built from both inputs');

    // What the vendor saw: two uploads that expire on their own, then one request with the tool and the files.
    const calls = seen.slice(before);
    const uploads = calls.filter((c) => c.path === '/v1/files' && c.method === 'POST');
    assert.equal(uploads.length, 2);
    assert.ok(uploads.every((c) => c.headers['anthropic-version'] === '2026-10-21' && c.headers['x-api-key'] === 'vendor-anthropic'));
    assert.deepEqual([...vendorFiles.values()].filter((f) => !f.generated).slice(-2).map((f) => [f.filename, f.expires, f.bytes.length]), [['jan.xlsx', 3600, 3001], ['feb _final_.xlsx', 3600, 3002]]);
    const request = calls.find((c) => c.path === '/v1/messages').body;
    assert.deepEqual(request.tools, [{ type: 'code_execution_20250825', name: 'code_execution' }]);
    assert.equal(request.temperature, undefined, 'no sampling setting is sent');
    assert.match(request.system, /^Be brief\.\n\n.*\$OUTPUT_DIR/s);
    assert.deepEqual(request.messages.at(-1).content.map((b) => b.type), ['text', 'container_upload', 'container_upload']);
    assert.match(request.metadata.user_id, /^[0-9a-f]{32}$/);

    // Nothing is left behind: every upload and the result were deleted.
    assert.equal(live(), 0, 'no file remains at the vendor');
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 3);
    await spent(u.key, 0.0002);

    // A turn the API pauses is continued in the same container, without the client noticing.
    const paused = await job('long job', [part('a.xlsx', a)]);
    const text = lines(paused.text).filter((c) => c.choices?.[0]?.delta?.content).map((c) => c.choices[0].delta.content).join('');
    assert.equal(text, 'Working. Merged 1 files.');
    const rounds = seen.filter((c) => c.path === '/v1/messages' && c.body.messages?.some((m) => m.role === 'user' && m.content?.some?.((p) => p.text === 'long job')));
    assert.equal(rounds.length, 2);
    assert.equal(rounds[1].body.container, 'container_1');
    assert.equal(rounds[1].body.messages.at(-1).role, 'assistant');
    // What was said before the code ran is kept apart from the answer when the turn is stored.
    const stepped = await call('POST', '/v1/chat/completions', { key: u.key, headers: { [CONV]: 'conv-job-steps' }, body: { model: 'anthropic/claude-test', stream: true, tollgate_code_execution: true, messages: [{ role: 'user', content: [part('a.xlsx', a), { type: 'text', text: 'long job' }] }] } });
    assert.equal(stepped.status, 200);
    let withSteps;
    for (let i = 0; i < 30 && !withSteps?.messages?.length; i++) { await sleep(100); withSteps = (await call('GET', '/v1/conversations/conv-job-steps', { key: u.key })).json; }
    assert.deepEqual(withSteps.messages[1].message.tollgate_steps, ['Working.']);
    assert.equal(withSteps.messages[1].message.content, 'Merged 1 files.');
    assert.ok(lines(paused.text).some((c) => c.choices?.[0]?.delta?.files));
    assert.equal(live(), 0);
    await spent(u.key, 0.001);

    // With a conversation id, the turn is stored: the request without its files, and the result file with the reply.
    const kept = await call('POST', '/v1/chat/completions', {
      key: u.key, headers: { [CONV]: 'conv-file-job' },
      body: { model: 'anthropic/claude-test', stream: true, tollgate_code_execution: true, messages: [{ role: 'user', content: [{ type: 'text', text: '<attached-file name="a.xlsx"/>' }, part('a.xlsx', a), { type: 'text', text: 'Tidy this' }] }] },
    });
    assert.equal(kept.status, 200);
    let saved;
    for (let i = 0; i < 30 && !saved?.messages?.length; i++) { await sleep(100); saved = (await call('GET', '/v1/conversations/conv-file-job?files=inline', { key: u.key })).json; }
    assert.deepEqual(saved.messages[0].message, { role: 'user', content: [{ type: 'text', text: '<attached-file name="a.xlsx"/>' }, { type: 'text', text: 'Tidy this' }] }, 'the uploaded file is not kept');
    const [listed] = saved.messages[1].message.tollgate_outputs;
    assert.deepEqual([listed.name, listed.bytes], ['merged.xlsx', 'MERGED a.xlsx:'.length + a.length]);
    assert.equal(saved.messages[1].message.content, 'Merged 1 files.');
    const fetched = await fetch(`${base}/v1/files/${listed.file_id}`, { headers: { 'x-api-key': u.key } });
    assert.ok(Buffer.from(await fetched.arrayBuffer()).equals(Buffer.concat([Buffer.from('MERGED a.xlsx:'), a])), 'the result file can be downloaded later');
    const other = await newUser('Stranger');
    assert.equal((await fetch(`${base}/v1/files/${listed.file_id}`, { headers: { 'x-api-key': other.key } })).status, 404, "another user cannot fetch it");
    // Continuing the chat keeps the stored turn (and its file) as it is.
    const next = await call('POST', '/v1/chat/completions', {
      key: u.key, headers: { [CONV]: 'conv-file-job' },
      body: { model: 'anthropic/claude-test', messages: [saved.messages[0].message, { role: 'assistant', content: 'Merged 1 files.' }, { role: 'user', content: 'Thanks' }] },
    });
    assert.equal(next.status, 200);
    await sleep(600);
    saved = (await call('GET', '/v1/conversations/conv-file-job', { key: u.key })).json;
    assert.equal(saved.messages.length, 4);
    assert.equal(saved.messages[1].message.tollgate_outputs[0].file_id, listed.file_id);
    assert.equal((await fetch(`${base}/v1/files/${listed.file_id}`, { headers: { 'x-api-key': u.key } })).status, 200);
    assert.equal(live(), 0);

    // Refused before anything is uploaded.
    const uploadsBefore = vendorFiles.size;
    assert.equal((await job('x', [], {})).status, 400);
    assert.equal((await job('x', [part('a.xlsx', a)], { stream: false })).status, 400);
    assert.equal((await job('x', [part('a.xlsx', a)], { model: 'openai/gpt-test' })).status, 400);
    assert.equal((await job('x', Array.from({ length: 11 }, (_, i) => part(`f${i}.xlsx`, Buffer.from('tiny'))))).status, 400, 'more than ten files');
    assert.equal(vendorFiles.size, uploadsBefore);
  });

  await check('a file job the client abandons is stopped at the vendor and its files are still deleted', async () => {
    const u = await newUser('Leaver');
    const before = cutOff.length;
    const abort = new AbortController();
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', signal: abort.signal, headers: { 'x-api-key': u.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'anthropic/claude-test', stream: true, tollgate_code_execution: true,
        messages: [{ role: 'user', content: [{ type: 'file', file: { filename: 'big.xlsx', file_data: `data:application/octet-stream;base64,${randomBytes(2000).toString('base64')}` } }, { type: 'text', text: 'slow job' }] }] }),
    });
    const reader = res.body.getReader();
    let got = '';
    while (!got.includes('tollgate_status')) {
      const { done, value } = await reader.read();
      assert.ok(!done, 'the stream ended before the test could leave');
      got += new TextDecoder().decode(value);
    }
    abort.abort();
    const left = Date.now();
    for (let i = 0; i < 55 && [...vendorFiles.values()].some((f) => !f.deleted); i++) await sleep(100);
    assert.ok(Date.now() - left < 5000, 'the job ended well before the 6 s the code run would have taken');
    assert.equal([...vendorFiles.values()].filter((f) => !f.deleted).length, 0, 'the upload was deleted even though nobody waited for the result');
    assert.deepEqual(cutOff.slice(before), ['job']);
    const row = (await call('GET', `/admin/usage?user_id=${u.id}`, { admin: true })).json.usage[0];
    assert.equal(row.complete, 0);
  });

  // ---- research and image creation --------------------------------------------------

  await check('research lets Claude search the web, returns the pages it cited, and charges for the searches', async () => {
    const u = await newUser('Researcher');
    const before = seen.length;
    const res = await call('POST', '/v1/chat/completions', { key: u.key, headers: { [CONV]: 'conv-research' }, body: { model: 'anthropic/claude-test', stream: true, tollgate_research: true, messages: [{ role: 'user', content: 'What is the figure?' }] } });
    assert.equal(res.status, 200);
    const out = res.text.split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
    const deltas = out.map((c) => c.choices?.[0]?.delta).filter(Boolean);
    assert.equal(deltas.filter((d) => d.tollgate_status === 'searching').length, 2);
    assert.deepEqual(deltas.find((d) => d.sources).sources, [{ url: 'https://example.org/report', title: 'Annual report' }, { url: 'https://example.com/news', title: 'News item' }], 'only the cited pages, in order');
    const request = seen.slice(before).find((c) => c.path === '/v1/messages').body;
    assert.deepEqual(request.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 15 }]);
    assert.match(request.system, /Search the web before answering/);
    assert.equal(seen.slice(before).filter((c) => c.path === '/v1/files').length, 0);
    // Tokens (0.0002) plus two searches at one cent each.
    await spent(u.key, 0.0202);
    let saved;
    for (let i = 0; i < 30 && !saved?.messages?.length; i++) { await sleep(100); saved = (await call('GET', '/v1/conversations/conv-research', { key: u.key })).json; }
    const reply = saved.messages[1].message;
    assert.equal(reply.content, 'The figure is 42, confirmed elsewhere.');
    assert.deepEqual(reply.tollgate_steps, ['Looking for the latest figures.', 'Checking a second source.']);
    assert.equal(reply.tollgate_sources.length, 2);
    assert.equal((await call('POST', '/v1/chat/completions', { key: u.key, body: { model: 'anthropic/claude-test', tollgate_research: true, messages: [{ role: 'user', content: 'x' }] } })).status, 400, 'research must be streamed');
  });

  await check('research with an OpenAI model goes through the Responses API and puts citations in the answer', async () => {
    const u = await newUser('Scholar');
    const before = seen.length;
    const res = await call('POST', '/v1/chat/completions', {
      key: u.key, headers: { [CONV]: 'conv-research-openai' },
      body: { model: 'openai/gpt-test', stream: true, stream_options: { include_usage: true }, tollgate_research: true, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: [{ type: 'text', text: 'What is the capital?' }] }] },
    });
    assert.equal(res.status, 200);
    assert.ok(res.text.trimEnd().endsWith('data: [DONE]'));
    const out = res.text.split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
    const deltas = out.map((c) => c.choices?.[0]?.delta).filter(Boolean);
    assert.equal(deltas.filter((d) => d.tollgate_status === 'searching').length, 1, 'one search, announced once');
    assert.equal(deltas.filter((d) => d.content).map((d) => d.content).join(''), 'Thủ đô là Hà Nội 🙂. It has 8 million people.');
    const cited = 'Thủ đô là Hà Nội 🙂. ([example.org](https://www.example.org/capital)) It has 8 million people. ([stats.example.com](https://stats.example.com/people%282026%29))';
    assert.equal(deltas.find((d) => d.tollgate_text).tollgate_text, cited, 'each citation is a link right after its passage');
    assert.deepEqual(deltas.find((d) => d.sources).sources, [{ url: 'https://www.example.org/capital', title: 'Capital facts' }, { url: 'https://stats.example.com/people(2026)', title: 'Population' }]);
    assert.deepEqual(out.at(-1).usage, { prompt_tokens: 150, completion_tokens: 20, total_tokens: 170 });

    const sent = seen.slice(before).find((c) => c.path.endsWith('/responses'));
    assert.equal(sent.headers.authorization, 'Bearer vendor-openai');
    assert.equal(sent.body.model, 'gpt-test');
    assert.deepEqual(sent.body.tools, [{ type: 'web_search' }]);
    assert.equal(sent.body.store, false);
    assert.match(sent.body.instructions, /^Be brief\.\n\n.*Search the web/s);
    assert.deepEqual(sent.body.input, [{ role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: [{ type: 'input_text', text: 'What is the capital?' }] }]);
    assert.match(sent.body.safety_identifier, /^[0-9a-f]{32}$/);

    let saved;
    for (let i = 0; i < 30 && !saved?.messages?.length; i++) { await sleep(100); saved = (await call('GET', '/v1/conversations/conv-research-openai', { key: u.key })).json; }
    assert.equal(saved.messages.at(-1).message.content, cited);
    assert.equal(saved.messages.at(-1).message.tollgate_sources.length, 2);
    const me = (await call('GET', '/v1/me', { key: u.key })).json;
    assert.ok(me.spent_usd >= 0.01, 'the search is charged');
  });

  await check('image creation calls the image endpoint with the last message as the prompt, and stores the picture', async () => {
    const u = await newUser('Painter');
    const before = seen.length;
    const messages = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi.' }, { role: 'user', content: [{ type: 'text', text: 'A red kite over a lake' }] }];
    const res = await call('POST', '/v1/chat/completions', { key: u.key, headers: { [CONV]: 'conv-image' }, body: { model: 'openai/gpt-test', stream: true, tollgate_image: true, messages } });
    assert.equal(res.status, 200);
    assert.ok(res.text.trimEnd().endsWith('data: [DONE]'));
    const deltas = res.text.split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta).filter(Boolean);
    assert.ok(deltas.some((d) => d.tollgate_status === 'drawing'), res.text.slice(0, 600));
    assert.ok(deltas.some((d) => d.images), res.text.slice(0, 600));
    const url = deltas.find((d) => d.images).images[0].image_url.url;
    assert.ok(url.startsWith('data:image/png;base64,'));
    assert.ok(Buffer.from(url.split(',')[1], 'base64').toString('latin1').startsWith('PNG:A red kite over a lake:'));
    const sent = seen.slice(before).find((c) => c.path.endsWith('/images/generations'));
    assert.equal(sent.body.model, 'gpt-test');
    assert.equal(sent.body.prompt, 'A red kite over a lake');
    assert.match(sent.body.safety_identifier, /^[0-9a-f]{32}$/);
    assert.equal(sent.headers.authorization, 'Bearer vendor-openai');
    let saved;
    for (let i = 0; i < 30 && !saved?.messages?.length; i++) { await sleep(100); saved = (await call('GET', '/v1/conversations/conv-image', { key: u.key })).json; }
    assert.equal(saved.messages.length, 4);
    assert.match(saved.messages[3].message.images[0].image_url.url, /^tollgate-file:[0-9a-f]{64}$/, 'the picture is stored as a file');
    const me = (await call('GET', '/v1/me', { key: u.key })).json;
    assert.ok(me.spent_usd > 0 && me.storage_used_bytes > 5000);

    // Not streamed: the same, as one JSON answer.
    const whole = await call('POST', '/v1/chat/completions', { key: u.key, body: { model: 'openai/gpt-test', tollgate_image: true, messages: [{ role: 'user', content: 'A blue door' }] } });
    assert.equal(whole.status, 200);
    assert.ok(whole.json.choices[0].message.images[0].image_url.url.startsWith('data:image/png;base64,'));
    assert.equal(whole.json.usage.completion_tokens, 2000);

    // A refusal by the vendor reaches the caller; other models and empty prompts are refused here.
    const refused = await call('POST', '/v1/chat/completions', { key: u.key, body: { model: 'openai/gpt-test', tollgate_image: true, messages: [{ role: 'user', content: 'forbidden thing' }] } });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error.message, /safety system/);
    assert.equal((await call('POST', '/v1/chat/completions', { key: u.key, body: { model: 'anthropic/claude-test', tollgate_image: true, messages: [{ role: 'user', content: 'x' }] } })).status, 400);
    assert.equal((await call('POST', '/v1/chat/completions', { key: u.key, body: { model: 'openai/gpt-test', tollgate_image: true, messages: [{ role: 'user', content: '  ' }] } })).status, 400);
  });

  await check('the admin page is served with a strict content security policy', async () => {
    const page = await fetch(`${base}/admin/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    const html = await page.text();
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/, 'no inline scripts');
    for (const asset of ['app.js', 'style.css']) assert.equal((await fetch(`${base}/admin/${asset}`)).status, 200);
    // The chat app is served at the root, with its own policy; the two do not mix.
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<title>parley<\/title>/);
    assert.match(home.headers.get('content-security-policy'), /worker-src 'self'/);
    assert.doesNotMatch(csp, /worker-src/);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    // The page being public does not open the API behind it.
    assert.equal((await fetch(`${base}/admin/users`)).status, 401);
  });

  await check('the user list carries spend, storage and key counts for the page', async () => {
    const fresh = await newUser('Listed');
    await call('POST', '/v1/messages', { key: fresh.key, body: msg() });
    await spent(fresh.key, 0.0002);
    const list = (await call('GET', '/admin/users', { admin: true })).json;
    assert.match(list.period, /^\d{4}-\d{2}$/);
    const row = list.users.find((u) => u.id === fresh.id);
    assert.equal(row.spent_usd, 0.0002);
    assert.equal(row.active_keys, 1);
    assert.equal(row.storage_used_bytes, 0);
    assert.equal(row.storage_limit_mb, 1024);
  });

  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e.message ?? e);
  console.error('\n--- wrangler output ---\n' + log.slice(-3000));
  process.exitCode = 1;
} finally {
  wrangler.kill('SIGTERM');
  upstream.close();
}

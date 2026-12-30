import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { admin } from './admin';
import { allowedModels, authenticate, extractKey } from './auth';
import { CONVERSATION_HEADER, conversations, files } from './conversations';
import { storageUsed } from './files';
import { apiOfPath, errorResponse } from './errors';
import { microToUsd } from './pricing';
import { countTokens, proxy } from './proxy';
import { quotaFor } from './quota';
import type { AppEnv, ModelRow } from './types';
import { vault } from './vault';

export { QuotaDO } from './quota';

const app = new Hono<AppEnv>();

// The chat app is served at /, so the health check has its own path.
app.get('/healthz', (c) => c.json({ name: 'tollgate', ok: true }));

// Callers authenticate with a key, never cookies, so any origin may call
// (a desktop app's web view sends requests from its own origin).
app.use('/v1/*', cors({ origin: '*', exposeHeaders: ['x-tollgate-request-id', CONVERSATION_HEADER, 'request-id', 'retry-after'] }));

app.use('/v1/*', async (c, next) => {
  const api = apiOfPath(c.req.path);
  const key = extractKey(c.req.raw.headers);
  if (!key) {
    return errorResponse(api, 401, 'authentication_error', 'Missing API key. Send it as "x-api-key" or "Authorization: Bearer".');
  }
  const auth = await authenticate(c.env.DB, key);
  if (!auth) return errorResponse(api, 401, 'authentication_error', 'Invalid, revoked or disabled API key.');
  c.set('auth', auth);
  await next();
});

// Anthropic-native: point an Anthropic SDK or agent at this gateway as its base URL.
app.post('/v1/messages', (c) => proxy(c, 'messages'));
app.post('/v1/messages/count_tokens', (c) => countTokens(c));

// OpenAI-compatible: any vendor, model written as "<provider>/<model>".
app.post('/v1/chat/completions', (c) => proxy(c, 'chat'));

/** The models this key may use, in OpenAI's list shape. */
app.get('/v1/models', async (c) => {
  const allowed = allowedModels(c.get('auth').user);
  const { results } = await c.env.DB.prepare('SELECT * FROM models WHERE enabled = 1 ORDER BY id').all<ModelRow>();
  const visible = allowed.includes('*') ? results : results.filter((m) => allowed.includes(m.id));
  return c.json({
    object: 'list',
    data: visible.map((m) => ({ id: m.id, object: 'model', owned_by: m.provider, max_output_tokens: m.max_output_tokens })),
  });
});

/** The caller's own limits and spend, for an app to show "budget left". */
app.get('/v1/me', async (c) => {
  const { user } = c.get('auth');
  const [quota, stored] = await Promise.all([quotaFor(c.env, user.id).status(), storageUsed(c.env.DB, user.id)]);
  return c.json({
    id: user.id,
    name: user.name,
    period: quota.period,
    budget_usd: microToUsd(user.monthly_budget_micro),
    spent_usd: microToUsd(quota.spent),
    remaining_usd: microToUsd(Math.max(0, user.monthly_budget_micro - quota.spent)),
    rpm: user.rpm,
    max_output_tokens: user.max_output_tokens,
    allowed_models: allowedModels(user),
    storage_used_bytes: stored,
    storage_limit_bytes: user.storage_limit_bytes,
  });
});

// Stored history, for requests sent with the x-tollgate-conversation-id header.
app.route('/v1/conversations', conversations);
app.route('/v1/files', files);

// Client-encrypted storage: the server holds only ciphertext.
app.route('/v1/vault', vault);

app.route('/admin', admin);

app.notFound((c) => {
  if (c.req.path.startsWith('/v1/')) {
    return errorResponse(apiOfPath(c.req.path), 404, 'not_found_error', `No route for ${c.req.method} ${c.req.path}.`);
  }
  return c.json({ error: 'not found' }, 404);
});

app.onError((err, c) => {
  console.error('unhandled', c.req.method, c.req.path, err);
  if (c.req.path.startsWith('/v1/')) {
    return errorResponse(apiOfPath(c.req.path), 500, 'api_error', 'Internal gateway error.');
  }
  return c.json({ error: 'internal error' }, 500);
});

export default app;

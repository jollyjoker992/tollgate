import { Hono } from 'hono';
import { allowedModels, newApiKey, newId, sha256Hex, tokenMatches } from './auth';
import { deleteObjects, storageUsed } from './files';
import { purgeVault } from './vault';
import { microToUsd, usdToMicro } from './pricing';
import { quotaFor } from './quota';
import { PROVIDERS, type AppEnv, type ModelRow, type Provider, type UserRow } from './types';

export const admin = new Hono<AppEnv>();

const bad = (message: string) => Response.json({ error: message }, { status: 400 });
const missing = (what: string) => Response.json({ error: `${what} not found` }, { status: 404 });

admin.use('*', async (c, next) => {
  const auth = c.req.header('authorization') ?? '';
  const token = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : null;
  if (!(await tokenMatches(token, c.env.ADMIN_TOKEN))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  await next();
});

async function json(req: Request): Promise<Record<string, any> | null> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, any>) : null;
  } catch {
    return null;
  }
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

// ---- models ----------------------------------------------------------------

admin.get('/models', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM models ORDER BY id').all<ModelRow>();
  return c.json({ models: results });
});

/** Creates or replaces a model. The id is "<provider>/<vendor model id>". */
admin.put('/models/:id{.+}', async (c) => {
  const id = c.req.param('id');
  const body = await json(c.req.raw);
  if (!body) return bad('body must be a JSON object');

  const slash = id.indexOf('/');
  const provider = (body.provider ?? id.slice(0, slash)) as Provider;
  if (slash < 1 || !PROVIDERS.includes(provider)) {
    return bad(`id must be "<provider>/<model>" with provider one of: ${PROVIDERS.join(', ')}`);
  }
  if (!isPrice(body.input_price) || !isPrice(body.output_price)) {
    return bad('input_price and output_price are required (USD per million tokens)');
  }
  for (const field of ['cache_read_price', 'cache_write_price', 'tier_multiplier']) {
    if (body[field] != null && !isPrice(body[field])) return bad(`${field} must be a number >= 0`);
  }
  for (const field of ['max_output_tokens', 'tier_threshold_tokens']) {
    if (body[field] != null && !isCount(body[field])) return bad(`${field} must be a whole number >= 0`);
  }

  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO models (id, provider, upstream_model, input_price, output_price, cache_read_price,
       cache_write_price, max_output_tokens, tier_threshold_tokens, tier_multiplier, enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id, provider, typeof body.upstream_model === 'string' ? body.upstream_model : id.slice(slash + 1),
      body.input_price, body.output_price, body.cache_read_price ?? null, body.cache_write_price ?? null,
      body.max_output_tokens ?? null, body.tier_threshold_tokens ?? null, body.tier_multiplier ?? null,
      body.enabled === false ? 0 : 1,
    )
    .run();
  return c.json(await c.env.DB.prepare('SELECT * FROM models WHERE id = ?').bind(id).first<ModelRow>());
});

admin.delete('/models/:id{.+}', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM models WHERE id = ?').bind(c.req.param('id')).run();
  return res.meta.changes ? c.json({ deleted: true }) : missing('model');
});

// ---- users -----------------------------------------------------------------

function presentUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    status: u.status,
    monthly_budget_usd: microToUsd(u.monthly_budget_micro),
    rpm: u.rpm,
    max_output_tokens: u.max_output_tokens,
    allowed_models: allowedModels(u),
    storage_limit_mb: u.storage_limit_bytes / 1_048_576,
    created_at: u.created_at,
  };
}

/** Validates the editable user fields present in `body` into column values. */
function userFields(body: Record<string, any>): Record<string, string | number | null> | string {
  const out: Record<string, string | number | null> = {};
  if ('name' in body) {
    if (typeof body.name !== 'string' || !body.name.trim()) return 'name must be a non-empty string';
    out.name = body.name.trim();
  }
  if ('email' in body) {
    if (body.email != null && typeof body.email !== 'string') return 'email must be a string';
    out.email = body.email ?? null;
  }
  if ('status' in body) {
    if (body.status !== 'active' && body.status !== 'disabled') return 'status must be "active" or "disabled"';
    out.status = body.status;
  }
  if ('monthly_budget_usd' in body) {
    if (!isPrice(body.monthly_budget_usd)) return 'monthly_budget_usd must be a number >= 0';
    out.monthly_budget_micro = usdToMicro(body.monthly_budget_usd);
  }
  if ('rpm' in body) {
    if (!isCount(body.rpm)) return 'rpm must be a whole number >= 0 (0 = unlimited)';
    out.rpm = body.rpm;
  }
  if ('max_output_tokens' in body) {
    if (body.max_output_tokens != null && !isCount(body.max_output_tokens)) return 'max_output_tokens must be a whole number or null';
    out.max_output_tokens = body.max_output_tokens ?? null;
  }
  if ('storage_limit_mb' in body) {
    if (!isPrice(body.storage_limit_mb)) return 'storage_limit_mb must be a number >= 0 (0 = store no files)';
    out.storage_limit_bytes = Math.round(body.storage_limit_mb * 1_048_576);
  }
  if ('allowed_models' in body) {
    const list = body.allowed_models;
    if (!Array.isArray(list) || list.some((m) => typeof m !== 'string')) return 'allowed_models must be an array of model ids (or ["*"])';
    out.allowed_models = JSON.stringify(list);
  }
  return out;
}

const getUser = (db: D1Database, id: string) => db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();

/** Above this many users the list reads spend from the usage log, not one counter per user. */
const LIVE_SPEND_USERS = 40;

/** Every user with this month's spend, storage used and number of active keys. */
admin.get('/users', async (c) => {
  const period = new Date().toISOString().slice(0, 7);
  const [year, month] = period.split('-').map(Number) as [number, number];
  const [users, storage, keys, logged] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM users ORDER BY created_at'),
    c.env.DB.prepare(
      `SELECT user_id, SUM(bytes) AS n FROM (SELECT user_id, bytes FROM files UNION ALL SELECT user_id, bytes FROM vault_files) GROUP BY user_id`,
    ),
    c.env.DB.prepare('SELECT user_id, COUNT(*) AS n FROM api_keys WHERE revoked_at IS NULL GROUP BY user_id'),
    c.env.DB.prepare('SELECT user_id, SUM(cost_micro) AS n FROM usage WHERE created_at >= ? AND created_at < ? GROUP BY user_id')
      .bind(Date.UTC(year, month - 1, 1), Date.UTC(year, month, 1)),
  ]);
  const rows = (users?.results ?? []) as UserRow[];
  const byUser = (result: D1Result | undefined) =>
    new Map(((result?.results ?? []) as { user_id: string; n: number }[]).map((r) => [r.user_id, r.n]));
  const stored = byUser(storage);
  const active = byUser(keys);
  const spent = byUser(logged);

  // The quota counter is the figure that is enforced (it reflects a usage
  // reset), so prefer it while the user count keeps that cheap.
  if (rows.length <= LIVE_SPEND_USERS) {
    await Promise.all(
      rows.map(async (u) => {
        const quota = await quotaFor(c.env, u.id).status();
        spent.set(u.id, quota.spent);
      }),
    );
  }

  return c.json({
    period,
    users: rows.map((u) => ({
      ...presentUser(u),
      spent_usd: microToUsd(spent.get(u.id) ?? 0),
      storage_used_bytes: stored.get(u.id) ?? 0,
      active_keys: active.get(u.id) ?? 0,
    })),
  });
});

admin.post('/users', async (c) => {
  const body = await json(c.req.raw);
  if (!body) return bad('body must be a JSON object');
  if (!('name' in body)) return bad('name is required');
  const fields = userFields(body);
  if (typeof fields === 'string') return bad(fields);

  const row = { id: newId('usr'), created_at: Date.now(), ...fields };
  const cols = Object.keys(row);
  await c.env.DB.prepare(`INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .bind(...Object.values(row))
    .run();
  return c.json(presentUser((await getUser(c.env.DB, row.id))!), 201);
});

admin.get('/users/:id', async (c) => {
  const user = await getUser(c.env.DB, c.req.param('id'));
  if (!user) return missing('user');
  const [quota, stored] = await Promise.all([quotaFor(c.env, user.id).status(), storageUsed(c.env.DB, user.id)]);
  return c.json({
    ...presentUser(user),
    storage_used_bytes: stored,
    usage: { period: quota.period, spent_usd: microToUsd(quota.spent), reserved_usd: microToUsd(quota.reserved) },
  });
});

admin.patch('/users/:id', async (c) => {
  const id = c.req.param('id');
  const body = await json(c.req.raw);
  if (!body) return bad('body must be a JSON object');
  const fields = userFields(body);
  if (typeof fields === 'string') return bad(fields);
  const cols = Object.keys(fields);
  if (!cols.length) return bad('no editable fields given');

  const res = await c.env.DB.prepare(`UPDATE users SET ${cols.map((col) => `${col} = ?`).join(', ')} WHERE id = ?`)
    .bind(...Object.values(fields), id)
    .run();
  if (!res.meta.changes) return missing('user');
  return c.json(presentUser((await getUser(c.env.DB, id))!));
});

admin.delete('/users/:id', async (c) => {
  const id = c.req.param('id');
  // Deleting a user removes their stored conversations and files too.
  const { results: owned } = await c.env.DB.prepare('SELECT hash FROM files WHERE user_id = ?').bind(id).all<{ hash: string }>();
  const res = (await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM message_files WHERE user_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM files WHERE user_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM messages WHERE user_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM conversations WHERE user_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM api_keys WHERE user_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
  ])).at(-1);
  await deleteObjects(c.env.FILES, id, owned.map((f) => f.hash));
  await purgeVault(c.env.DB, c.env.FILES, id);
  return res?.meta.changes ? c.json({ deleted: true }) : missing('user');
});

admin.post('/users/:id/reset-usage', async (c) => {
  const user = await getUser(c.env.DB, c.req.param('id'));
  if (!user) return missing('user');
  await quotaFor(c.env, user.id).reset();
  return c.json({ reset: true });
});

// ---- keys ------------------------------------------------------------------

admin.get('/users/:id/keys', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, name, key_prefix, created_at, revoked_at FROM api_keys WHERE user_id = ? ORDER BY created_at',
  )
    .bind(c.req.param('id'))
    .all();
  return c.json({ keys: results });
});

/** Issues a key. The key is returned once and cannot be read again. */
admin.post('/users/:id/keys', async (c) => {
  const user = await getUser(c.env.DB, c.req.param('id'));
  if (!user) return missing('user');
  const body = (await json(c.req.raw)) ?? {};
  const key = newApiKey();
  const id = newId('key');
  await c.env.DB.prepare(
    'INSERT INTO api_keys (id, user_id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(id, user.id, typeof body.name === 'string' ? body.name : null, await sha256Hex(key), key.slice(0, 10), Date.now())
    .run();
  return c.json({ id, user_id: user.id, key }, 201);
});

admin.delete('/keys/:id', async (c) => {
  const res = await c.env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(Date.now(), c.req.param('id'))
    .run();
  return res.meta.changes ? c.json({ revoked: true }) : missing('active key');
});

// ---- usage -----------------------------------------------------------------

admin.get('/usage', async (c) => {
  const userId = c.req.query('user_id');
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 100, 1), 1000);
  const stmt = userId
    ? c.env.DB.prepare('SELECT * FROM usage WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').bind(userId, limit)
    : c.env.DB.prepare('SELECT * FROM usage ORDER BY created_at DESC LIMIT ?').bind(limit);
  const { results } = await stmt.all();
  return c.json({ usage: results });
});

/** Spend per user and model for one calendar month (UTC), default the current one. */
admin.get('/usage/summary', async (c) => {
  const period = c.req.query('period') ?? new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(period)) return bad('period must be YYYY-MM');
  const [year, month] = period.split('-').map(Number) as [number, number];
  const from = Date.UTC(year, month - 1, 1);
  const to = Date.UTC(year, month, 1);
  const { results } = await c.env.DB.prepare(
    `SELECT user_id, model_id, COUNT(*) AS requests, SUM(input_tokens) AS input_tokens,
       SUM(output_tokens) AS output_tokens, SUM(cache_read_tokens) AS cache_read_tokens,
       SUM(cache_write_tokens) AS cache_write_tokens, SUM(cost_micro) AS cost_micro
     FROM usage WHERE created_at >= ? AND created_at < ?
     GROUP BY user_id, model_id ORDER BY cost_micro DESC`,
  )
    .bind(from, to)
    .all<Record<string, number | string>>();
  return c.json({
    period,
    rows: results.map(({ cost_micro, ...row }) => ({ ...row, cost_usd: microToUsd(Number(cost_micro)) })),
  });
});

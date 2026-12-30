// tollgate admin page. Plain modules, no build step.
// Everything shown comes from the /admin API, and is always put on the page
// as text (never as HTML), so a user-chosen name cannot inject markup.

const TOKEN_KEY = 'tollgate.admin-token';
let token = sessionStorage.getItem(TOKEN_KEY);

// ---- DOM helpers --------------------------------------------------------------

const $ = (selector, root = document) => root.querySelector(selector);

/** Builds an element. Children may be nodes, strings, numbers, arrays, or null. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'form' && key !== 'list') el[key] = value; // those two are read-only as properties
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function toast(message, bad = false) {
  const el = h('div', { class: `toast${bad ? ' bad' : ''}`, role: bad ? 'alert' : 'status' }, message);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}

// ---- formatting ---------------------------------------------------------------

const count = (n) => Number(n ?? 0).toLocaleString('en-US');
function usd(n) {
  const value = Number(n ?? 0);
  const digits = value !== 0 && Math.abs(value) < 0.01 ? 4 : 2;
  return value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function bytes(n) {
  const value = Number(n ?? 0);
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = value / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}
const when = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const currentPeriod = () => new Date().toISOString().slice(0, 7);
const modelPath = (id) => id.split('/').map(encodeURIComponent).join('/');

// ---- API ----------------------------------------------------------------------

class ApiError extends Error {}

async function api(method, path, body) {
  const res = await fetch(`/admin${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (res.status === 401) {
    signOut('That token was not accepted.');
    throw new ApiError('Signed out.');
  }
  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status}).`);
  return data;
}

/** Runs an action from a button: disables it meanwhile and reports a failure. */
async function run(button, action) {
  if (button) button.disabled = true;
  try {
    return await action();
  } catch (e) {
    toast(e.message || 'Something went wrong.', true);
    return undefined;
  } finally {
    if (button) button.disabled = false;
  }
}

// ---- shared parts -------------------------------------------------------------

function meter(value, max, left, right) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : value > 0 ? 100 : 0;
  const state = pct >= 100 ? ' bad' : pct >= 80 ? ' warn' : '';
  const fill = h('div', { class: 'fill' });
  fill.style.setProperty('--pct', `${pct}%`);
  return h('div', { class: `meter${state}` },
    h('div', { class: 'track', role: 'img', 'aria-label': `${Math.round(pct)}% used` }, fill),
    h('div', { class: 'text' }, h('span', {}, left), h('span', {}, right)),
  );
}

const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);
const statusBadge = (status) => badge(status === 'active' ? 'Active' : 'Disabled', status === 'active' ? 'ok' : 'bad');

/** columns: [{ label, num? }]; rows: arrays of cell content, or { cells, onclick }. */
function table(columns, rows, empty) {
  if (!rows.length) return h('div', { class: 'card empty' }, empty);
  return h('div', { class: 'card table-wrap' },
    h('table', {},
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'num' : '', scope: 'col' }, c.label)))),
      h('tbody', {}, rows.map((row) => {
        const cells = Array.isArray(row) ? row : row.cells;
        const tr = h('tr', { class: row.onclick ? 'clickable' : '' }, cells.map((cell, i) => h('td', { class: columns[i]?.num ? 'num' : '' }, cell)));
        if (row.onclick) tr.addEventListener('click', (e) => { if (!e.target.closest('button, a, input')) row.onclick(); });
        return tr;
      })),
    ),
  );
}

function modal(title, { narrow = false } = {}) {
  const body = h('div', { class: 'dialog-body' });
  const foot = h('div', { class: 'dialog-foot' });
  // Focus starts on the dialog itself, not its first button, so nothing is ringed or triggered by accident.
  const dialog = h('dialog', { class: narrow ? 'narrow' : '', tabIndex: -1 },
    h('div', { class: 'dialog-head' },
      h('h2', {}, title),
      h('button', { class: 'quiet', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕'),
    ),
    body, foot,
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  dialog.focus();
  return { dialog, body, foot, close: () => dialog.close() };
}

/** Asks before a destructive action. Resolves true only if confirmed. */
function confirmAction(title, message, label) {
  return new Promise((resolve) => {
    const m = modal(title, { narrow: true });
    let confirmed = false;
    m.body.append(h('p', {}, message));
    m.foot.append(
      h('button', { type: 'button', onclick: m.close }, 'Cancel'),
      h('button', { type: 'button', class: 'danger', onclick: () => { confirmed = true; m.close(); } }, label),
    );
    m.dialog.addEventListener('close', () => resolve(confirmed));
  });
}

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', {}, label), input, hint && h('small', {}, hint));
}
const numberInput = (value, props = {}) => h('input', { type: 'number', min: 0, step: 'any', value: value ?? '', ...props });
/** Empty input means "not set" (null). */
const numberOrNull = (input) => (input.value.trim() === '' ? null : Number(input.value));

// ---- views --------------------------------------------------------------------

async function overview() {
  const [{ users, period }, summary, { models }] = await Promise.all([
    api('GET', '/users'), api('GET', '/usage/summary'), api('GET', '/models'),
  ]);
  const spend = summary.rows.reduce((sum, r) => sum + r.cost_usd, 0);
  const requests = summary.rows.reduce((sum, r) => sum + r.requests, 0);
  const budget = users.filter((u) => u.status === 'active').reduce((sum, u) => sum + u.monthly_budget_usd, 0);
  const stored = users.reduce((sum, u) => sum + u.storage_used_bytes, 0);
  const monthName = new Date(`${period}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const tile = (label, value, sub) => h('div', { class: 'card tile' },
    h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'sub' }, sub));

  const byModel = new Map();
  for (const r of summary.rows) {
    const m = byModel.get(r.model_id) ?? { requests: 0, input: 0, output: 0, cost: 0 };
    m.requests += r.requests; m.input += r.input_tokens + r.cache_read_tokens + r.cache_write_tokens; m.output += r.output_tokens; m.cost += r.cost_usd;
    byModel.set(r.model_id, m);
  }
  const ranked = [...users].sort((a, b) => b.spent_usd - a.spent_usd);

  return [
    h('div', { class: 'head' }, h('h2', {}, 'Overview'), h('span', { class: 'muted' }, monthName)),
    h('div', { class: 'tiles' },
      tile('Spend this month', usd(spend), `of ${usd(budget)} in active budgets`),
      tile('Requests', count(requests), `${count(byModel.size)} of ${count(models.length)} models used`),
      tile('Users', count(users.length), `${count(users.filter((u) => u.status === 'active').length)} active`),
      tile('Files stored', bytes(stored), 'across all conversations'),
    ),
    h('section', { class: 'section' }, h('h3', {}, 'Spend by user'),
      table(
        [{ label: 'User' }, { label: 'Budget used' }, { label: 'Storage', num: true }],
        ranked.map((u) => ({
          cells: [
            [u.name, u.status !== 'active' && [' ', statusBadge(u.status)]],
            meter(u.spent_usd, u.monthly_budget_usd, usd(u.spent_usd), `of ${usd(u.monthly_budget_usd)}`),
            bytes(u.storage_used_bytes),
          ],
          onclick: () => userDialog(u.id),
        })),
        'No users yet. Create one under Users.',
      )),
    h('section', { class: 'section' }, h('h3', {}, 'Spend by model'),
      table(
        [{ label: 'Model' }, { label: 'Requests', num: true }, { label: 'Input tokens', num: true }, { label: 'Output tokens', num: true }, { label: 'Cost', num: true }],
        [...byModel].sort((a, b) => b[1].cost - a[1].cost).map(([id, m]) => [h('code', {}, id), count(m.requests), count(m.input), count(m.output), usd(m.cost)]),
        'No requests this month.',
      )),
  ];
}

async function usersView() {
  const { users } = await api('GET', '/users');
  return [
    h('div', { class: 'head' }, h('h2', {}, 'Users'), h('span', { class: 'spacer' }),
      h('button', { class: 'primary', type: 'button', onclick: () => userDialog(null) }, 'New user')),
    table(
      [{ label: 'User' }, { label: 'Status' }, { label: 'Budget this month' }, { label: 'Storage' }, { label: 'Limits' }, { label: 'Models' }, { label: 'Keys', num: true }],
      users.map((u) => ({
        cells: [
          [u.name, h('span', { class: 'sub' }, u.email || u.id)],
          statusBadge(u.status),
          meter(u.spent_usd, u.monthly_budget_usd, usd(u.spent_usd), `of ${usd(u.monthly_budget_usd)}`),
          meter(u.storage_used_bytes, u.storage_limit_mb * 1048576, bytes(u.storage_used_bytes), `of ${bytes(u.storage_limit_mb * 1048576)}`),
          [u.rpm ? `${count(u.rpm)} req/min` : 'No rate limit', h('span', { class: 'sub' }, u.max_output_tokens ? `${count(u.max_output_tokens)} max output` : 'Model output cap')],
          u.allowed_models.includes('*') ? 'All' : u.allowed_models.length ? count(u.allowed_models.length) : badge('None', 'warn'),
          u.active_keys ? count(u.active_keys) : badge('None', 'warn'),
        ],
        onclick: () => userDialog(u.id),
      })),
      'No users yet. Create one to issue a key.',
    ),
  ];
}

/** Create (id = null) or manage a user: details, keys, and destructive actions. */
async function userDialog(id) {
  const [detail, { models }] = await run(null, () => Promise.all([id ? api('GET', `/users/${id}`) : null, api('GET', '/models')])) ?? [];
  if (!models) return;
  const u = detail ?? { name: '', email: '', status: 'active', monthly_budget_usd: 5, rpm: 20, max_output_tokens: null, storage_limit_mb: 1024, allowed_models: [] };
  const m = modal(id ? u.name : 'New user');

  const name = h('input', { value: u.name, required: true, maxLength: 100 });
  const email = h('input', { type: 'email', value: u.email ?? '' });
  const status = h('select', {}, h('option', { value: 'active' }, 'Active'), h('option', { value: 'disabled' }, 'Disabled'));
  status.value = u.status;
  const budget = numberInput(u.monthly_budget_usd, { required: true });
  const rpm = numberInput(u.rpm, { step: 1, required: true });
  const maxOutput = numberInput(u.max_output_tokens, { step: 1, placeholder: 'Model cap' });
  const storage = numberInput(u.storage_limit_mb, { required: true });

  const all = h('input', { type: 'checkbox', checked: u.allowed_models.includes('*') });
  const ids = [...new Set([...models.map((x) => x.id), ...u.allowed_models.filter((x) => x !== '*')])];
  const boxes = ids.map((modelId) => h('input', { type: 'checkbox', value: modelId, checked: u.allowed_models.includes(modelId) }));
  const syncBoxes = () => boxes.forEach((b) => { b.disabled = all.checked; });
  all.addEventListener('change', syncBoxes);
  syncBoxes();

  const form = h('form', { class: 'block', id: 'user-form' },
    h('h3', {}, 'Details'),
    h('div', { class: 'grid' },
      field('Name', name), field('Email (optional)', email),
      field('Monthly budget (USD)', budget, id ? `${usd(detail.usage.spent_usd)} spent in ${detail.usage.period}. 0 blocks all requests.` : '0 blocks all requests.'),
      field('Status', status),
      field('Requests per minute', rpm, '0 means no rate limit.'),
      field('Max output tokens per request', maxOutput, 'Empty uses each model\'s own cap.'),
      field('File storage (MB)', storage, id ? `${bytes(detail.storage_used_bytes)} used. Oldest files are deleted when full.` : 'Oldest files are deleted when full.'),
    ),
    h('h3', {}, 'Allowed models'),
    h('label', { class: 'check' }, all, 'All models, including ones added later'),
    ids.length
      ? h('div', { class: 'checks' }, boxes.map((b) => h('label', { class: 'check' }, b, h('code', {}, b.value))))
      : h('p', { class: 'hint' }, 'No models are registered yet. Add them under Models.'),
  );
  m.body.append(form);

  const save = h('button', { class: 'primary', type: 'submit', form: 'user-form' }, id ? 'Save changes' : 'Create user');
  m.foot.append(h('button', { type: 'button', onclick: m.close }, id ? 'Close' : 'Cancel'), save);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    run(save, async () => {
      const body = {
        name: name.value, email: email.value.trim() || null, status: status.value,
        monthly_budget_usd: Number(budget.value), rpm: Number(rpm.value), max_output_tokens: numberOrNull(maxOutput),
        storage_limit_mb: Number(storage.value),
        allowed_models: all.checked ? ['*'] : boxes.filter((b) => b.checked).map((b) => b.value),
      };
      if (id) {
        await api('PATCH', `/users/${id}`, body);
        toast('Saved.');
        m.close();
        refresh();
      } else {
        const created = await api('POST', '/users', body);
        m.close();
        await refresh();
        userDialog(created.id); // straight on to issuing a key
      }
    });
  });
  if (!id) return;

  // ---- keys
  const keyList = h('div', {});
  const secret = h('div', {});
  const keyName = h('input', { placeholder: 'Label, e.g. laptop', maxLength: 100, 'aria-label': 'Key label' });
  const loadKeys = async () => {
    const { keys } = await api('GET', `/users/${id}/keys`);
    keyList.replaceChildren(keys.length
      ? h('div', { class: 'keys' }, keys.map((k) => h('div', { class: 'key' },
          h('div', { class: 'grow' }, h('code', {}, `${k.key_prefix}…`), ' ', k.name ?? '', h('span', { class: 'sub hint' }, `Created ${day(k.created_at)}`)),
          k.revoked_at
            ? badge(`Revoked ${day(k.revoked_at)}`, 'bad')
            : h('button', { class: 'small danger', type: 'button', onclick: async (e) => {
                if (!(await confirmAction('Revoke key', `Anything using ${k.key_prefix}… stops working immediately.`, 'Revoke key'))) return;
                await run(e.target, () => api('DELETE', `/keys/${k.id}`));
                await run(null, loadKeys);
                refresh();
              } }, 'Revoke'),
        )))
      : h('p', { class: 'hint' }, 'No keys yet. This user cannot make requests until one is issued.'));
  };
  const issue = h('button', { type: 'button', onclick: () => run(issue, async () => {
    const { key } = await api('POST', `/users/${id}/keys`, { name: keyName.value.trim() || undefined });
    keyName.value = '';
    secret.replaceChildren(
      h('div', { class: 'secret' }, h('code', {}, key),
        h('button', { class: 'small', type: 'button', onclick: async (e) => { await navigator.clipboard.writeText(key); e.target.textContent = 'Copied'; } }, 'Copy')),
      h('p', { class: 'hint' }, 'Copy this key now. It is not stored and cannot be shown again.'),
    );
    await loadKeys();
    refresh();
  }) }, 'Issue key');
  m.body.append(h('div', { class: 'block' }, h('h3', {}, 'API keys'), keyList, secret, h('div', { class: 'row' }, h('div', { class: 'grow' }, keyName), issue)));
  run(null, loadKeys);

  // ---- destructive
  m.body.append(h('div', { class: 'block' }, h('h3', {}, 'Danger zone'),
    h('div', { class: 'danger-zone' },
      h('div', { class: 'row' },
        h('div', {}, 'Reset this month\'s spend', h('div', { class: 'hint' }, 'Sets the spend counter back to zero. The usage log is kept.')),
        h('button', { class: 'danger', type: 'button', onclick: async (e) => {
          if (!(await confirmAction('Reset spend', `${u.name} gets their full monthly budget again.`, 'Reset spend'))) return;
          await run(e.target, () => api('POST', `/users/${id}/reset-usage`));
          toast('Spend reset.'); m.close(); refresh();
        } }, 'Reset spend')),
      h('div', { class: 'row' },
        h('div', {}, 'Delete user', h('div', { class: 'hint' }, 'Removes the user, their keys, conversations and files. This cannot be undone.')),
        h('button', { class: 'danger', type: 'button', onclick: async (e) => {
          if (!(await confirmAction('Delete user', `Delete ${u.name} and everything stored for them?`, 'Delete user'))) return;
          await run(e.target, () => api('DELETE', `/users/${id}`));
          toast('User deleted.'); m.close(); refresh();
        } }, 'Delete user')),
    )));
}

async function modelsView() {
  const { models } = await api('GET', '/models');
  const price = (v) => (v == null ? h('span', { class: 'muted' }, '—') : usd(v));
  return [
    h('div', { class: 'head' }, h('h2', {}, 'Models'), h('span', { class: 'muted' }, 'Prices in USD per million tokens'), h('span', { class: 'spacer' }),
      h('button', { class: 'primary', type: 'button', onclick: () => modelDialog(null) }, 'Add model')),
    table(
      [{ label: 'Model' }, { label: 'Status' }, { label: 'Input', num: true }, { label: 'Output', num: true }, { label: 'Cache read', num: true }, { label: 'Cache write', num: true }, { label: 'Max output', num: true }, { label: 'Long-prompt tier' }],
      models.map((x) => ({
        cells: [
          h('code', {}, x.id),
          x.enabled ? badge('Enabled', 'ok') : badge('Disabled'),
          price(x.input_price), price(x.output_price), price(x.cache_read_price), price(x.cache_write_price),
          x.max_output_tokens ? count(x.max_output_tokens) : h('span', { class: 'muted' }, '—'),
          x.tier_threshold_tokens ? `×${x.tier_multiplier} over ${count(x.tier_threshold_tokens)}` : h('span', { class: 'muted' }, '—'),
        ],
        onclick: () => modelDialog(x),
      })),
      'No models registered. Nobody can make requests until a model is added.',
    ),
  ];
}

function modelDialog(model) {
  const x = model ?? { provider: 'anthropic', upstream_model: '', enabled: 1 };
  const m = modal(model ? model.id : 'Add model');
  const provider = h('select', { disabled: Boolean(model) }, ['anthropic', 'openai', 'google'].map((p) => h('option', { value: p }, p)));
  provider.value = x.provider;
  const upstream = h('input', { value: x.upstream_model, required: true, disabled: Boolean(model), placeholder: 'the vendor\'s model id', spellcheck: false });
  const input = numberInput(x.input_price, { required: true });
  const output = numberInput(x.output_price, { required: true });
  const cacheRead = numberInput(x.cache_read_price, { placeholder: 'Same as input' });
  const cacheWrite = numberInput(x.cache_write_price, { placeholder: 'Same as input' });
  const maxOutput = numberInput(x.max_output_tokens, { step: 1, placeholder: 'No cap' });
  const threshold = numberInput(x.tier_threshold_tokens, { step: 1, placeholder: 'None' });
  const multiplier = numberInput(x.tier_multiplier, { placeholder: 'None' });
  const enabled = h('input', { type: 'checkbox', checked: Boolean(x.enabled) });

  const form = h('form', { class: 'block', id: 'model-form' },
    h('div', { class: 'grid' },
      field('Provider', provider), field('Model id', upstream, 'Users refer to it as provider/model id.'),
      field('Input price', input, 'USD per million tokens.'), field('Output price', output, 'USD per million tokens.'),
      field('Cache read price', cacheRead), field('Cache write price', cacheWrite),
      field('Max output tokens', maxOutput, 'Requests asking for more are lowered to this.'),
      h('label', { class: 'check' }, enabled, 'Enabled'),
      field('Long-prompt threshold (tokens)', threshold, 'For models that cost more on long prompts.'),
      field('Long-prompt multiplier', multiplier, 'Cost is multiplied when the prompt is over the threshold.'),
    ));
  m.body.append(form);

  const save = h('button', { class: 'primary', type: 'submit', form: 'model-form' }, model ? 'Save changes' : 'Add model');
  if (model) {
    m.foot.append(h('button', { class: 'danger', type: 'button', onclick: async (e) => {
      if (!(await confirmAction('Delete model', `Requests for ${model.id} will be refused. Past usage is kept.`, 'Delete model'))) return;
      await run(e.target, () => api('DELETE', `/models/${modelPath(model.id)}`));
      toast('Model deleted.'); m.close(); refresh();
    } }, 'Delete'), h('span', { class: 'spacer' }));
  }
  m.foot.append(h('button', { type: 'button', onclick: m.close }, 'Cancel'), save);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    run(save, async () => {
      const id = model ? model.id : `${provider.value}/${upstream.value.trim()}`;
      await api('PUT', `/models/${modelPath(id)}`, {
        upstream_model: model ? model.upstream_model : upstream.value.trim(),
        input_price: Number(input.value), output_price: Number(output.value),
        cache_read_price: numberOrNull(cacheRead), cache_write_price: numberOrNull(cacheWrite),
        max_output_tokens: numberOrNull(maxOutput), tier_threshold_tokens: numberOrNull(threshold), tier_multiplier: numberOrNull(multiplier),
        enabled: enabled.checked,
      });
      toast('Saved.'); m.close(); refresh();
    });
  });
}

const usageState = { period: currentPeriod(), user: '' };

async function usageView() {
  const [{ users }, summary, log] = await Promise.all([
    api('GET', '/users'),
    api('GET', `/usage/summary?period=${usageState.period}`),
    api('GET', `/usage?limit=200${usageState.user ? `&user_id=${encodeURIComponent(usageState.user)}` : ''}`),
  ]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  const who = (id) => names.get(id) ?? h('span', { class: 'muted' }, 'Deleted user');

  const period = h('input', { type: 'month', class: 'inline-select', value: usageState.period, max: currentPeriod(), 'aria-label': 'Month',
    onchange: (e) => { if (e.target.value) { usageState.period = e.target.value; refresh(); } } });
  const filter = h('select', { class: 'inline-select', 'aria-label': 'User', onchange: (e) => { usageState.user = e.target.value; refresh(); } },
    h('option', { value: '' }, 'All users'), users.map((u) => h('option', { value: u.id }, u.name)));
  filter.value = usageState.user;

  const statusCell = (r) => (r.status >= 200 && r.status < 300
    ? (r.complete ? badge(r.status, 'ok') : badge(`${r.status} · cut short`, 'warn'))
    : badge(r.status === 0 ? 'Unreachable' : r.status, 'bad'));

  return [
    h('div', { class: 'head' }, h('h2', {}, 'Usage')),
    h('section', {}, h('div', { class: 'head' }, h('h3', {}, 'By user and model'), h('span', { class: 'spacer' }), period),
      table(
        [{ label: 'User' }, { label: 'Model' }, { label: 'Requests', num: true }, { label: 'Input tokens', num: true }, { label: 'Output tokens', num: true }, { label: 'Cost', num: true }],
        summary.rows.map((r) => [who(r.user_id), h('code', {}, r.model_id), count(r.requests), count(r.input_tokens + r.cache_read_tokens + r.cache_write_tokens), count(r.output_tokens), usd(r.cost_usd)]),
        'No requests in this month.',
      )),
    h('section', { class: 'section' }, h('div', { class: 'head' }, h('h3', {}, 'Latest requests'), h('span', { class: 'spacer' }), filter),
      table(
        [{ label: 'Time' }, { label: 'User' }, { label: 'Model' }, { label: 'Status' }, { label: 'Input', num: true }, { label: 'Cached', num: true }, { label: 'Output', num: true }, { label: 'Cost', num: true }, { label: 'Took', num: true }],
        log.usage.map((r) => [
          h('span', { class: 'nowrap' }, when(r.created_at)), who(r.user_id),
          [h('code', {}, r.model_id), h('span', { class: 'sub' }, `${r.endpoint === 'messages' ? 'Messages' : 'Chat completions'}${r.stream ? ' · streamed' : ''}`)],
          statusCell(r), count(r.input_tokens), count(r.cache_read_tokens), count(r.output_tokens), usd(r.cost_micro / 1e6), `${(r.duration_ms / 1000).toFixed(1)} s`,
        ]),
        'No requests yet.',
      )),
  ];
}

// ---- shell --------------------------------------------------------------------

const VIEWS = { overview, users: usersView, models: modelsView, usage: usageView };
let renderId = 0;

async function refresh() {
  const name = location.hash.slice(1) in VIEWS ? location.hash.slice(1) : 'overview';
  for (const a of document.querySelectorAll('#nav a')) {
    if (a.getAttribute('href') === `#${name}`) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const mine = ++renderId;
  const view = $('#view');
  if (!view.hasChildNodes()) view.append(h('p', { class: 'muted' }, 'Loading…'));
  try {
    const content = await VIEWS[name]();
    if (mine === renderId) view.replaceChildren(...content);
  } catch (e) {
    if (mine === renderId && token) view.replaceChildren(h('div', { class: 'card empty error' }, e.message || 'Could not load this page.'));
  }
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#view').replaceChildren();
  refresh();
}

function signOut(message) {
  token = null;
  sessionStorage.removeItem(TOKEN_KEY);
  for (const dialog of document.querySelectorAll('dialog')) dialog.close();
  $('#app').hidden = true;
  $('#login').hidden = false;
  const error = $('#login-error');
  error.textContent = message ?? '';
  error.hidden = !message;
  $('#login-token').value = '';
  $('#login-token').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  token = $('#login-token').value.trim();
  try {
    await api('GET', '/models');
  } catch {
    return; // api() already showed why
  }
  sessionStorage.setItem(TOKEN_KEY, token);
  showApp();
});
$('#signout').addEventListener('click', () => signOut());
window.addEventListener('hashchange', () => { $('#view').replaceChildren(); refresh(); });

if (token) showApp();
else signOut();

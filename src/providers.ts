import type { Api, Env, Provider } from './types';

const DEFAULT_BASE: Record<Provider, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  // Gemini's OpenAI-compatible endpoint.
  google: 'https://generativelanguage.googleapis.com/v1beta/openai',
};

function base(env: Env, provider: Provider): string {
  const override = { anthropic: env.ANTHROPIC_BASE_URL, openai: env.OPENAI_BASE_URL, google: env.GOOGLE_BASE_URL }[provider];
  return (override || DEFAULT_BASE[provider]).replace(/\/+$/, '');
}

export type UpstreamPath = Api | 'count_tokens' | 'images' | 'responses';

export function upstreamUrl(env: Env, provider: Provider, path: UpstreamPath): string {
  const root = base(env, provider);
  if (provider === 'anthropic') {
    if (path === 'messages') return `${root}/v1/messages`;
    if (path === 'count_tokens') return `${root}/v1/messages/count_tokens`;
    return `${root}/v1/chat/completions`;
  }
  return path === 'images' ? `${root}/images/generations` : path === 'responses' ? `${root}/responses` : `${root}/chat/completions`;
}

/** Client headers that are safe and useful to pass on. Credentials never are. */
const FORWARDED = ['accept', 'anthropic-version', 'anthropic-beta'];

export function upstreamHeaders(env: Env, provider: Provider, incoming: Headers): Headers {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const name of FORWARDED) {
    const value = incoming.get(name);
    if (value) headers.set(name, value);
  }

  // A missing vendor key is left out on purpose: an AI Gateway with stored
  // keys (BYOK) fills it in only when the header is absent.
  if (provider === 'anthropic') {
    if (!headers.has('anthropic-version')) headers.set('anthropic-version', '2023-06-01');
    if (env.ANTHROPIC_API_KEY) headers.set('x-api-key', env.ANTHROPIC_API_KEY);
  } else {
    const key = provider === 'openai' ? env.OPENAI_API_KEY : env.GOOGLE_API_KEY;
    if (key) headers.set('authorization', `Bearer ${key}`);
  }
  if (env.CF_AIG_TOKEN) headers.set('cf-aig-authorization', `Bearer ${env.CF_AIG_TOKEN}`);
  return headers;
}

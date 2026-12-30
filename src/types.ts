import type { QuotaDO } from './quota';

export interface Env {
  DB: D1Database;
  /** Files taken out of stored conversation messages. */
  FILES: R2Bucket;
  QUOTA: DurableObjectNamespace<QuotaDO>;

  ADMIN_TOKEN: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  GOOGLE_API_KEY?: string;
  CF_AIG_TOKEN?: string;

  ANTHROPIC_BASE_URL?: string;
  OPENAI_BASE_URL?: string;
  GOOGLE_BASE_URL?: string;
  MAX_BODY_BYTES?: string;
}

export type Provider = 'anthropic' | 'openai' | 'google';
export const PROVIDERS: readonly Provider[] = ['anthropic', 'openai', 'google'];

/** Which wire format a request uses: Anthropic Messages or OpenAI Chat Completions. */
export type Api = 'messages' | 'chat';

export interface UserRow {
  id: string;
  name: string;
  email: string | null;
  status: string;
  monthly_budget_micro: number;
  rpm: number;
  max_output_tokens: number | null;
  allowed_models: string;
  storage_limit_bytes: number;
  created_at: number;
}

export interface ModelRow {
  id: string;
  provider: Provider;
  upstream_model: string;
  input_price: number;
  output_price: number;
  cache_read_price: number | null;
  cache_write_price: number | null;
  max_output_tokens: number | null;
  tier_threshold_tokens: number | null;
  tier_multiplier: number | null;
  enabled: number;
}

export interface AuthContext {
  user: UserRow;
  keyId: string;
}

export type AppEnv = { Bindings: Env; Variables: { auth: AuthContext } };

-- Prices are USD per million tokens. Money is stored as integer micro-USD
-- (1 USD = 1,000,000), so tokens * price = micro-USD with no scaling.

CREATE TABLE users (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  email                TEXT,
  status               TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'disabled'
  monthly_budget_micro INTEGER NOT NULL DEFAULT 0,       -- 0 = no access
  rpm                  INTEGER NOT NULL DEFAULT 20,      -- requests per minute; 0 = unlimited
  max_output_tokens    INTEGER,                          -- per-request cap; NULL = model's cap
  allowed_models       TEXT NOT NULL DEFAULT '[]',       -- JSON array of model ids, or ["*"]
  created_at           INTEGER NOT NULL
);

CREATE TABLE api_keys (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT,
  key_hash   TEXT NOT NULL UNIQUE,   -- SHA-256 of the key; the key itself is never stored
  key_prefix TEXT NOT NULL,          -- first characters, to recognise a key in listings
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX api_keys_user ON api_keys(user_id);

CREATE TABLE models (
  id                    TEXT PRIMARY KEY,   -- "<provider>/<upstream_model>"
  provider              TEXT NOT NULL,      -- 'anthropic' | 'openai' | 'google'
  upstream_model        TEXT NOT NULL,      -- the id sent to the vendor
  input_price           REAL NOT NULL,
  output_price          REAL NOT NULL,
  cache_read_price      REAL,               -- NULL = input_price
  cache_write_price     REAL,               -- NULL = input_price
  max_output_tokens     INTEGER,
  -- Optional long-prompt tier: when a request's prompt exceeds the threshold,
  -- its whole cost is multiplied (e.g. Claude Haiku 5.5: 100000, 5).
  tier_threshold_tokens INTEGER,
  tier_multiplier       REAL,
  enabled               INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX models_upstream ON models(upstream_model);

CREATE TABLE usage (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  key_id             TEXT NOT NULL,
  model_id           TEXT NOT NULL,
  endpoint           TEXT NOT NULL,     -- 'messages' | 'chat'
  status             INTEGER NOT NULL,  -- upstream HTTP status; 0 = upstream unreachable
  stream             INTEGER NOT NULL,
  complete           INTEGER NOT NULL,  -- 0 = vendor usage was missing, tokens are an estimate
  input_tokens       INTEGER NOT NULL,
  output_tokens      INTEGER NOT NULL,
  cache_read_tokens  INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_micro         INTEGER NOT NULL,
  duration_ms        INTEGER NOT NULL,
  created_at         INTEGER NOT NULL
);
CREATE INDEX usage_user_time ON usage(user_id, created_at);

-- Conversation history. Stored only for requests that carry the
-- `x-tollgate-conversation-id` header; a request without it leaves no content behind.

CREATE TABLE conversations (
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id            TEXT NOT NULL,          -- chosen by the client, unique per user
  title         TEXT,
  api           TEXT NOT NULL,          -- wire format of its messages: 'messages' | 'chat'
  model_id      TEXT,                   -- model of the latest turn
  system        TEXT,                   -- JSON: latest top-level system prompt (Anthropic format only)
  message_count INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,   -- totals over every turn, cached tokens included
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micro    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX conversations_recent ON conversations(user_id, updated_at DESC);

CREATE TABLE messages (
  user_id         TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,     -- position in the conversation, from 0
  role            TEXT NOT NULL,
  content         TEXT NOT NULL,        -- JSON: the message exactly as the vendor API takes or returns it
  hash            TEXT NOT NULL,        -- SHA-256 of the original message, to spot edits
  truncated       INTEGER NOT NULL DEFAULT 0,  -- 1 = too large to store; content is a placeholder
  -- What the vendor reported for this reply. NULL on messages the client sent.
  vendor_id          TEXT,              -- e.g. msg_… or chatcmpl-…
  model              TEXT,              -- model the vendor says answered
  stop_reason        TEXT,
  request_id         TEXT,              -- matches usage.id
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  cache_read_tokens  INTEGER,
  cache_write_tokens INTEGER,
  cost_micro         INTEGER,
  complete           INTEGER,           -- 0 = the stream was cut; content is partial
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id, seq),
  FOREIGN KEY (user_id, conversation_id) REFERENCES conversations(user_id, id) ON DELETE CASCADE
);

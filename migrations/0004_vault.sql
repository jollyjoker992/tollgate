-- The vault: storage for content the client encrypted before sending it. The
-- server holds ciphertext and the few plain facts it needs to list, page,
-- limit and clean up (ids, counts, sizes, times). It has no key to any of it.

-- One record per user: the user's content key, locked by their passphrase and
-- by their recovery code. Only the client can unlock it.
CREATE TABLE vault_keys (
  user_id    TEXT PRIMARY KEY,
  record     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE vault_conversations (
  user_id       TEXT NOT NULL,
  id            TEXT NOT NULL,       -- chosen by the client
  meta          TEXT NOT NULL,       -- encrypted: title, model, instructions
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX vault_conversations_recent ON vault_conversations(user_id, updated_at DESC);

CREATE TABLE vault_messages (
  user_id         TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  body            TEXT NOT NULL,     -- encrypted message
  PRIMARY KEY (user_id, conversation_id, seq)
);

-- Encrypted files; the bytes are in R2 under "vault/<user_id>/<id>".
CREATE TABLE vault_files (
  user_id    TEXT NOT NULL,
  id         TEXT NOT NULL,          -- chosen by the client; reveals nothing about the content
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);

-- Which messages use which file, as the client declares it, so files no
-- message uses any more can be deleted.
CREATE TABLE vault_message_files (
  user_id         TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  file_id         TEXT NOT NULL,
  PRIMARY KEY (user_id, conversation_id, seq, file_id)
);
CREATE INDEX vault_message_files_by_file ON vault_message_files(user_id, file_id);

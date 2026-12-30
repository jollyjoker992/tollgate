-- Files that travel inside conversation messages (images, PDFs, audio), in
-- either direction. The bytes live in R2 under "<user_id>/<hash>"; a stored
-- message holds a reference in place of the base64 data.

-- Per-user cap on stored file bytes. 0 = store no files. Default 1 GiB.
ALTER TABLE users ADD COLUMN storage_limit_bytes INTEGER NOT NULL DEFAULT 1073741824;

-- One row per distinct file per user. The same file sent again, in any
-- conversation of that user, is stored once.
CREATE TABLE files (
  user_id    TEXT NOT NULL,
  hash       TEXT NOT NULL,     -- SHA-256 of the bytes; also the file id
  media_type TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, hash)
);

-- Which messages use which file. A file no message uses any more is deleted.
CREATE TABLE message_files (
  user_id         TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  hash            TEXT NOT NULL,
  PRIMARY KEY (user_id, conversation_id, seq, hash)
);
CREATE INDEX message_files_by_file ON message_files(user_id, hash);

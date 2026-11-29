-- quant-archive (binding ARCHIVE): TradeHub's file archive, which replaced
-- Google Drive on 2026-11-29 (lib/files.js). Only ADDS, like every migration here.

-- One row per path. `sha` is the SHA-256 of the stored bytes (gzipped when enc = 'gzip').
CREATE TABLE IF NOT EXISTS files (
  id     TEXT PRIMARY KEY,
  path   TEXT NOT NULL UNIQUE,   -- ledger/2026-11.jsonl
  sha    TEXT NOT NULL,
  size   INTEGER NOT NULL,       -- stored bytes
  mime   TEXT,
  enc    TEXT,                   -- 'gzip' or NULL
  chunks INTEGER NOT NULL,
  at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_sha ON files (sha);

-- The bytes, by content: identical content under two paths is kept once.
CREATE TABLE IF NOT EXISTS chunks (
  sha  TEXT NOT NULL,
  n    INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (sha, n)
);

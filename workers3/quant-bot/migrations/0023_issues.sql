-- Batch 11 E3 (A1-Priv docs/TradeHub/cortex-evolve.md): Neo Cortex's issues history. One row per issue: a job (k) that
-- failed, opened when it first failed and resolved when the same job next ran fine. Only ONE open row per job (the
-- partial unique index), so a repeating failure counts hits on its row instead of adding rows; resolved rows stay as
-- history (pruned past 90 days, 500 kept). `sent`: 0 not alerted yet, 1 its opening alert went out, 2 its resolution
-- went out too, 3 resolved before it was ever confirmed (never alerted). lib/issues.js.
CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  k TEXT NOT NULL,
  agent TEXT,
  desk TEXT,
  severity TEXT NOT NULL DEFAULT 'warn',
  title TEXT NOT NULL,
  detail TEXT,
  opened INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  resolved INTEGER,
  resolution TEXT,
  sent INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS issues_open ON issues (k) WHERE resolved IS NULL;
CREATE INDEX IF NOT EXISTS issues_unsent ON issues (sent) WHERE sent < 2;
CREATE INDEX IF NOT EXISTS issues_opened ON issues (opened);

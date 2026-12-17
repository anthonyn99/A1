-- Batch 16 HR4 (A1-Priv docs/TradeHub/helios-refine-6.md): the one refresh broker. One row per refresh asked for and allowed
-- (lib/fresh.js); the day's rows are its caps. state: queued (waits for the PC's tick) | running | done | failed | void (the
-- copy turned out to be current: not counted).
CREATE TABLE IF NOT EXISTS refreshes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  who TEXT NOT NULL,
  why TEXT,
  state TEXT NOT NULL,
  asked INTEGER NOT NULL,
  started INTEGER,
  ended INTEGER,
  data_at INTEGER,
  note TEXT
);
CREATE INDEX IF NOT EXISTS refreshes_day ON refreshes (day, source);
CREATE INDEX IF NOT EXISTS refreshes_open ON refreshes (asked) WHERE state IN ('queued', 'running');

-- Batch 11 E7 (A1-Priv docs/TradeHub/cortex-evolve.md): the internet sources Neo Cortex reads for strategy ideas
-- (A1-Priv tools/strat/sources.mjs on the PC). One row per source, written by the PC only when its numbers change; the
-- Brain's Sources pill and Iris read it. The ideas themselves become lessons in bot_knowledge (tag web-<id>). Additive.
CREATE TABLE IF NOT EXISTS bot_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  terms TEXT,
  every_days INTEGER,
  last_fetch INTEGER,
  last_ok INTEGER,
  last_status INTEGER,
  last_new INTEGER NOT NULL DEFAULT 0,
  queued INTEGER NOT NULL DEFAULT 0,
  studied INTEGER NOT NULL DEFAULT 0,
  lessons INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  at INTEGER NOT NULL
);

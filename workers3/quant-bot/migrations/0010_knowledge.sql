-- Neo Cortex: what Tony's TradeHub Content taught (Tony 2026-12-03: "soon I will ask Claude to learn trading strategies
-- from my Content tab and apply them to Neo Cortex"). A lesson is words plus a testable hypothesis; the strategist reads
-- the active ones (context/knowledge.json) and names a lesson's id in a proposal's `sources`. content_studied records
-- which videos were already studied, so the same reel is never learned twice. Additive.
CREATE TABLE IF NOT EXISTS bot_knowledge (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  lesson TEXT NOT NULL,
  hypothesis TEXT,
  tags TEXT,
  source_url TEXT,
  source_title TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  author TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_content_studied (
  url TEXT PRIMARY KEY,
  title TEXT,
  studied INTEGER NOT NULL,
  lessons INTEGER NOT NULL DEFAULT 0,
  note TEXT
);

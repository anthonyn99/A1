-- Neo Cortex, 2026-12-05 evening (Tony): shadow is back for strategies the bot cannot or should not trade yet (the
-- overnight hold), the Scanner's GO and WATCH signals trade on paper as four lanes, and a stopped strategy can be
-- reactivated for a fresh trial (A1-Priv docs/TradeHub/quant-trading.md §0, 2026-12-05 evening).

-- One row per shadow strategy and New York day, written by Tony's PC (A1-Priv tools/strat/shadow.mjs): the trades the
-- backtest engine closed that day on the real bars, as if on the $5,000 book, and what it holds into the next session.
CREATE TABLE IF NOT EXISTS shadow_days (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  day TEXT NOT NULL,                -- New York date the trades closed
  at INTEGER NOT NULL,              -- when the PC wrote it
  trades INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  pnl REAL NOT NULL,                -- dollars, after costs
  equity REAL NOT NULL,             -- the shadow book after the day
  body TEXT NOT NULL,               -- JSON { trades: [{ symbol, entry, exit, pnl, ret }], holding: [symbol] }
  PRIMARY KEY (id, version, day)
);

-- When the current trial began (admitted to paper, or reactivated): the keep and stop rules read only trades since.
ALTER TABLE strategy_life ADD COLUMN trial_from INTEGER;

-- The Scanner lanes: GO and WATCH signals (day and swing) traded on paper from quant-api's signal ledger (lib/scanner.js).
-- Their spec is not a rule spec (source 'scanner'): the Scanner decides the entry, the stop and target 1.
INSERT OR IGNORE INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, run_id, created, updated) VALUES
 ('scanner-go-day', 1, 'scanner-go-day-1', 'Scanner GO, day trades', 'paper',
  '{"v":2,"id":"scanner-go-day","version":1,"name":"Scanner GO, day trades","source":"scanner","scanner":{"verdicts":["GO"],"horizon":"day"},"horizon":"day","timeframe":"5m","side":"long","universe":{"symbols":[]},"entry":{},"exit":{"any":[{"stop":"setup"},{"target":"r","value":1}]},"sizing":{"kind":"conviction","min":0.25,"max":0.75},"maxPositions":3,"thesis":"The Scanner''s GO day setups, entered at its entry price with its stop and target 1, flat by the close."}',
  '{"pass":true,"reasons":[],"scanner":true}', '[]', NULL, NULL, 1765000000000, 1765000000000),
 ('scanner-watch-day', 1, 'scanner-watch-day-1', 'Scanner WATCH, day trades', 'paper',
  '{"v":2,"id":"scanner-watch-day","version":1,"name":"Scanner WATCH, day trades","source":"scanner","scanner":{"verdicts":["WATCH"],"horizon":"day"},"horizon":"day","timeframe":"5m","side":"long","universe":{"symbols":[]},"entry":{},"exit":{"any":[{"stop":"setup"},{"target":"r","value":1}]},"sizing":{"kind":"conviction","min":0.25,"max":0.75},"maxPositions":3,"thesis":"The Scanner''s WATCH day setups, entered at its entry price with its stop and target 1, flat by the close."}',
  '{"pass":true,"reasons":[],"scanner":true}', '[]', NULL, NULL, 1765000000000, 1765000000000),
 ('scanner-go-swing', 1, 'scanner-go-swing-1', 'Scanner GO, swing trades', 'paper',
  '{"v":2,"id":"scanner-go-swing","version":1,"name":"Scanner GO, swing trades","source":"scanner","scanner":{"verdicts":["GO"],"horizon":"swing"},"horizon":"swing","timeframe":"1d","side":"long","universe":{"symbols":[]},"entry":{},"exit":{"any":[{"stop":"setup"},{"target":"r","value":1},{"bars":10}]},"sizing":{"kind":"conviction","min":0.25,"max":0.75},"maxPositions":3,"thesis":"The Scanner''s GO swing setups (longs), entered at its entry price with its stop and target 1, out by its expiry."}',
  '{"pass":true,"reasons":[],"scanner":true}', '[]', NULL, NULL, 1765000000000, 1765000000000),
 ('scanner-watch-swing', 1, 'scanner-watch-swing-1', 'Scanner WATCH, swing trades', 'paper',
  '{"v":2,"id":"scanner-watch-swing","version":1,"name":"Scanner WATCH, swing trades","source":"scanner","scanner":{"verdicts":["WATCH"],"horizon":"swing"},"horizon":"swing","timeframe":"1d","side":"long","universe":{"symbols":[]},"entry":{},"exit":{"any":[{"stop":"setup"},{"target":"r","value":1},{"bars":10}]},"sizing":{"kind":"conviction","min":0.25,"max":0.75},"maxPositions":3,"thesis":"The Scanner''s WATCH swing setups (longs), entered at its entry price with its stop and target 1, out by its expiry."}',
  '{"pass":true,"reasons":[],"scanner":true}', '[]', NULL, NULL, 1765000000000, 1765000000000);
INSERT OR IGNORE INTO strategy_life (id, version, stage, since, trial_from, updated)
 SELECT id, version, 'paper', 1765000000000, 1765000000000, 1765000000000 FROM strategies WHERE id LIKE 'scanner-%' AND version = 1;

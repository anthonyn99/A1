-- Neo Cortex, 2026-12-05 night (Tony: "have unlimited shadow entries open and being worked on ... as if real trades were
-- being done so i can see the process of everything"): each shadow record's open positions, marked to the latest
-- 5-minute close, rewritten by Tony's PC every 15 minutes in the session and after the close (A1-Priv
-- tools/strat/shadow.mjs). One row per strategy version; shadow_days keeps the closed trades. The same night every new
-- strategy starts in shadow and moves to paper on its shadow record (lib/lifecycle.js shadowVerdict).
CREATE TABLE IF NOT EXISTS shadow_open (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  at INTEGER NOT NULL,              -- the PC's "as of" time
  live INTEGER NOT NULL DEFAULT 0,  -- 1 = written during the session (today's row is not final)
  body TEXT NOT NULL,               -- JSON [{ symbol, side, shares, entry, entryT, mark, markT, pnl, ret, stop, target }]
  -- The closed record's totals (from shadow_days), so the lifecycle judges promotion to paper without reading every day:
  days INTEGER NOT NULL DEFAULT 0, trades INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
  gross_win REAL NOT NULL DEFAULT 0, gross_loss REAL NOT NULL DEFAULT 0, pnl REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (id, version)
);

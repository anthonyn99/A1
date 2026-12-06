-- Neo Cortex, 2026-12-05 night (Tony: "have unlimited shadow entries open and being worked on ... as if real trades were
-- being done so i can see the process of everything"): each shadow record's open positions, marked to the latest
-- 5-minute close, rewritten by Tony's PC every 15 minutes in the session and after the close (A1-Priv
-- tools/strat/shadow.mjs). One row per strategy version; shadow_days keeps the closed trades.
CREATE TABLE IF NOT EXISTS shadow_open (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  at INTEGER NOT NULL,              -- the PC's "as of" time
  live INTEGER NOT NULL DEFAULT 0,  -- 1 = written during the session (today's row is not final)
  body TEXT NOT NULL,               -- JSON [{ symbol, side, shares, entry, entryT, mark, markT, pnl, ret, stop, target }]
  PRIMARY KEY (id, version)
);

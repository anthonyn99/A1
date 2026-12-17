-- Batch 16 HR5 (A1-Priv docs/TradeHub/helios-refine-6.md): "Days like today" and Streaks as graded forecasts. One row per
-- forecast, written after the close and never rewritten: f = what it leaned to, b = the plain average move, a = what
-- happened (filled in when the days have passed), each for 1, 5 and 20 days. src: live, or replay (the seven-year test).
CREATE TABLE IF NOT EXISTS market_forecasts (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, sym TEXT NOT NULL, bucket TEXT NOT NULL,
  run INTEGER, past INTEGER, src TEXT NOT NULL DEFAULT 'live',
  f1 REAL, f5 REAL, f20 REAL, b1 REAL, b5 REAL, b20 REAL, a1 REAL, a5 REAL, a20 REAL, at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_forecasts_day ON market_forecasts (src, day);

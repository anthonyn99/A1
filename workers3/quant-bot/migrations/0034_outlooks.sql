-- Batch 16 HR6 (A1-Priv docs/TradeHub/helios-refine-6.md): Helios's daily outlook, three rows a trading day (before the
-- open, midday, after the close), written once. votes = { input: 1 up | 0 | -1 down }; move = what SPY did next, filled in
-- when it is known.
CREATE TABLE IF NOT EXISTS market_outlooks (
  day TEXT NOT NULL, slot TEXT NOT NULL, at INTEGER NOT NULL, price REAL, votes TEXT NOT NULL, body TEXT NOT NULL, move REAL,
  PRIMARY KEY (day, slot)
) WITHOUT ROWID;

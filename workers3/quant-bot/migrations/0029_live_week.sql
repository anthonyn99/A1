-- Batch 13 L2 (A1-Priv docs/TradeHub/helios-live.md): the Live (mock) book's weekly loss guard. Live D1 only.
-- One row a week (the Monday, New York): the equity the week started from, and when the weekly loss limit was hit.
CREATE TABLE IF NOT EXISTS live_week (
  week TEXT PRIMARY KEY,     -- YYYY-MM-DD, the week's Monday
  equity REAL NOT NULL,      -- the account's equity at the week's first check (the last close before it)
  at INTEGER NOT NULL,
  hit INTEGER                -- when the weekly loss demoted every Live (mock) strategy; null until then
);

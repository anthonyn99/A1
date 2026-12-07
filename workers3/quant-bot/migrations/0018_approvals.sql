-- Batch 5 D9 (A1-Priv docs/TradeHub/quant-desk.md): Tony's per-strategy "Allow extended hours" switch. The sessions
-- beyond regular hours he approved for a strategy id (every version), passed to checkStrategy as approvedSessions;
-- never read from the spec (a spec carrying `approved` is refused). No row = regular hours only.
CREATE TABLE IF NOT EXISTS strategy_approvals (
  id TEXT PRIMARY KEY,
  sessions TEXT NOT NULL,   -- JSON array of 'pre' | 'post' | 'overnight'
  author TEXT NOT NULL,
  why TEXT,
  at INTEGER NOT NULL
);

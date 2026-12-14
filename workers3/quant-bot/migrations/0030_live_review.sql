-- Batch 13 L4/L5 (A1-Priv docs/TradeHub/helios-live.md): Helios Live (mock)'s daily review after the close (lib/live-review.js).
-- Live D1 only. One row a session: what each Live (mock) strategy did against its paper twin, and what the review decided.
CREATE TABLE IF NOT EXISTS live_review (
  day TEXT PRIMARY KEY,   -- YYYY-MM-DD, New York
  at INTEGER NOT NULL,
  body TEXT NOT NULL      -- JSON { strategies: [{ strategy, version, step, paper, live, missed, pairs, drift, decision, why }] }
);

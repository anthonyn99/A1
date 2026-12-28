-- Batch 22 HE5: how alike the watchlist's stocks move (one row, replaced once a session by the PC; lib/overlap.js).
CREATE TABLE IF NOT EXISTS bot_overlap (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  day TEXT NOT NULL,
  body TEXT NOT NULL
);

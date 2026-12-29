-- The Scanner's Debrief (2026-12-29): one row a session for each horizon and verdict, written by the close job, and what the
-- Scanner noted that evening. About 10 rows a session; the page reads them instead of thousands of signals.
CREATE TABLE IF NOT EXISTS signal_days (
  day TEXT NOT NULL,
  horizon TEXT NOT NULL,
  verdict TEXT NOT NULL,
  n INTEGER NOT NULL,
  entered INTEGER NOT NULL,
  won INTEGER NOT NULL,
  net REAL NOT NULL,
  gross REAL NOT NULL,
  missed INTEGER NOT NULL,
  open INTEGER NOT NULL,
  bad INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (day, horizon, verdict)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS signal_day_notes (
  day TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
) WITHOUT ROWID;

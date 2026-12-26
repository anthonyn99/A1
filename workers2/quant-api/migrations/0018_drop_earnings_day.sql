-- No query reads `earnings` by day alone (reports are read by symbol, through the primary key), and the index was one
-- more row written for every report stored (2026-12-26, D1 at 81% of its 100,000 rows written a day).
DROP INDEX IF EXISTS earnings_day;

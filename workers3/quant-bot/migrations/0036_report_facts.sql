-- Batch 22 HE2 (A1-Priv docs/TradeHub/helios-evidence.md): Orca's catalyst debriefs, one short row each. Orca keeps a debrief
-- 7 days; Helios keeps these two years, so whether they help can be tested. Written by the PC's tick, once per finished
-- debrief (a debrief run again replaces its row). `kind`: earnings | macro. `tickers`: JSON list (empty for a macro one).
CREATE TABLE IF NOT EXISTS report_facts (
  tag TEXT PRIMARY KEY, day TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  tickers TEXT NOT NULL, units INTEGER, verdict TEXT NOT NULL
) WITHOUT ROWID;

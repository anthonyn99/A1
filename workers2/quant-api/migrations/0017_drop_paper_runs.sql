-- The paper runs are retired (2026-12-11): Neo Cortex (A1 workers3/quant-bot) runs every strategy on paper, and the
-- evening paper runner (A1-Priv tools/quant-paper.mjs) is gone. The table held no row when it went. paper_orders,
-- paper_fills and paper_equity stay: Tony's orders and the account's daily record (lib/paper.js dailyRecord).
DROP TABLE IF EXISTS paper_runs;

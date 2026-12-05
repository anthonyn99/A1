-- Neo Cortex trades Tony's CURRENT TradeHub watchlist (Tony 2026-12-05: "all strats should be applicable to ANY of my
-- tickers, and the tickers should always update when I add or remove one"). lib/watchlist.js copies quant-api's
-- watchlist here every 30 minutes of a session (k = 'watchlist', v = JSON list, at = when it was last read). Additive.
CREATE TABLE IF NOT EXISTS bot_meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  at INTEGER NOT NULL
);

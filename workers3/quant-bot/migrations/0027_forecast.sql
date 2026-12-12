-- Batch 12 AQ4 (A1-Priv docs/TradeHub/helios-alle-quant.md): what Helios expected from each entry, written before the
-- order goes (core/forecast.js expectAt: pWin, expR, holdBars, the invalidation, the target). Additive; old rows stay NULL.
ALTER TABLE bot_order_intents ADD COLUMN expect TEXT;

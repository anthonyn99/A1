-- Batch 5 D5 (A1-Priv docs/TradeHub/quant-desk.md): trailing stops. stop0 = the stop an order opened with (its R);
-- `stop` keeps the current one, moved by the trail. Rows from before this read stop0 as their stop.
ALTER TABLE bot_order_intents ADD COLUMN stop0 REAL;

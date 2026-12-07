-- Batch 5 D8b (A1-Priv docs/TradeHub/quant-desk.md): position size learns from a losing streak (core/size-learn.js).
-- size_x = the factor the review worked out after the close (1, or down to 0.5 after losses); null reads as 1.
ALTER TABLE strategy_life ADD COLUMN size_x REAL;

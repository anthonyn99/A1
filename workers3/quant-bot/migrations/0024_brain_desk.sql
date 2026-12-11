-- Batch 11 E6 (A1-Priv docs/TradeHub/cortex-evolve.md): which desk a brain entry belongs to (day | swing | invest |
-- scalp), so a Scout reads its own desk's lessons and deaths first and the Brain shows the desk on each card. Null for an
-- entry that serves every desk (market readings, facts). Additive.
ALTER TABLE brain ADD COLUMN desk TEXT;

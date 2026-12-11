-- Self-healing (2026-12-11, A1-Priv docs/TradeHub/self-heal.md): Orca's healer on Tony's PC hands each confirmed issue
-- to Claude Code, one at a time, and reports where it stands here so the Issues popup can say it: queued (with its place
-- in line), waiting for Claude's usage, being fixed now, fix shipped, or could not fix. Additive.
ALTER TABLE issues ADD COLUMN heal TEXT;
ALTER TABLE issues ADD COLUMN heal_at INTEGER;
ALTER TABLE issues ADD COLUMN heal_note TEXT;
ALTER TABLE issues ADD COLUMN heal_until INTEGER;
ALTER TABLE issues ADD COLUMN heal_ref TEXT;

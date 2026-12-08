-- Batch 7 F3 (A1-Priv docs/TradeHub/quant-roles.md): each lab run names the desk whose Scout ran it (day, swing, invest,
-- scalp; null for a sweep, a study or a run before the desks), so the Lab can say "Day Scout, before the open".
ALTER TABLE lab_runs ADD COLUMN role TEXT;

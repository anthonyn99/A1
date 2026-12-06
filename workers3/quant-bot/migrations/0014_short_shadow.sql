-- Older short records predate the intraday cutoff in the simulator.
ALTER TABLE shadow_open ADD COLUMN intraday_verified INTEGER NOT NULL DEFAULT 0;

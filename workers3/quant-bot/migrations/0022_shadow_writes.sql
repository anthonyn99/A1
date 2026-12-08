-- Neo Cortex shadow writes (2026-12-08, Tony: "do fixes 1-3 together, and have a healthy cap"). The PC sends only the
-- days that changed, so the record's summary (drawdown, up days, first and last day) is kept here beside the totals,
-- and the Shadow sub-tab reads only its last 90 sessions of days through the day index.
ALTER TABLE shadow_open ADD COLUMN summary TEXT;
CREATE INDEX IF NOT EXISTS shadow_days_day ON shadow_days (day);

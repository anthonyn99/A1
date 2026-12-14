-- Batch 13 (A1-Priv docs/TradeHub/helios-live.md): Helios Live (mock). Applied to the live book's own D1,
-- quantbot_live (binding LIVE_DB), together with every earlier migration; quantbot (DB) does not need it.
-- One row a strategy version Tony sent to Live (mock). Only his Go live (mock) writes 'live'; Helios demotes by itself.
CREATE TABLE IF NOT EXISTS live_enroll (
  strategy TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,        -- live | demoted
  step REAL NOT NULL,          -- the ramp: 0.25, 0.5 or 1 of the size the live book's limits allow
  enrolled INTEGER NOT NULL,   -- when Tony pressed Go live (mock)
  author TEXT NOT NULL,        -- always 'tony'
  stepped INTEGER,             -- when the step last changed
  why TEXT,                    -- the last step change or demotion, in words
  updated INTEGER NOT NULL,
  PRIMARY KEY (strategy, version)
);

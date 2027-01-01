-- 2027-01-01: the signals still open (a few dozen) and the invest ones (a handful) were found by reading every signal in their
-- range (65 and 200 days of them) at each close, night and Invest visit (lib/signals.js).
CREATE INDEX IF NOT EXISTS signals_open ON signals (at) WHERE done = 0;
CREATE INDEX IF NOT EXISTS signals_invest ON signals (at) WHERE horizon = 'invest';

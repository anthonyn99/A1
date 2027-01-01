-- 2027-01-01: the every-minute outbox check read all of lab_runs and desk_tasks each time (lib/outbox.js), and the runs list sorted the whole table.
CREATE INDEX IF NOT EXISTS lab_runs_ended ON lab_runs (ended);
CREATE INDEX IF NOT EXISTS lab_runs_started ON lab_runs (started);
CREATE INDEX IF NOT EXISTS desk_tasks_tony ON desk_tasks (finished) WHERE kind = 'idea' AND source = 'tony';

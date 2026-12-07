-- Batch 5 D3 "The Desk" (A1-Priv docs/TradeHub/quant-desk.md): Neo Cortex as a team of agents. Each agent's status, one
-- board of tasks every agent reports to, and the brain (lessons, the graveyard of dead ideas, regime reads). Written by
-- one POST /desk/batch per job run (lib/desk.js); read by GET /desk while a Desk sub-tab is open. Additive.
CREATE TABLE IF NOT EXISTS desk_agents (
  id TEXT PRIMARY KEY,              -- scout | researcher | quant | critic | regime | shadow | guardian | trader | librarian | reporter
  status TEXT NOT NULL,             -- idle | running | ok | waiting | failed | off
  last_run INTEGER,
  last_msg TEXT,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS desk_tasks (
  id TEXT PRIMARY KEY,              -- the job's own id (e.g. the lab run id + ':' + proposal), so running → done updates one row
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,               -- idea | backtest | critic | shadow | order | sweep | question | brief | study | retest | scan | review | regime
  subject TEXT NOT NULL,
  source TEXT,                      -- self | tony | content | library | web | worker
  status TEXT NOT NULL,             -- queued | running | done | failed | blocked
  created INTEGER NOT NULL,
  finished INTEGER,
  result TEXT,
  link TEXT
);
CREATE INDEX IF NOT EXISTS desk_tasks_created ON desk_tasks (created);
CREATE INDEX IF NOT EXISTS desk_tasks_agent ON desk_tasks (agent, status);
CREATE TABLE IF NOT EXISTS brain (
  id TEXT PRIMARY KEY,              -- kind + ':' + hash: the same lesson or the same death updates one row
  kind TEXT NOT NULL,               -- lesson | graveyard | regime | fact
  family TEXT,                      -- trend | mean-revert | breakout | scalp | leader | multi-tf | event | short | ...
  hash TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  metrics TEXT,                     -- JSON (the numbers it died or learned on)
  source TEXT,                      -- who wrote it (gate | critic | shadow | paper | scout | researcher | regime | tony)
  count INTEGER NOT NULL DEFAULT 1, -- how many times it happened (a repeat death bumps it)
  first_at INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS brain_kind ON brain (kind, at);
-- Tony's ideas queue beside the "Research now" trigger: a request row of kind 'idea' is one idea each (lib/desk.js).
ALTER TABLE research_requests ADD COLUMN kind TEXT NOT NULL DEFAULT 'run';

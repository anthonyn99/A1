-- Batch 7 F2 (A1-Priv docs/TradeHub/quant-roles.md): four desks (Day, Swing, Invest, Scalp), each with its own Scout and
-- Trader. Every board task and every research request carries its desk; the single Scout and Trader of Batch 5 retire,
-- and their tasks move to the desk they belong to.
ALTER TABLE desk_tasks ADD COLUMN role TEXT;
ALTER TABLE research_requests ADD COLUMN role TEXT;

-- Scout's runs: the session decides the desk (pre-market Day, midday Scalp, post-close Swing); Tony's ideas and the rest
-- go to the Day Scout.
UPDATE desk_tasks SET role = CASE WHEN subject LIKE 'Midday run%' THEN 'scalp' WHEN subject LIKE 'Post-close run%' THEN 'swing' ELSE 'day' END
  WHERE agent = 'scout';
UPDATE desk_tasks SET agent = 'scout-' || role WHERE agent = 'scout';
UPDATE research_requests SET role = 'day' WHERE kind = 'idea' AND role IS NULL;

-- Trader's orders: the desk of the strategy behind the event (a scalp is the scalp desk, else its horizon).
UPDATE desk_tasks SET role = (
  SELECT CASE WHEN json_extract(s.spec, '$.style') = 'scalp' THEN 'scalp' ELSE json_extract(s.spec, '$.horizon') END
  FROM bot_events e JOIN strategies s ON s.id = e.strategy AND s.version = e.version
  WHERE 'ev:' || e.id = desk_tasks.id
) WHERE agent = 'trader' AND id LIKE 'ev:%';
UPDATE desk_tasks SET role = 'day' WHERE agent = 'trader' AND (role IS NULL OR role NOT IN ('day', 'swing', 'invest', 'scalp'));
UPDATE desk_tasks SET agent = 'trader-' || role WHERE agent = 'trader';

-- Quant's backtests and Critic's verdicts: the desk of the strategy they tested, where it is stored.
UPDATE desk_tasks SET role = (
  SELECT CASE WHEN json_extract(s.spec, '$.style') = 'scalp' THEN 'scalp' ELSE json_extract(s.spec, '$.horizon') END
  FROM strategies s WHERE s.id = desk_tasks.link ORDER BY s.version DESC LIMIT 1
) WHERE agent IN ('quant', 'critic') AND role IS NULL AND link IS NOT NULL;

DELETE FROM desk_agents WHERE id IN ('scout', 'trader');

// The Desk (Batch 5 D3; A1-Priv docs/TradeHub/quant-desk.md): quant-bot's agents, board, funnel, brain and Tony's ideas
// (workers3/quant-bot/lib/desk.js, migration 0015), on a REAL SQLite D1 with every migration. Batch 7 F2
// (quant-roles.md, migration 0019): four desks, each with its own Scout and Trader, every task tagged with its desk.
//
// Run: node tests/quant-bot-desk.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('crypto');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  let writes = 0;
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); writes += Number(r.changes); return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { sql.exec('BEGIN'); try { const out = []; for (const s of list) out.push(await s.run()); sql.exec('COMMIT'); return out; } catch (e) { sql.exec('ROLLBACK'); throw e; } }, writes: () => writes };
}
const KEY = 'orca_sk_test_tony_key_desk_1';
const env = () => ({ DB: realD1(), ALLOWED_KEYS: createHash('sha256').update(KEY).digest('hex') });
const call = (W, e, method, p, body, headers = {}) => W.default.fetch(new Request('https://quant-bot.test' + p, { method, headers: { authorization: 'Bearer ' + KEY, ...headers }, body: body ? JSON.stringify(body) : undefined }), e);
const j = async (r) => ({ status: r.status, ...(await r.json()) });
const ag2 = (d, id) => d.agents.find((a) => a.id === id);

(async () => {
  const W = await import(pathToFileURL(path.join(WDIR, 'worker.js')).href);
  const D = await import(pathToFileURL(path.join(WDIR, 'lib', 'desk.js')).href);
  const e = env();

  console.log('\nThe agents');
  ok('seventeen agents, one job each, in three groups', D.AGENTS.length === 17 && new Set(D.AGENTS.map((a) => a.id)).size === 17 && D.AGENTS.every((a) => D.GROUPS.some(([g]) => g === a.group)));
  ok('a Scout and a Trader for each desk, named for it', ['day', 'swing', 'invest', 'scalp'].every((r) => D.AGENTS.some((a) => a.id === 'scout-' + r && a.desk === r && a.group === 'scouts') && D.AGENTS.some((a) => a.id === 'trader-' + r && a.desk === r && a.group === 'traders'))
    && D.AGENTS.find((a) => a.id === 'scout-invest').name === 'Invest Scout' && D.AGENTS.find((a) => a.id === 'trader-scalp').name === 'Scalp Trader');
  ok('the nine shared agents serve every desk (no desk of their own)', D.AGENTS.filter((a) => a.group === 'shared' && a.desk === null).length === 9 && !D.AGENTS.some((a) => a.id === 'scout' || a.id === 'trader'));
  let d = await j(await call(W, e, 'GET', '/desk'));
  ok('an empty desk: every agent idle, no tasks, a zero funnel', d.ok && d.agents.length === 17 && d.agents.every((a) => a.status === 'idle' && a.done === 0) && d.tasks.length === 0 && d.funnel.stages.every((s) => s.n === 0));
  ok('no key → 401', (await W.default.fetch(new Request('https://quant-bot.test/desk'), e)).status === 401);

  console.log('\nOne batch per job run');
  const b1 = { agents: [{ id: 'scout-day', status: 'running', msg: 'Pre-market run: reading the dossier' }],
    tasks: [{ id: 'run-1:a', agent: 'quant', kind: 'backtest', subject: 'Opening-range breakout, 5m', source: 'self', status: 'running' }],
    brain: [{ kind: 'graveyard', hash: 'g-breakout-abc1', title: 'ORB 5m long, stop 1 ATR', family: 'breakout', body: 'Gate: profit factor 0.91 after costs', metrics: { pf: 0.91, trades: 140 }, source: 'gate' }] };
  ok('a batch writes', (await j(await call(W, e, 'POST', '/desk/batch', b1))).wrote === 4);   // + the old-task prune
  d = await j(await call(W, e, 'GET', '/desk'));
  ok('a write drops the held answer: the desk shows it at once', d.agents.find((a) => a.id === 'scout-day').status === 'running' && d.tasks.length === 1 && d.brain.graveyard.n === 1);
  const before = e.DB.writes();
  await call(W, e, 'POST', '/desk/batch', { agents: [{ id: 'scout-day', status: 'running', msg: 'Pre-market run: reading the dossier' }] });
  ok('the same status and message again writes no row (rulebook 20)', e.DB.writes() === before);
  await call(W, e, 'POST', '/desk/batch', { agents: [{ id: 'scout-day', status: 'ok', msg: '2 of 6 passed' }], tasks: [{ id: 'run-1:a', agent: 'quant', kind: 'backtest', subject: 'Opening-range breakout, 5m', status: 'done', result: 'PF 1.31, 212 trades' }] });
  d = await j(await call(W, e, 'GET', '/desk'));
  const t = d.tasks[0];
  ok('running → done updates the one task, stamps finished, keeps created', d.tasks.length === 1 && t.status === 'done' && t.finished > 0 && t.result === 'PF 1.31, 212 trades' && t.source === 'self');
  ok('done today is counted on the agent card', d.agents.find((a) => a.id === 'quant').done === 1 && d.agents.find((a) => a.id === 'scout-day').lastMsg === '2 of 6 passed');
  await call(W, e, 'POST', '/desk/batch', { brain: [{ kind: 'graveyard', hash: 'g-breakout-abc1', title: 'ORB 5m long, stop 1 ATR', body: 'Shadow: lost 9 of 12' }] });
  const g = (await j(await call(W, e, 'GET', '/brain?kind=graveyard'))).items;
  ok('the same death again bumps one graveyard row, newest words kept, numbers kept', g.length === 1 && g[0].count === 2 && g[0].body === 'Shadow: lost 9 of 12' && g[0].metrics.pf === 0.91 && g[0].family === 'breakout');
  ok('the graveyard is searchable', (await j(await call(W, e, 'GET', '/brain?q=ORB'))).items.length === 1 && (await j(await call(W, e, 'GET', '/brain?q=pullback'))).items.length === 0);
  ok('an unknown brain kind is refused', (await call(W, e, 'GET', '/brain?kind=gossip')).status === 400);
  for (const [b, why] of [[{ agents: [{ id: 'boss', status: 'ok' }] }, 'agent'], [{ agents: [{ id: 'scout-day', status: 'great' }] }, 'status'],
    [{ tasks: [{ id: 'x y', agent: 'scout-day', kind: 'idea', subject: 's', status: 'queued' }] }, 'task id'], [{ tasks: [{ id: 'x', agent: 'scout-day', kind: 'party', subject: 's', status: 'queued' }] }, 'kind'],
    [{ tasks: [{ id: 'x', agent: 'scout-day', kind: 'idea', subject: '', status: 'queued' }] }, 'subject'], [{ brain: [{ kind: 'lesson', hash: 'ab', title: 't' }] }, 'hash'],
    [{ tasks: Array.from({ length: 61 }, (_, i) => ({ id: 't' + i, agent: 'scout-day', kind: 'idea', subject: 's', status: 'queued' })) }, 'too many'], [[1], 'not an object']]) {
    ok(`a bad batch is refused (${why})`, (await call(W, e, 'POST', '/desk/batch', b)).status === 400);
  }
  ok('an empty batch writes nothing', (await j(await call(W, e, 'POST', '/desk/batch', {}))).wrote === 0);

  console.log('\nThe funnel');
  const now = Date.now(), today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(now));
  e.DB.sql.exec(`INSERT INTO lab_runs (id, session, day, started, outcome, trials) VALUES ('r1','premarket','2026-11-01',1,'ok',40), ('r2','premarket','${today}',${now},'ok',25)`);
  const ins = e.DB.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run('a', 1, 'h1', 'A', 'shadow', '{}', '{"pass":true}', '[]', now, now);
  ins.run('b', 1, 'h2', 'B', 'paper', '{}', '{"pass":true,"critic":{"pass":false,"cause":"walk-forward"}}', '[]', 1, 1);
  ins.run('c', 1, 'h3', 'C', 'retired', '{}', '{"pass":false}', '[]', 1, now);   // failed the Gate, ran in shadow, stopped
  e.DB.sql.prepare("INSERT INTO brain (id, kind, hash, title, body, source, first_at, at, metrics) VALUES ('graveyard:hc', 'graveyard', 'hc', 'C', 'Retired: weak', 'shadow', 1, ?, '{\"id\":\"c\"}')").run(now);   // the feed's row for the same death
  D.dropDeskCache();
  d = await j(await call(W, e, 'GET', '/desk'));
  const s = Object.fromEntries(d.funnel.stages.map((x) => [x.id, x]));
  ok('tested = backtests run, with today', s.tested.n === 65 && s.tested.today === 25);
  ok('passed = strategies whose Gate passed (one that failed it may still run in shadow); today = made today', s.passed.n === 2 && s.passed.today === 1);
  ok('flagged by the Critic is read from the gate record', s.flagged.n === 1);
  ok('shadow / paper / dead counted; dead adds the graveyard\'s ideas, and a stopped strategy with a graveyard row of its own counts once', s.shadow.n === 1 && s.paper.n === 1 && s.dead.n === 2 && s.dead.today === 2);
  // F10: by desk. A run's desk is its role; a strategy's is roleOf its spec; a run or spec without one counts in the total only.
  e.DB.sql.exec(`INSERT INTO lab_runs (id, session, day, started, outcome, trials, role) VALUES ('r3','midday','${today}',${now},'ok',10,'scalp')`);
  ins.run('d', 1, 'h4', 'D', 'shadow', '{"style":"scalp","horizon":"day","timeframe":"2m"}', '{"pass":true}', '[]', now, now);
  ins.run('e', 1, 'h5', 'E', 'paper', '{"horizon":"swing","timeframe":"1d"}', '{"pass":true}', '[]', now, now);
  D.dropDeskCache();
  d = await j(await call(W, e, 'GET', '/desk'));
  const s2 = Object.fromEntries(d.funnel.stages.map((x) => [x.id, x]));
  ok('F10: each stage splits by desk (runs by role, strategies by roleOf their spec)', s2.tested.n === 75 && s2.tested.by.scalp === 10 && s2.tested.by.day === 0
    && s2.shadow.n === 2 && s2.shadow.by.scalp === 1 && s2.paper.by.swing === 1 && s2.passed.by.scalp === 1 && s2.passed.n === 4, JSON.stringify(s2));
  ok('F10: died says who ended the graveyard\'s ideas, by source', Array.isArray(d.funnel.died) && d.funnel.died.every((x) => x.source && x.n > 0), JSON.stringify(d.funnel.died));

  console.log('\nBatch 7 F9: the four desks and where each agent runs');
  ok('GET /desk carries the four desks with their slots, and a host on every agent', d.desks.map((x) => x.id).join() === 'day,swing,invest,scalp' && d.desks[0].slots === 10 && d.agents.every((a) => ['vm', 'pc', 'live', 'bot'].includes(a.host)) && d.hosts && Array.isArray(d.hosts.cutover));
  const T0 = 1_000_000_000_000, fresh = { cutover: ['scout', 'web'], beats: { vm: { at: T0 - 60_000 }, live: { at: T0 - 30_000 } } };
  const A = (id) => D.AGENTS.find((a) => a.id === id);
  ok('a Scout runs on the VM once scout is cut over and the VM beats; on the PC otherwise', D.hostOfAgent(A('scout-day'), fresh, T0) === 'vm' && D.hostOfAgent(A('scout-day'), { ...fresh, cutover: [] }, T0) === 'pc' && D.hostOfAgent(A('scout-day'), { ...fresh, beats: { vm: { at: T0 - 21 * 60_000 } } }, T0) === 'pc');
  ok('the Researcher follows web, Shadow follows shadow', D.hostOfAgent(A('researcher'), fresh, T0) === 'vm' && D.hostOfAgent(A('shadow'), fresh, T0) === 'pc');
  ok('Day and Scalp Traders on the Live Desk while it beats; Swing, Invest and Guardian on quant-bot', D.hostOfAgent(A('trader-scalp'), fresh, T0) === 'live' && D.hostOfAgent(A('trader-day'), { ...fresh, beats: { live: { at: T0 - 4 * 60_000 } } }, T0) === 'bot' && D.hostOfAgent(A('trader-swing'), fresh, T0) === 'bot' && D.hostOfAgent(A('guardian'), fresh, T0) === 'bot');
  const sp = (horizon, tf, extra = {}) => JSON.stringify({ horizon, timeframe: tf, ...extra });
  const nums = D.deskNumbers([{ id: 'd1', stage: 'paper', spec: sp('day', '15m') }, { id: 'd2', stage: 'shadow', spec: sp('day', '5m') }, { id: 's1', stage: 'active', spec: sp('swing', '1d') }, { id: 'lane', stage: 'paper', spec: sp('swing', '1d', { source: 'scanner' }) }],
    { day: 4, swing: 3, invest: 2, scalp: 3 }, [{ strategy: 'd1', pnl: 10.5 }, { strategy: 'd1', pnl: -2.25 }, { strategy: 's1', pnl: 3 }, { strategy: 'gone', pnl: 99 }]);
  const by = Object.fromEntries(nums.map((x) => [x.id, x]));
  ok('deskNumbers: live of slots, shadow, today\'s P&L by desk; a Scanner lane holds no slot', by.day.live === 1 && by.day.shadow === 1 && by.day.pnl === 8.25 && by.day.trades === 2 && by.swing.live === 1 && by.swing.pnl === 3 && by.invest.slots === 2);

  // Batch 10 (Tony 2026-12-10: "Swing Trader says Live 6 of 3"): an id counts once however many versions it has; paused holds a slot; over = past the cap.
  const n2 = Object.fromEntries(D.deskNumbers([{ id: 'w1', stage: 'paper', spec: sp('swing', '1d') }, { id: 'w1', stage: 'active', spec: sp('swing', '1d') }, { id: 'w2', stage: 'paused', spec: sp('swing', '1d') },
    { id: 'w3', stage: 'paper', spec: sp('swing', '1d') }, { id: 'w4', stage: 'paper', spec: sp('swing', '1d') }, { id: 'w5', stage: 'shadow', spec: sp('swing', '1d') }, { id: 'w4', stage: 'shadow', spec: sp('swing', '1d') }], { day: 4, swing: 3, invest: 2, scalp: 3 }, []).map((x) => [x.id, x]));
  ok('deskNumbers: one count per strategy id, paused holds a slot, a newer version in shadow is not counted twice, over = past the slots', n2.swing.live === 4 && n2.swing.over === 1 && n2.swing.shadow === 1 && n2.day.over === 0, JSON.stringify(n2.swing));

  console.log('\nHeld 30 s, and 304 when unchanged');
  const r1 = await call(W, e, 'GET', '/desk'), tag = r1.headers.get('etag');
  ok('an etag comes with the desk', /^"[0-9a-f]{20}"$/.test(tag || ''));
  ok('If-None-Match with it → 304, no body', (await call(W, e, 'GET', '/desk', null, { 'if-none-match': tag })).status === 304);
  ok('...also as Cloudflare hands it to a browser, marked weak by compression', (await call(W, e, 'GET', '/desk', null, { 'if-none-match': 'W/' + tag })).status === 304);
  D.dropDeskCache(); await new Promise((r) => setTimeout(r, 5));
  ok('read again later with nothing changed: still 304 (the clock is not in the tag)', (await call(W, e, 'GET', '/desk', null, { 'if-none-match': tag })).status === 304);
  e.DB.sql.exec("INSERT INTO desk_tasks (id, agent, kind, subject, status, created) VALUES ('sneak','scout-day','idea','x','queued'," + now + ')');
  ok('within 30 s the held answer is served (no reads)', (await j(await call(W, e, 'GET', '/desk'))).tasks.length === 1);

  console.log("\nTony's ideas");
  const i1 = await j(await call(W, e, 'POST', '/desk/idea', { text: 'Short INTC when SOXX breaks its morning low' }));
  ok('an idea is a request of its own and a queued Scout task tagged tony', i1.ok && i1.id > 0 && (await j(await call(W, e, 'GET', '/desk'))).tasks.some((x) => x.id === 'idea:' + i1.id && x.source === 'tony' && x.status === 'queued' && x.agent === 'scout-day' && x.role === 'day'));
  ok('the same idea twice is one request', (await j(await call(W, e, 'POST', '/desk/idea', { text: 'Short INTC when SOXX breaks its morning low' }))).already === true);
  ok('too short is refused', (await call(W, e, 'POST', '/desk/idea', { text: 'buy' })).status === 400);
  const i2 = await j(await call(W, e, 'POST', '/desk/idea', { text: 'Buy quality names on a 10% dip and hold', role: 'invest' }));
  ok('Batch 7: an idea for a named desk goes to that desk\'s Scout', i2.role === 'invest' && (await j(await call(W, e, 'GET', '/desk'))).tasks.some((x) => x.id === 'idea:' + i2.id && x.agent === 'scout-invest'));
  ok('an unknown desk is refused', (await call(W, e, 'POST', '/desk/idea', { text: 'Buy crypto on Mondays please', role: 'crypto' })).status === 400);
  const rn = await j(await call(W, e, 'POST', '/research/request', { note: 'CPI tomorrow' }));
  ok('"Research now" still queues while an idea waits (ideas queue apart)', rn.ok && !rn.already && rn.id !== i1.id);
  ok('a second "Research now" is still the same request', (await j(await call(W, e, 'POST', '/research/request', {}))).already === true);
  const open = await j(await call(W, e, 'GET', '/research/request'));
  ok('the runner sees both: the request, and the ideas apart (tests/quant-bot-ideas.test.js has the rest)', open.request.note === 'CPI tomorrow' && open.ideas.map((x) => x.id).join() === [i1.id, i2.id].join());

  console.log('\nThe feed: runs');
  const F = await import(pathToFileURL(path.join(WDIR, 'lib', 'desk-feed.js')).href);
  const ST = await import(pathToFileURL(path.join(WDIR, 'core', 'strategy.js')).href);
  const rec = { id: 'run-2026-12-07-premarket-abc', session: 'premarket', day: '2026-12-07', outcome: 'ok', summary: 'Two ideas passed.\nMore words.',
    results: [{ id: 'orb-a', version: 1, name: 'ORB A', pass: true, published: true, report: { trades: 212, profitFactor: 1.31 } },
      { id: 'rsi-b', version: 1, name: 'RSI B', pass: false, reasons: ['profit factor 0.9 after costs'], report: { trades: 80, profitFactor: 0.9, expectancyR: -0.05 }, fhash: 'f0a1b2c3d', family: 'mean-revert' },
      { retire: 'old-x', why: 'thesis broke' }] };
  let rb = F.runReport(rec);
  ok('a finished run: Scout ok with the first line, a run task, a Quant task per proposal', rb.agents[0].id === 'scout-day' && rb.agents[0].status === 'ok' && rb.agents[0].msg === 'Two ideas passed.'
    && rb.tasks.length === 3 && rb.tasks.filter((t) => t.agent === 'quant').length === 2);
  ok('a pass says so; a failure gives the first reason', /Passed the Gate: 212 trades, PF 1.31, into shadow/.test(rb.tasks[1].result) && rb.tasks[2].status === 'failed' && /profit factor 0.9/.test(rb.tasks[2].result));
  const rc = F.runReport({ ...rec, results: [{ ...rec.results[0], critic: { pass: false, cause: 'costs: doubled costs wipe it out' } }, { ...rec.results[0], id: 'orb-c', critic: { pass: true, cause: null } }] });
  const crit = rc.tasks.filter((t) => t.agent === 'critic');
  ok('D4: each Gate pass gets a Critic task (flagged with its cause, or clean) and the Critic a line', crit.length === 2 && /^Flagged: costs: doubled costs/.test(crit[0].result) && /^Clean/.test(crit[1].result)
    && crit[0].kind === 'critic' && rc.agents.some((a) => a.id === 'critic' && /2 Gate passes checked .*1 clean, 1 flagged/.test(a.msg)));
  ok('the Gate death goes to the graveyard by family hash, and the Librarian says so', rb.brain.length === 1 && rb.brain[0].hash === 'f0a1b2c3d' && rb.brain[0].family === 'mean-revert' && rb.agents.some((a) => a.id === 'librarian'));
  ok('a running run: Scout running, no Quant tasks yet', (rb = F.runReport({ ...rec, outcome: 'running', results: undefined })).agents[0].status === 'running' && rb.tasks.length === 1 && rb.tasks[0].status === 'running');
  ok('the library sweep belongs to Quant: one summary task, no graveyard', (rb = F.runReport({ ...rec, session: 'sweep' })).agents[0].id === 'quant' && rb.tasks.length === 1 && rb.tasks[0].source === 'library' && !rb.brain.length);
  ok("waiting for Claude's reset reads as waiting, not failed", F.runReport({ ...rec, outcome: 'failed', usage: { limited: 'claude', resume_at: 9 } }).agents[0].status === 'waiting');
  ok('each session\'s run goes to its desk\'s Scout (since 2026-12-23: midday and post-close Swing, the Saturday scalp run Scalp)', F.runReport({ ...rec, session: 'midday' }).agents[0].id === 'scout-swing' && F.runReport({ ...rec, session: 'scalp' }).agents[0].id === 'scout-scalp' && F.runReport({ ...rec, session: 'postclose' }).agents[0].id === 'scout-swing' && F.runReport({ ...rec, session: 'postclose' }).tasks[0].role === 'swing');
  ok('a run that names its desk wins (the Invest Scout\'s Saturday run)', F.runReport({ ...rec, session: 'now', role: 'invest' }).agents[0].id === 'scout-invest');
  const mixed = F.runReport({ ...rec, session: 'study', results: [{ id: 'a', version: 1, pass: true, report: { role: 'swing', trades: 30, profitFactor: 1.4 } }, { id: 'b', version: 1, pass: false, report: { role: 'swing' } }, { id: 'c', version: 1, pass: false, spec: { horizon: 'day', timeframe: '1m', style: 'scalp' } }] });
  ok('a study run goes to the desk most of its proposals belong to; each backtest carries its own desk', mixed.agents[0].id === 'scout-swing' && mixed.tasks.filter((t) => t.agent === 'quant').map((t) => t.role).join() === 'swing,swing,scalp');
  ok('a study that starts on the Day Scout and ends on another desk leaves nobody running (2026-12-30)', (() => {
    const start = F.runReport({ ...rec, session: 'study', role: undefined, outcome: 'running', results: undefined }).agents.filter((a) => a.status === 'running');
    const same = (id) => mixed.agents.some((a) => a.id === id && a.status === 'ok');
    return start.length === 1 && start[0].id === 'scout-day' && same('scout-day') && same('scout-swing');
  })());
  ok('a run that tested your ideas says how many, and only their backtests carry your tag', (rb = F.runReport({ ...rec, ideas: [{ id: 7 }], results: [{ ...rec.results[0], idea: 7 }, rec.results[1]] })).tasks[0].subject === 'Pre-market run, with 1 of your ideas' && rb.tasks[1].source === 'tony' && rb.tasks[2].source === 'self');
  const e2 = env();
  await call(W, e2, 'POST', '/lab/runs', { id: 'run-2026-12-07-now-1', session: 'now', day: '2026-12-07', started: 1, outcome: 'ok', summary: 'Tested it.', trials: 3, results: rec.results });
  d = await j(await call(W, e2, 'GET', '/desk'));
  ok('POST /lab/runs feeds the Desk in the same request (no extra call from the PC)', d.agents.find((a) => a.id === 'scout-day').lastMsg === 'Tested it.' && d.brain.graveyard.n === 1);

  console.log('\nBatch 7 F3: runs carry their desk; hand-offs between Scouts');
  const e4 = env();
  ok('a hand-off is a Board task for the other desk\'s Scout, with no research request (no extra Claude run)', (await j(await call(W, e4, 'POST', '/desk/handoff', { from: 'day', role: 'swing', text: 'SMH pullbacks to the 20-day look strong', run: 'run-x', i: 0 }))).id === 'ho:run-x:0'
    && e4.DB.sql.prepare('SELECT COUNT(*) n FROM research_requests').get().n === 0
    && (await j(await call(W, e4, 'GET', '/desk'))).tasks.some((t) => t.id === 'ho:run-x:0' && t.agent === 'scout-swing' && t.kind === 'handoff' && t.source === 'scout-day' && t.status === 'queued' && t.role === 'swing'));
  ok('a hand-off to its own desk, an unknown desk or a short note is refused', (await call(W, e4, 'POST', '/desk/handoff', { from: 'day', role: 'day', text: 'my own desk idea here' })).status === 400
    && (await call(W, e4, 'POST', '/desk/handoff', { from: 'day', role: 'crypto', text: 'an unknown desk here' })).status === 400 && (await call(W, e4, 'POST', '/desk/handoff', { from: 'day', role: 'swing', text: 'short' })).status === 400);
  ok('the invest session is a lab session; a bad role is refused', (await call(W, e4, 'POST', '/lab/runs', { id: 'run-2026-12-09-invest-1', session: 'invest', role: 'crypto', day: '2026-12-09', started: 5, outcome: 'running' })).status === 400);
  await call(W, e4, 'POST', '/lab/runs', { id: 'run-2026-12-09-postclose-1', session: 'postclose', role: 'swing', day: '2026-12-09', started: Date.now() + 1000, outcome: 'running' });
  ok('a run still going leaves the hand-off queued', (await j(await call(W, e4, 'GET', '/desk'))).tasks.some((t) => t.id === 'ho:run-x:0' && t.status === 'queued'));
  await call(W, e4, 'POST', '/lab/runs', { id: 'run-2026-12-09-postclose-1', session: 'postclose', role: 'swing', day: '2026-12-09', started: Date.now() + 1000, outcome: 'no-edge', summary: 'Tested the hand-off.', results: [] });
  const lr = await j(await call(W, e4, 'GET', '/lab/runs?day=2026-12-09'));
  ok('the run keeps its desk (the Lab names "Swing Scout")', lr.runs[0].role === 'swing');
  ok('its finished run marks the hand-offs it read as done', (await j(await call(W, e4, 'GET', '/desk'))).tasks.some((t) => t.id === 'ho:run-x:0' && t.status === 'done' && /read by run-2026-12-09-postclose-1/.test(t.result)));
  await call(W, e4, 'POST', '/research/request', { note: 'go', role: 'scalp' });
  ok('Research now may name a desk', (await j(await call(W, e4, 'GET', '/research/request'))).request.role === 'scalp' && (await call(W, e4, 'POST', '/research/request', { role: 'crypto' })).status !== 500);

  console.log('\nThe feed: the tick');
  const e3 = env(), ev = e3.DB.sql.prepare("INSERT INTO bot_events (event_key, ts, day, kind, symbol, side, qty, price, strategy, version, why) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  ok('no events at all: one read, nothing written but the cursor', (await F.feedEvents(e3, now)).events === 0);
  const spec = { side: 'long', timeframe: '5m', horizon: 'day', entry: { all: [{ ind: 'rsi', args: [14], op: '<', than: 30 }] }, exit: { any: [{ stop: 'atr', value: 1.5 }] } };
  e3.DB.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)').run('dead-a', 1, 'hd', 'Dead A', 'retired', JSON.stringify(spec), '{"pass":true}', '[]', 1, 1);
  ev.run('entry-1', now, today, 'entry', 'INTC', 'buy', 10, 55.2, 'orb-a', 1, 'ORB fired');
  ev.run('guard-1', now, today, 'guard', 'AMD', null, null, null, null, null, 'daily loss limit near');
  ev.run('stage-orb-a-1-paper-' + now, now, today, 'stage', null, null, null, null, 'orb-a', 1, 'shadow record earned it');
  ev.run('stage-dead-a-1-retired-' + now, now, today, 'stage', null, null, null, null, 'dead-a', 1, 'Stopped in shadow: PF 0.7 after 12 sessions');
  ev.run('stage-old-1-retired-' + now, now, today, 'stage', null, null, null, null, 'dead-a', 1, 'Superseded by version 2 before it ran on paper');
  ev.run('stage-old-2-retired-' + now, now, today, 'stage', null, null, null, null, 'dead-a', 1, 'Replaced by version 2; its open positions keep their own stop and exits');
  ev.run('brief-1', now, today, 'brief', null, null, null, null, null, null, 'brief ready');
  const fe = await F.feedEvents(e3, now);
  ok('seven events → seven tasks; one real death in the graveyard (a superseded or replaced version is not a death)', fe.events === 7 && fe.tasks === 7 && fe.graveyard === 1, JSON.stringify(fe));
  d = await j(await call(W, e3, 'GET', '/desk'));
  const ag = (id) => d.agents.find((a) => a.id === id);
  ok('Trader, Guardian, Librarian and Reporter carry their latest line', /Entered buy 10 INTC at \$55.20/.test(ag('trader-day').lastMsg) && /promoted to paper/.test(ag('guardian').lastMsg) && ag('reporter').lastMsg === 'Daily brief for ' + today && ag('librarian').status === 'ok');
  const gy = (await j(await call(W, e3, 'GET', '/brain?kind=graveyard'))).items[0];
  ok('the death is filed by the shared family hash, with its family and cause', gy.hash === ST.familyHash(spec) && gy.family === 'mean-revert' && gy.source === 'shadow' && /PF 0.7/.test(gy.body));
  ok('the next tick reads only new events', (await F.feedEvents(e3, now)).events === 0);
  const scalpSpec = { side: 'short', timeframe: '1m', horizon: 'day', style: 'scalp', entry: { all: [] }, exit: { any: [{ bars: 10 }] } };
  e3.DB.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)').run('soxx-s', 2, 'hs', 'SOXX scalp', 'paper', JSON.stringify(scalpSpec), '{"pass":true}', '[]', 1, 1);
  ev.run('exit-9', now, today, 'exit', 'MU', 'buy', 5, 101.5, 'soxx-s', 2, 'leader flipped');
  await F.feedEvents(e3, now + 1);
  d = await j(await call(W, e3, 'GET', '/desk'));
  const sx = d.tasks.find((t) => /MU/.test(t.subject));
  ok('Batch 7: an order goes to the Trader of its strategy\'s desk, tagged with the desk', sx && sx.agent === 'trader-scalp' && sx.role === 'scalp' && /Exited buy 5 MU/.test(ag2(d, 'trader-scalp').lastMsg));

  // 2027-01-01: a strategy stopped today still traded today; its desk's P&L counts it.
  e3.DB.sql.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES ('nc-x','INTC','dead-a',1,'long','day',10,50,49,NULL,1,?,'closed','t','{}')").run(now);
  const fl = e3.DB.sql.prepare('INSERT INTO bot_fills (id, client_id, ts, qty, price, side) VALUES (?,?,?,?,?,?)');
  fl.run('f1', 'nc-x', now - 2, 10, 50, 'buy'); fl.run('f2', 'nc-x', now - 1, 10, 46, 'sell');
  D.dropDeskCache();
  const dx = (await j(await call(W, e3, 'GET', '/desk'))).desks.find((x) => x.id === 'day');
  ok('a strategy stopped today still counts in its desk\'s P&L today, and holds no slot', dx.pnl === -40 && dx.trades === 1 && dx.live === 0, JSON.stringify(dx));

  console.log('\nMigration 0019: the old Scout and Trader tasks move to their desks');
  {
    const { DatabaseSync } = require('node:sqlite');
    const sql = new DatabaseSync(':memory:');
    const files = fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort();
    for (const m of files.filter((x) => x < '0019')) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', m), 'utf8'));
    const ins = sql.prepare('INSERT INTO desk_tasks (id, agent, kind, subject, status, created, link) VALUES (?,?,?,?,?,?,?)');
    ins.run('run:a', 'scout', 'idea', 'Midday run', 'done', 1, null); ins.run('run:b', 'scout', 'idea', 'Post-close run', 'done', 1, null); ins.run('run:c', 'scout', 'idea', 'Pre-market run', 'done', 1, null);
    sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)').run('sw', 1, 'h', 'Sw', 'paper', JSON.stringify({ horizon: 'swing', side: 'long', timeframe: '1d' }), '{}', '[]', 1, 1);
    sql.prepare('INSERT INTO bot_events (event_key, ts, day, kind, strategy, version, why) VALUES (?,?,?,?,?,?,?)').run('e-1', 1, '2026-12-07', 'entry', 'sw', 1, 'x');
    const evId = sql.prepare('SELECT id FROM bot_events').get().id;
    ins.run('ev:' + evId, 'trader', 'order', 'Entered buy 3 X', 'done', 1, null); ins.run('ev:999999', 'trader', 'order', 'Order', 'done', 1, null); ins.run('bt:r:sw:1', 'quant', 'backtest', 'Sw', 'done', 1, 'sw');
    sql.prepare("INSERT INTO desk_agents (id, status, last_run, updated) VALUES ('scout','ok',1,1), ('trader','ok',1,1), ('quant','ok',1,1)").run();
    sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', files.find((x) => x.startsWith('0019'))), 'utf8'));
    const row = (id) => sql.prepare('SELECT agent, role FROM desk_tasks WHERE id = ?').get(id);
    ok('runs move by session: midday to Scalp, post-close to Swing, pre-market to Day', row('run:a').agent === 'scout-scalp' && row('run:b').agent === 'scout-swing' && row('run:c').agent === 'scout-day' && row('run:c').role === 'day');
    ok('an order moves to its strategy\'s Trader; one with no strategy to the Day Trader', row('ev:' + evId).agent === 'trader-swing' && row('ev:999999').agent === 'trader-day');
    ok('a backtest takes its strategy\'s desk', row('bt:r:sw:1').role === 'swing');
    ok('the old Scout and Trader rows are gone; the rest stay', sql.prepare('SELECT COUNT(*) AS n FROM desk_agents').get().n === 1);
  }
  console.log('\nIssues on the Desk (Batch 11 E4)');
  {
    const e5 = env(), ins = e5.DB.sql.prepare('INSERT INTO issues (k, agent, desk, severity, title, detail, opened, seen, hits, resolved, resolution, sent) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const now = Date.now(), DAY = 86400000;
    ins.run('shadow', 'shadow', null, 'warn', 'Shadow failed', 'bars 503', now - 3600000, now, 3, null, null, 1);
    ins.run('scout-day', 'scout-day', 'day', 'warn', 'Day Scout run failed', 'x', now - 2 * DAY, now - 2 * DAY, 2, now - DAY, 'ran fine again', 2);
    ins.run('scan', null, null, 'info', 'Live scan failed', 'y', now - 5000, now, 1, null, null, 0);
    ins.run('scout-day', 'scout-day', 'day', 'warn', 'Day Scout run failed', 'old', now - 40 * DAY, now - 40 * DAY, 2, now - 39 * DAY, 'ran fine', 2);
    D.dropDeskCache();
    const dd = await j(await call(W, e5, 'GET', '/desk'));
    ok('the Desk lists open issues (agentless too) and those resolved in the last 30 days, never older', dd.issues && dd.issues.open.length === 2 && dd.issues.recent.length === 1 && dd.issues.days === 30 && dd.issues.recent[0].resolution === 'ran fine again', JSON.stringify(dd.issues));
    ok('each agent carries its counts: open now, resolved in 30 days; the rest zero', JSON.stringify(ag2(dd, 'shadow').issues) === '{"open":1,"resolved":0}' && JSON.stringify(ag2(dd, 'scout-day').issues) === '{"open":0,"resolved":1}' && JSON.stringify(ag2(dd, 'critic').issues) === '{"open":0,"resolved":0}');
    ok('an issue is confirmed at its second failure in a row', dd.issues.open.find((x) => x.job === 'shadow').confirmed === true && dd.issues.open.find((x) => x.job === 'scan').confirmed === false);
  }
  console.log('\nThe desk on brain entries (Batch 11 E6)');
  {
    const e6 = env();
    await call(W, e6, 'POST', '/desk/batch', { brain: [{ kind: 'graveyard', hash: 'f12345678', title: 'Scalp burst', source: 'gate', desk: 'scalp' }, { kind: 'regime', hash: 'r-2026-12-10', title: 'Falling market' }] });
    await call(W, e6, 'POST', '/desk/batch', { brain: [{ kind: 'graveyard', hash: 'f12345678', title: 'Scalp burst', source: 'gate' }] });   // a repeat without a desk keeps it
    const g = await j(await call(W, e6, 'GET', '/brain?kind=graveyard'));
    ok('a brain entry keeps its desk, and a repeat with none keeps it too', g.items.length === 1 && g.items[0].desk === 'scalp' && g.items[0].count === 2, JSON.stringify(g.items));
    const rg = await j(await call(W, e6, 'GET', '/brain?kind=regime'));
    ok('an entry for every desk has none', rg.items[0].desk === null);
    const bad = await j(await call(W, e6, 'POST', '/desk/batch', { brain: [{ kind: 'lesson', hash: 'x-1234', title: 'x', desk: 'crypto' }] }));
    ok('a desk that is not one of the four is refused', bad.status === 400 && /desk is day, swing, invest, scalp/.test(bad.error), JSON.stringify(bad));
  }
  console.log('\nThe brain caps (Batch 11 E6)');
  {
    const db = realD1();
    const add = (kind, i) => db.sql.prepare("INSERT INTO brain (id, kind, hash, title, source, count, first_at, at) VALUES (?, ?, ?, ?, 'gate', 1, ?, ?)").run(kind + ':' + i, kind, 'h' + i, 't' + i, i, i);
    for (let i = 0; i < D.BRAIN_CAP.graveyard + 5; i++) add('graveyard', i);
    for (let i = 0; i < 10; i++) add('lesson', i);
    const n = await D.pruneBrain(db);
    ok('the graveyard is trimmed to its cap, the oldest first', n === 5 && db.sql.prepare("SELECT count(*) n FROM brain WHERE kind = 'graveyard'").get().n === D.BRAIN_CAP.graveyard && db.sql.prepare("SELECT min(at) m FROM brain WHERE kind = 'graveyard'").get().m === 5, String(n));
    ok('a lesson is never dropped, and a second trim does nothing', db.sql.prepare("SELECT count(*) n FROM brain WHERE kind = 'lesson'").get().n === 10 && (await D.pruneBrain(db)) === 0);
  }
  console.log('\nA step, not a process (Batch 11 E8)');
  {
    const parts = D.AGENTS.filter((a) => a.part).map((a) => a.id);
    ok('Quant, Critic and Regime say where their work really runs; every other agent is a process of its own', parts.join() === 'quant,critic,regime' && D.AGENTS.filter((a) => a.part).every((a) => /^Not a process of its own: /.test(a.part)), parts.join());
    const e8 = env();
    D.dropDeskCache();
    const dd = await j(await call(W, e8, 'GET', '/desk'));
    ok('/desk carries it to the page', /skeptic checks/.test(ag2(dd, 'critic').part || '') && ag2(dd, 'shadow').part === undefined);
  }
  console.log('\nThe idea channels (Batch 11 E9)');
  {
    const e9 = env();
    await call(W, e9, 'POST', '/desk/batch', { brain: [{ kind: 'lesson', hash: 'l-own-lesson-1', title: 'Own lesson', source: 'self', desk: 'day' }, { kind: 'lesson', hash: 'l-scout-lesson-2', title: 'Scout lesson', source: 'gate', desk: 'day' },
      { kind: 'graveyard', hash: 'g-dead-idea-1', title: 'Dead', source: 'gate', desk: 'swing' }, { kind: 'fact', hash: 'f-news-fact-1', title: 'News fact', source: 'web' }] });
    await call(W, e9, 'POST', '/knowledge', { id: 'k-content-one', title: 'Content lesson', lesson: 'From a reel.', author: 'claude' });
    await call(W, e9, 'POST', '/knowledge', { id: 'k-web-one', title: 'Web lesson', lesson: 'From the internet.', tags: ['web', 'web-quantocracy'], author: 'claude' });
    await call(W, e9, 'POST', '/sources', { sources: [{ id: 'quantocracy', name: 'Quantocracy', url: 'https://quantocracy.com/', queued: 5 }, { id: 'alvarez', name: 'Alvarez', queued: 2 }] });
    await call(W, e9, 'POST', '/desk/idea', { text: 'Buy the first pullback after a gap', role: 'day' });
    D.dropDeskCache();
    const dd = await j(await call(W, e9, 'GET', '/desk'));
    const c = dd.channels, by = (g, id) => (c[g] || []).find((x) => x.id === id) || {};
    ok('the channels come in three groups, each with live counts', c && c.acquired.length === 4 && c.generated.length === 3 && c.refined.length === 4, JSON.stringify(c));
    ok('acquired: Content lessons apart from the web ones, the internet with its waiting ideas, Tony\'s ideas, the news', by('acquired', 'content').n === 1 && by('acquired', 'internet').n === 1 && /2 sources read, 7 ideas waiting/.test(by('acquired', 'internet').note) && by('acquired', 'ideas').n === 1 && by('acquired', 'news').n === 1);
    ok('refined: its own lessons apart from the Scouts\', the graveyard', by('refined', 'lessons').n === 1 && /1 more from the Scouts/.test(by('refined', 'lessons').note) && by('refined', 'graveyard').n === 1);
    ok('the brain totals by kind are unchanged by the per-source read', dd.brain.lesson.n === 2 && dd.brain.graveyard.n === 1 && dd.brain.fact.n === 1);
    ok('channelsOf survives a server with none of the counts', D.channelsOf([], null, {}).acquired.every((x) => x.n === 0));
  }
  ok('stageOfKey reads the new stage from a key with dashes in the id', F.stageOfKey('stage-soxx-lead-roc-3-shadow-179') === 'shadow');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

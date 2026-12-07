// The Desk (Batch 5 D3; A1-Priv docs/TradeHub/quant-desk.md): quant-bot's agents, board, funnel, brain and Tony's ideas
// (workers3/quant-bot/lib/desk.js, migration 0015), on a REAL SQLite D1 with every migration.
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

(async () => {
  const W = await import(pathToFileURL(path.join(WDIR, 'worker.js')).href);
  const D = await import(pathToFileURL(path.join(WDIR, 'lib', 'desk.js')).href);
  const e = env();

  console.log('\nThe agents');
  ok('ten agents, one job each, in five groups', D.AGENTS.length === 10 && new Set(D.AGENTS.map((a) => a.letter)).size === 10 && D.AGENTS.every((a) => D.GROUPS.some(([g]) => g === a.group)));
  let d = await j(await call(W, e, 'GET', '/desk'));
  ok('an empty desk: every agent idle, no tasks, a zero funnel', d.ok && d.agents.length === 10 && d.agents.every((a) => a.status === 'idle' && a.done === 0) && d.tasks.length === 0 && d.funnel.stages.every((s) => s.n === 0));
  ok('no key → 401', (await W.default.fetch(new Request('https://quant-bot.test/desk'), e)).status === 401);

  console.log('\nOne batch per job run');
  const b1 = { agents: [{ id: 'scout', status: 'running', msg: 'Pre-market run: reading the dossier' }],
    tasks: [{ id: 'run-1:a', agent: 'quant', kind: 'backtest', subject: 'Opening-range breakout, 5m', source: 'self', status: 'running' }],
    brain: [{ kind: 'graveyard', hash: 'g-breakout-abc1', title: 'ORB 5m long, stop 1 ATR', family: 'breakout', body: 'Gate: profit factor 0.91 after costs', metrics: { pf: 0.91, trades: 140 }, source: 'gate' }] };
  ok('a batch writes', (await j(await call(W, e, 'POST', '/desk/batch', b1))).wrote === 4);   // + the old-task prune
  d = await j(await call(W, e, 'GET', '/desk'));
  ok('a write drops the held answer: the desk shows it at once', d.agents.find((a) => a.id === 'scout').status === 'running' && d.tasks.length === 1 && d.brain.graveyard.n === 1);
  const before = e.DB.writes();
  await call(W, e, 'POST', '/desk/batch', { agents: [{ id: 'scout', status: 'running', msg: 'Pre-market run: reading the dossier' }] });
  ok('the same status and message again writes no row (rulebook 22)', e.DB.writes() === before);
  await call(W, e, 'POST', '/desk/batch', { agents: [{ id: 'scout', status: 'ok', msg: '2 of 6 passed' }], tasks: [{ id: 'run-1:a', agent: 'quant', kind: 'backtest', subject: 'Opening-range breakout, 5m', status: 'done', result: 'PF 1.31, 212 trades' }] });
  d = await j(await call(W, e, 'GET', '/desk'));
  const t = d.tasks[0];
  ok('running → done updates the one task, stamps finished, keeps created', d.tasks.length === 1 && t.status === 'done' && t.finished > 0 && t.result === 'PF 1.31, 212 trades' && t.source === 'self');
  ok('done today is counted on the agent card', d.agents.find((a) => a.id === 'quant').done === 1 && d.agents.find((a) => a.id === 'scout').lastMsg === '2 of 6 passed');
  await call(W, e, 'POST', '/desk/batch', { brain: [{ kind: 'graveyard', hash: 'g-breakout-abc1', title: 'ORB 5m long, stop 1 ATR', body: 'Shadow: lost 9 of 12' }] });
  const g = (await j(await call(W, e, 'GET', '/brain?kind=graveyard'))).items;
  ok('the same death again bumps one graveyard row, newest words kept, numbers kept', g.length === 1 && g[0].count === 2 && g[0].body === 'Shadow: lost 9 of 12' && g[0].metrics.pf === 0.91 && g[0].family === 'breakout');
  ok('the graveyard is searchable', (await j(await call(W, e, 'GET', '/brain?q=ORB'))).items.length === 1 && (await j(await call(W, e, 'GET', '/brain?q=pullback'))).items.length === 0);
  ok('an unknown brain kind is refused', (await call(W, e, 'GET', '/brain?kind=gossip')).status === 400);
  for (const [b, why] of [[{ agents: [{ id: 'boss', status: 'ok' }] }, 'agent'], [{ agents: [{ id: 'scout', status: 'great' }] }, 'status'],
    [{ tasks: [{ id: 'x y', agent: 'scout', kind: 'idea', subject: 's', status: 'queued' }] }, 'task id'], [{ tasks: [{ id: 'x', agent: 'scout', kind: 'party', subject: 's', status: 'queued' }] }, 'kind'],
    [{ tasks: [{ id: 'x', agent: 'scout', kind: 'idea', subject: '', status: 'queued' }] }, 'subject'], [{ brain: [{ kind: 'lesson', hash: 'ab', title: 't' }] }, 'hash'],
    [{ tasks: Array.from({ length: 61 }, (_, i) => ({ id: 't' + i, agent: 'scout', kind: 'idea', subject: 's', status: 'queued' })) }, 'too many'], [[1], 'not an object']]) {
    ok(`a bad batch is refused (${why})`, (await call(W, e, 'POST', '/desk/batch', b)).status === 400);
  }
  ok('an empty batch writes nothing', (await j(await call(W, e, 'POST', '/desk/batch', {}))).wrote === 0);

  console.log('\nThe funnel');
  const now = Date.now(), today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(now));
  e.DB.sql.exec(`INSERT INTO lab_runs (id, session, day, started, outcome, trials) VALUES ('r1','premarket','2026-11-01',1,'ok',40), ('r2','premarket','${today}',${now},'ok',25)`);
  const ins = e.DB.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run('a', 1, 'h1', 'A', 'shadow', '{}', '{"pass":true}', '[]', now, now);
  ins.run('b', 1, 'h2', 'B', 'paper', '{}', '{"pass":true,"critic":{"pass":false,"cause":"walk-forward"}}', '[]', 1, 1);
  ins.run('c', 1, 'h3', 'C', 'retired', '{}', '{"pass":true}', '[]', 1, now);
  D.dropDeskCache();
  d = await j(await call(W, e, 'GET', '/desk'));
  const s = Object.fromEntries(d.funnel.stages.map((x) => [x.id, x]));
  ok('tested = backtests run, with today', s.tested.n === 65 && s.tested.today === 25);
  ok('passed = stored strategies; today = made today', s.passed.n === 3 && s.passed.today === 1);
  ok('flagged by the Critic is read from the gate record', s.flagged.n === 1);
  ok('shadow / paper / dead counted, dead includes the graveyard', s.shadow.n === 1 && s.paper.n === 1 && s.dead.n === 2 && s.dead.today === 2);

  console.log('\nHeld 30 s, and 304 when unchanged');
  const r1 = await call(W, e, 'GET', '/desk'), tag = r1.headers.get('etag');
  ok('an etag comes with the desk', /^"[0-9a-f]{20}"$/.test(tag || ''));
  ok('If-None-Match with it → 304, no body', (await call(W, e, 'GET', '/desk', null, { 'if-none-match': tag })).status === 304);
  e.DB.sql.exec("INSERT INTO desk_tasks (id, agent, kind, subject, status, created) VALUES ('sneak','scout','idea','x','queued'," + now + ')');
  ok('within 30 s the held answer is served (no reads)', (await j(await call(W, e, 'GET', '/desk'))).tasks.length === 1);

  console.log("\nTony's ideas");
  const i1 = await j(await call(W, e, 'POST', '/desk/idea', { text: 'Short INTC when SOXX breaks its morning low' }));
  ok('an idea is a request of its own and a queued Scout task tagged tony', i1.ok && i1.id > 0 && (await j(await call(W, e, 'GET', '/desk'))).tasks.some((x) => x.id === 'idea:' + i1.id && x.source === 'tony' && x.status === 'queued' && x.agent === 'scout'));
  ok('the same idea twice is one request', (await j(await call(W, e, 'POST', '/desk/idea', { text: 'Short INTC when SOXX breaks its morning low' }))).already === true);
  ok('too short is refused', (await call(W, e, 'POST', '/desk/idea', { text: 'buy' })).status === 400);
  const rn = await j(await call(W, e, 'POST', '/research/request', { note: 'CPI tomorrow' }));
  ok('"Research now" still queues while an idea waits (ideas queue apart)', rn.ok && !rn.already && rn.id !== i1.id);
  ok('a second "Research now" is still the same request', (await j(await call(W, e, 'POST', '/research/request', {}))).already === true);
  ok('the runner takes the oldest open request first (the idea)', (await j(await call(W, e, 'GET', '/research/request'))).request.kind === 'idea');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

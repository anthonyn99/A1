// Helios N8 (A1-Priv docs/TradeHub/quant/n4-08.md): the daily brief, against the real quant-bot schema in SQLite.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const worker = import('../workers3/quant-bot/worker.js');
const brief = import('../workers3/quant-bot/lib/brief.js');
const key = 'orca_sk_fixture_n8_brief';
const MON = '2026-11-30', TUE = '2026-12-01', FRI = '2026-12-04', HALF = '2026-11-27';
const ny = (day, hhmm) => Date.parse(`${day}T${hhmm}:00-05:00`);

async function fixture(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  function bind(sql, ...args) {
    const query = conn.prepare(sql);
    return { bind: (...values) => bind(sql, ...values), first: async () => query.get(...args), all: async () => ({ results: query.all(...args) }), run: async () => ({ meta: query.run(...args) }) };
  }
  const DB = {
    prepare: bind,
    batch: async (statements) => { conn.exec('BEGIN'); try { const out = []; for (const s of statements) out.push(await s.run()); conn.exec('COMMIT'); return out; } catch (e) { conn.exec('ROLLBACK'); throw e; } },
  };
  const { default: app, sha256Hex } = await worker;
  const env = { DB, ALLOWED_KEYS: await sha256Hex(key) };
  const request = async (p) => { const r = await app.fetch(new Request('https://example.com' + p, { headers: { authorization: 'Bearer ' + key } }), env); return { status: r.status, ...(await r.json()) }; };
  return { conn, DB, env, request };
}
const setMode = (conn, mode) => conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (?,?,?,?,?)').run(1, 1, 'tony', 'fixture', JSON.stringify({ mode }));
const snapshot = (conn, s) => conn.prepare('UPDATE bot_state SET snapshot = ? WHERE id = 1').run(JSON.stringify(s));
function addTrade(conn, id, sym, pnl, at, side = 'long') {
  const cid = `nc-${id}-1-${sym}-${at}`;
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, sym, id, 1, side, 'day', 1, 100, 90, 120, at, at, 'closed', 'fixture', '{}');
  const open = side === 'long' ? 'buy' : 'sell', close = side === 'long' ? 'sell' : 'buy';
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('o' + cid, cid, at, 1, 100, open);
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('c' + cid, cid, at + 60000, 1, side === 'long' ? 100 + pnl : 100 - pnl, close);
}
const spyBroker = (prev, close, day) => ({ bars: async () => ({ SPY: [[Date.parse(`${'2026-11-27'}T05:00:00Z`), 1, 1, 1, prev, 1], [Date.parse(`${day}T05:00:00Z`), 1, 1, 1, close, 1]] }) });
const read = (conn, day) => { const r = conn.prepare('SELECT body FROM bot_briefs WHERE day = ?').get(day); return r ? JSON.parse(r.body) : null; };

test('numbers wait for the close + 20 and come from code: P&L, SPY, trades, best and worst, risk used, changes', async (t) => {
  const { briefTick } = await brief;
  const { conn, env } = await fixture(t);
  setMode(conn, 'paper');
  snapshot(conn, { date: MON, equity: 5084.2, dayPnl: 84.2, deployed: 0, deployedPeak: 1940 });
  addTrade(conn, 'orb', 'AMD', 31.8, ny(MON, '09:47'));
  addTrade(conn, 'orb', 'NVDA', -12.5, ny(MON, '11:00'));
  addTrade(conn, 'vwap', 'XOM', 12.4, ny(MON, '10:12'), 'short');
  addTrade(conn, 'orb', 'MU', 50, ny(TUE, '10:00'));   // another day: not counted
  conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, strategy, version, why) VALUES (?,?,?,?,?,?,?)").run('stage-gap-fade-1-killed-' + ny(MON, '16:05'), ny(MON, '16:05'), MON, 'stage', 'gap-fade', 1, 'Killed: best case 38% won');
  conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, strategy, version, why) VALUES (?,?,?,?,?,?,?)").run('conviction-orb-1-' + MON, ny(MON, '16:05'), MON, 'stage', 'orb', 1, 'Conviction 0.10 → 0.30');
  const opts = { broker: spyBroker(600, 602.46, MON) };
  assert.equal(await briefTick(env, ny(MON, '16:19'), opts), null);
  assert.equal(read(conn, MON), null);
  assert.equal(await briefTick(env, ny(MON, '16:20'), opts), 'numbers');
  const b = read(conn, MON);
  assert.equal(b.pnl, 84.2); assert.equal(b.pnlPct, 1.68); assert.equal(b.spyPct, 0.41); assert.equal(b.vsSpy, 1.27);
  assert.equal(b.trades, 3); assert.equal(b.wins, 2); assert.equal(b.pf, 3.54);
  assert.equal(b.best.symbol, 'AMD'); assert.equal(b.worst.symbol, 'NVDA');
  assert.equal(b.deployedPeak, 1940); assert.equal(b.riskUsedPct, 64.67);
  assert.deepEqual(b.changes, [{ id: 'gap-fade', stage: 'killed', why: 'Killed: best case 38% won' }]);   // conviction updates are not changes
  assert.deepEqual(b.perStrategy.map((s) => [s.id, s.trades, s.pnl]).sort(), [['orb', 2, 19.3], ['vwap', 1, 12.4]]);
  assert.equal(b.ready, false);
  assert.match(b.headline, /^Up \$84\.20 \(\+1\.68%\) vs SPY \+0\.41% · 3 trades closed, 2 won \(\+\$31\.70\) · held positions \+\$52\.50\.$/);
  assert.equal(b.closedPnl, 31.7); assert.equal(b.heldPnl, 52.5);   // what the Journal shows, and the rest of the account's day
  assert.equal(await briefTick(env, ny(MON, '16:21'), opts), null);   // waiting for Claude: no write
});

test('Claude\'s post-close run merges in and makes it ready; a failed or missing run gives the template at 17:15', async (t) => {
  const { briefTick } = await brief;
  const { conn, env } = await fixture(t);
  setMode(conn, 'paper');
  snapshot(conn, { date: MON, equity: 5000, dayPnl: 0 });
  const opts = { broker: spyBroker(600, 600, MON) };
  await briefTick(env, ny(MON, '16:20'), opts);
  conn.prepare("INSERT INTO lab_runs (id, session, day, model, started, ended, outcome, summary, results) VALUES (?,?,?,?,?,?,?,?,?)")
    .run('r1', 'postclose', MON, 'claude_code/sonnet', ny(MON, '16:25'), ny(MON, '16:31'), 'ok', 'Semis lead; CPI tomorrow, half size until 10:00.',
      JSON.stringify([{ id: 'orb2', name: 'Semis ORB v2', pass: true }, { id: 'bad', pass: false }, { retire: 'gap-fade', why: 'no edge' }]));
  const at = (stage) => conn.prepare('SELECT COUNT(DISTINCT id) AS n FROM strategies WHERE stage = ?').get(stage).n, seeded = { paper: at('paper'), shadow: at('shadow') };   // the migrations' own
  for (const [id, stage] of [['p1', 'paper'], ['p2', 'paper'], ['s1', 'shadow'], ['x1', 'retired']]) conn.prepare("INSERT INTO strategies (id, version, hash, name, spec, gate, edits, stage, created, updated) VALUES (?, 1, 'h', ?, '{}', '{}', '[]', ?, 1, 1)").run(id, id, stage);
  assert.equal(await briefTick(env, ny(MON, '16:32'), opts), 'ready');
  const b = read(conn, MON);
  assert.deepEqual(b.stages, { paper: seeded.paper + 2, shadow: seeded.shadow + 1 });   // the lineup beside the day's changes (2026-12-30)
  assert.equal(b.ready, true); assert.equal(b.claude, true);
  assert.equal(b.commentary, 'Semis lead; CPI tomorrow, half size until 10:00.');
  assert.deepEqual(b.lineup, [{ id: 'orb2', name: 'Semis ORB v2' }]);
  assert.deepEqual(b.retired, [{ id: 'gap-fade', why: 'no edge' }]);
  assert.equal(await briefTick(env, ny(MON, '16:40'), opts), null);   // ready: nothing more

  const two = await fixture(t);
  setMode(two.conn, 'paper');
  await briefTick(two.env, ny(TUE, '16:20'), opts);
  two.conn.prepare("INSERT INTO lab_runs (id, session, day, started, ended, outcome, summary) VALUES (?,?,?,?,?,?,?)").run('r2', 'postclose', TUE, 1, ny(TUE, '16:26'), 'failed', 'Strategist did not run: ORCA is not answering');
  assert.equal(await briefTick(two.env, ny(TUE, '17:14'), opts), null);   // a failed run waits for the deadline too
  assert.equal(await briefTick(two.env, ny(TUE, '17:15'), opts), 'ready');
  const f = read(two.conn, TUE);
  assert.equal(f.claude, false);
  assert.match(f.commentary, /^Strategist did not run \(ORCA is not answering\)\./);

  const three = await fixture(t);
  setMode(three.conn, 'shadow');   // a stored shadow mode (retired 2026-12-03) reads as off
  assert.equal(await briefTick(three.env, ny(TUE, '17:20'), opts), 'ready');   // past the deadline at once: numbers and template together
  const s = read(three.conn, TUE);
  assert.equal(s.pnl, null); assert.equal(s.mode, 'off');
  assert.equal(s.headline, 'Helios was off today.');
  assert.match(s.commentary, /no post-close run reached the bot/);
});

test('a half day writes at 13:20; Friday carries the week; GET /briefs lists the history', async (t) => {
  const { briefTick, lastOfWeek, rollup } = await brief;
  assert.equal(lastOfWeek(FRI), true); assert.equal(lastOfWeek(TUE), false);
  assert.equal(lastOfWeek('2026-12-24'), true);   // Christmas Friday closed: Thursday ends the week
  const { conn, env, request } = await fixture(t);
  setMode(conn, 'paper');
  const opts = { broker: spyBroker(600, 600, HALF) };
  assert.equal(await briefTick(env, ny(HALF, '13:19'), opts), null);
  assert.equal(await briefTick(env, ny(HALF, '13:20'), opts), 'numbers');
  for (const [day, pnl, trades, wins, gw, gl] of [[MON, 40, 2, 1, 50, 10], [TUE, -20, 1, 0, 0, 20]]) {
    conn.prepare('INSERT INTO bot_briefs (day, at, body) VALUES (?,?,?)').run(day, 1, JSON.stringify({ day, pnl, trades, wins, grossWin: gw, grossLoss: gl, ready: true, headline: 'h ' + day,
      best: { symbol: 'AMD', pnl: 50 }, worst: { symbol: 'NVDA', pnl: -20 }, perStrategy: [{ id: 'orb', trades, wins, pnl }] }));
  }
  snapshot(conn, { date: FRI, dayPnl: 10 });
  addTrade(conn, 'orb', 'AMD', 10, ny(FRI, '10:00'));
  await briefTick(env, ny(FRI, '17:15'), { broker: spyBroker(600, 600, FRI) });
  const w = read(conn, FRI).week;
  assert.equal(w.from, MON); assert.equal(w.to, FRI); assert.equal(w.days, 3);
  assert.equal(w.pnl, 30); assert.equal(w.trades, 4); assert.equal(w.wins, 2); assert.equal(w.pf, 2);
  assert.equal(w.best.pnl, 50); assert.equal(w.worst.pnl, -20);
  assert.deepEqual(w.perStrategy, [{ id: 'orb', trades: 4, wins: 2, pnl: 30 }]);
  assert.equal(rollup([]).winRate, null);
  const list = await request('/briefs?limit=10');
  assert.equal(list.status, 200);
  assert.deepEqual(list.briefs.map((x) => x.day), [FRI, TUE, MON, HALF]);
  assert.equal(list.briefs[0].week, true);
  assert.equal((await request('/brief/' + FRI)).brief.week.trades, 4);
});

test('the snapshot keeps the day\'s deployed peak and resets it on a new day', async () => {
  const { deployedOf } = await import('../workers3/quant-bot/lib/reconcile.js');
  const book = (usd) => ({ positions: usd ? [{ sym: 'AMD', side: 'long', qty: 1, price: usd }] : [], pending: [] });
  assert.deepEqual(deployedOf(book(500), { date: MON, deployedPeak: 900 }, MON), { deployed: 500, deployedPeak: 900 });
  assert.deepEqual(deployedOf(book(1200), { date: MON, deployedPeak: 900 }, MON), { deployed: 1200, deployedPeak: 1200 });
  assert.deepEqual(deployedOf(book(0), { date: MON, deployedPeak: 900 }, TUE), { deployed: 0, deployedPeak: 0 });
});

test('outbox: the first flush only learns; then new moves, changes, guards, runs and a ready brief go in one request', async (t) => {
  const { flushOutbox } = await import('../workers3/quant-bot/lib/outbox.js');
  const { conn, env } = await fixture(t);
  const ev = (k, kind, extra = {}) => conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, symbol, side, qty, price, strategy, why) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(k, ny(MON, '10:00'), MON, kind, extra.symbol ?? null, extra.side ?? null, extra.qty ?? null, extra.price ?? null, extra.strategy ?? null, extra.why || 'why ' + k);
  ev('old', 'entry', { symbol: 'AMD', side: 'long', qty: 6, price: 162.4 });
  const sent = [];
  const fetchFn = async (url, init) => { sent.push({ url, init, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true, fired: [{}] }), { status: 200 }); };
  env.CORTEX_SECRET = 's3cret';
  assert.deepEqual(await flushOutbox(env, ny(MON, '10:01'), { fetchFn }), { learned: true });
  assert.equal(sent.length, 0);   // the old entry never alerts
  assert.deepEqual(await flushOutbox(env, ny(MON, '10:02'), { fetchFn }), { sent: 0, items: 0 });
  ev('e1', 'entry', { symbol: 'NVDA', side: 'short', qty: 5, price: 168.6, why: 'Rejected at VWAP' });
  ev('e2', 'exit', { symbol: 'NVDA', side: 'short', qty: 5, price: 166.1 });
  ev('s1', 'shadow', { symbol: 'MSFT' });
  ev('conviction-orb-1-x', 'stage', { strategy: 'orb' });
  ev('stage-gap-fade-1-killed-9', 'stage', { strategy: 'gap-fade', why: 'Killed: 38%' });
  ev('kill-1', 'guard', { why: 'Tony pressed the kill switch' });
  conn.prepare("INSERT INTO lab_runs (id, session, day, started, ended, outcome, summary, results) VALUES (?,?,?,?,?,?,?,?)").run('r1', 'postclose', MON, 1, ny(MON, '16:31'), 'ok', 's', JSON.stringify([{ pass: true }, { pass: false }, { retire: 'x' }]));
  conn.prepare('INSERT INTO bot_briefs (day, at, body) VALUES (?,?,?)').run(MON, 1, JSON.stringify({ day: MON, ready: true, readyAt: ny(MON, '16:32'), headline: 'Up $84.20' }));
  conn.prepare('INSERT INTO bot_briefs (day, at, body) VALUES (?,?,?)').run(TUE, 1, JSON.stringify({ day: TUE, ready: false, headline: 'not yet' }));
  const out = await flushOutbox(env, ny(MON, '16:33'), { fetchFn });
  assert.deepEqual(out, { sent: 1, items: 6 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://quant-api.av1-2.workers.dev/alerts/cortex');
  assert.equal(sent[0].init.headers['x-cortex-secret'], 's3cret');
  const items = sent[0].body.items;
  assert.deepEqual(items.map((i) => [i.type, i.title]), [
    ['trades', 'Helios: Short 5 NVDA at 168.60'], ['trades', 'Helios: Cover 5 NVDA at 166.10'],
    ['stopped', 'Helios: gap-fade stopped (killed)'], ['guards', 'Helios: kill switch pressed'],
    ['research', 'Helios research ready'], ['brief', 'Helios brief ready']]);
  assert.match(items[0].route, /^cortex:today:2026-11-30:\d+$/);
  assert.equal(items[0].body, 'Rejected at VWAP');
  assert.equal(items[4].body, 'After the close: 1 passed, 1 refused, 1 retired.');
  assert.equal(items[5].route, 'cortex:brief:' + MON);
  assert.deepEqual(await flushOutbox(env, ny(MON, '16:34'), { fetchFn }), { sent: 0, items: 0 });   // nothing twice
  assert.equal(sent.length, 1);
});

test('outbox D9b: overnight trades, trailed stops, promotions, stopped strategies and Tony\'s finished ideas have their own types', async (t) => {
  const { flushOutbox, eventItem, offHours } = await import('../workers3/quant-bot/lib/outbox.js');
  assert.equal(offHours(ny(MON, '10:00')), false);
  assert.equal(offHours(ny(MON, '09:29')), true);
  assert.equal(offHours(ny(MON, '16:00')), true);
  assert.equal(offHours(ny(MON, '02:00')), true);
  const e = (kind, extra) => eventItem({ id: 1, ts: ny(MON, '10:00'), kind, ...extra });
  assert.deepEqual([e('entry', { side: 'long', qty: 3, symbol: 'AMD', price: 160 }).type, eventItem({ id: 2, ts: ny(MON, '18:30'), kind: 'entry', side: 'long', qty: 3, symbol: 'AMD', price: 160 }).type], ['trades', 'overnight']);
  assert.equal(eventItem({ id: 2, ts: ny(MON, '18:30'), kind: 'exit', side: 'long', qty: 3, symbol: 'AMD', price: 161 }).title, 'Helios (outside hours): Sell 3 AMD at 161.00');
  const tr = e('stop-move', { event_key: 'trail-c1-163.40', symbol: 'AMD', side: 'long', price: 163.4, why: 'Stop trailed to $163.40 (the trailing stop), from $160.00' });
  assert.deepEqual([tr.type, tr.title, tr.route.startsWith('cortex:today:')], ['trail', 'Helios: AMD stop raised to 163.40', true]);
  assert.equal(e('stop-move', { event_key: 'trail-c2-99.00', symbol: 'TSM', side: 'short', price: 99 }).title, 'Helios: TSM stop lowered to 99');
  assert.equal(e('stop-move', { event_key: 'protect-o9', symbol: 'AMD' }).type, 'guards');   // a replaced missing stop: a guard
  assert.deepEqual([e('stop-move', { event_key: 'partial-o9', symbol: 'TSLA' }).type, e('stop-move', { event_key: 'partial-o9', symbol: 'TSLA' }).title], ['guards', 'Helios: TSLA partly filled, stop placed']);
  assert.deepEqual([e('stage', { event_key: 'stage-orb-2-paper-9', strategy: 'orb' }).type, e('stage', { event_key: 'stage-orb-2-paper-9', strategy: 'orb' }).title], ['promote', 'Helios: orb promoted to paper']);
  assert.equal(e('stage', { event_key: 'stage-orb-2-active-9', strategy: 'orb' }).title, 'Helios: orb kept after its trial');
  assert.deepEqual([e('stage', { event_key: 'stage-orb-2-retired-9', strategy: 'orb' }).type, e('stage', { event_key: 'stage-orb-2-paused-9', strategy: 'orb' }).type], ['stopped', 'changes']);
  // Tony's idea, finished on the Desk: one item, once.
  const { conn, env } = await fixture(t);
  env.CORTEX_SECRET = 's';
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body).items); return new Response('{"ok":true,"fired":[{}]}', { status: 200 }); };
  await flushOutbox(env, ny(MON, '10:00'), { fetchFn });   // learn
  const task = (id, status, finished, source = 'tony') => conn.prepare("INSERT INTO desk_tasks (id, agent, kind, subject, source, status, created, finished, result) VALUES (?, 'scout', 'idea', ?, ?, ?, ?, ?, ?)")
    .run(id, 'Fade the CPI spike in TLT', source, status, ny(MON, '09:00'), finished, status === 'done' ? 'kept 1 of 3 variants' : null);
  task('idea:1', 'done', ny(MON, '10:05'));
  task('idea:2', 'running', null);
  task('idea:3', 'done', ny(MON, '10:05'), 'self');   // Scout's own idea: not Tony's news
  assert.deepEqual(await flushOutbox(env, ny(MON, '10:06'), { fetchFn }), { sent: 1, items: 1 });
  assert.deepEqual(sent[0].map((i) => [i.type, i.title, i.body, i.route]), [['idea', 'Helios: your idea was tested', 'Fade the CPI spike in TLT: kept 1 of 3 variants', 'cortex:board']]);
  assert.deepEqual(await flushOutbox(env, ny(MON, '10:07'), { fetchFn }), { sent: 0, items: 0 });   // once
  conn.prepare("UPDATE desk_tasks SET status = 'failed', finished = ? WHERE id = 'idea:2'").run(ny(MON, '10:08'));
  await flushOutbox(env, ny(MON, '10:09'), { fetchFn });
  assert.equal(sent[1][0].title, 'Helios: your idea could not be tested');
});

test('outbox: a 5xx, a network error or a secret mismatch keeps the cursor (tried again), a 400 moves on; no secret = nothing sent', async (t) => {
  const { flushOutbox } = await import('../workers3/quant-bot/lib/outbox.js');
  const { conn, env } = await fixture(t);
  await flushOutbox(env, 1);   // learn the empty journal
  conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?,?,?,?,?)').run('g1', ny(MON, '11:00'), MON, 'guard', 'three broker errors');
  assert.match((await flushOutbox(env, 2)).skipped, /CORTEX_SECRET/);   // no secret: nothing read, the cursor stays (audit 2026-12-22 finding 18)
  env.CORTEX_SECRET = 'x';
  conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?,?,?,?,?)').run('g2', ny(MON, '11:05'), MON, 'guard', 'drawdown');
  let calls = 0;
  const down = async () => { calls++; return new Response('{}', { status: 503 }); };
  assert.equal((await flushOutbox(env, 3, { fetchFn: down })).error, 'quant-api 503');
  assert.equal((await flushOutbox(env, 4, { fetchFn: async () => { throw new Error('offline'); } })).error, 'offline');
  const seen = [];
  const ok = async (u, init) => { seen.push(JSON.parse(init.body).items.map((i) => i.body)); return new Response('{"ok":true,"fired":[]}', { status: 200 }); };
  await flushOutbox(env, 5, { fetchFn: ok });
  assert.deepEqual(seen, [['three broker errors', 'drawdown']]);   // the alert held while the secret was missing, and the outage's, each once
  conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?,?,?,?,?)').run('g3', ny(MON, '11:10'), MON, 'guard', 'stale');
  assert.equal((await flushOutbox(env, 6, { fetchFn: async () => new Response('{"ok":false,"error":"bad secret"}', { status: 401 }) })).error, 'quant-api 401');
  await flushOutbox(env, 7, { fetchFn: ok });
  assert.deepEqual(seen, [['three broker errors', 'drawdown'], ['stale']]);   // the two secrets matched again: the batch goes out
  conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?,?,?,?,?)').run('g4', ny(MON, '11:15'), MON, 'guard', 'malformed');
  assert.match((await flushOutbox(env, 8, { fetchFn: async () => new Response('{"ok":false,"error":"bad item"}', { status: 400 }) })).error, /400: bad item/);
  await flushOutbox(env, 9, { fetchFn: ok });
  assert.equal(seen.length, 2);   // a 400 batch is not resent
  assert.equal(calls, 1);
  assert.equal(JSON.parse(conn.prepare("SELECT v FROM bot_meta WHERE k = 'outbox:failed'").get().v)[0].status, 400, 'a refused batch is kept for Tony to see');
  // Finding 18: a rate limit keeps the cursor and honors Retry-After; the next allowed tick delivers it, once.
  conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?,?,?,?,?)').run('g5', ny(MON, '11:20'), MON, 'guard', 'rate limited');
  const limited = await flushOutbox(env, 10, { fetchFn: async () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } }) });
  assert.equal(limited.error, 'quant-api 429');
  let early = 0;
  assert.match((await flushOutbox(env, 60_000, { fetchFn: async () => { early++; return new Response('{}', { status: 200 }); } })).skipped, /rate limited/);
  assert.equal(early, 0, 'no call inside the Retry-After');
  await flushOutbox(env, 200_000, { fetchFn: ok });
  assert.deepEqual(seen[2], ['rate limited']);
  await flushOutbox(env, 260_000, { fetchFn: ok });
  assert.equal(seen.length, 3, 'delivered exactly once');
});

test('outbox review: shadow verdict stages read right, Tony\'s settings saves stay quiet, a late run is announced once, a broken brief never blocks', async (t) => {
  const { flushOutbox, stageOf } = await import('../workers3/quant-bot/lib/outbox.js');
  assert.equal(stageOf('stage-semis-orb-3-shadowpass-2026-11-26'), 'shadowpass');
  assert.equal(stageOf('stage-semis-orb-3-killed-1795700000000'), 'killed');
  assert.equal(stageOf('nope'), 'changed');
  const { conn, env } = await fixture(t);
  env.CORTEX_SECRET = 'x';
  await flushOutbox(env, 1);
  const seen = [];
  const ok = async (u, init) => { seen.push(JSON.parse(init.body).items.map((i) => i.title)); return new Response('{"ok":true,"fired":[]}', { status: 200 }); };
  const ev = (k, kind, extra = {}) => conn.prepare('INSERT INTO bot_events (event_key, ts, day, kind, strategy, why) VALUES (?,?,?,?,?,?)').run(k, ny(MON, '16:05'), MON, kind, extra.strategy ?? null, 'w');
  ev('stage-s1-3-shadowpass-' + MON, 'stage', { strategy: 's1' });
  ev('settings-12', 'edit');
  const run = (id, ended) => conn.prepare("INSERT INTO lab_runs (id, session, day, started, ended, outcome, summary, results) VALUES (?,?,?,?,?,?,?,?)").run(id, 'now', MON, 1, ended, 'no-edge', 's', '[]');
  run('late-b', ny(MON, '12:00'));
  conn.prepare('INSERT INTO bot_briefs (day, at, body) VALUES (?,?,?)').run('2026-11-27', 1, '{broken');
  conn.prepare('INSERT INTO bot_briefs (day, at, body) VALUES (?,?,?)').run(MON, 1, JSON.stringify({ day: MON, ready: true, headline: 'h' }));
  await flushOutbox(env, 2, { fetchFn: ok });
  assert.deepEqual(seen[0], ['Helios: s1 → shadowpass', 'Helios research ready', 'Helios brief ready']);   // no "edited" for settings-12
  run('late-a', ny(MON, '11:00'));   // posted after, but its PC clock says it ended earlier
  await flushOutbox(env, 3, { fetchFn: ok });
  assert.deepEqual(seen[1], ['Helios research ready']);
  await flushOutbox(env, 4, { fetchFn: ok });
  assert.equal(seen.length, 2);   // each run once
  assert.equal(conn.prepare('SELECT brief_day FROM bot_outbox').get().brief_day, MON);   // past the broken row of the 27th
});

test('outbox: a failed run from an earlier day (closed late) makes no push; today\'s failure still does', async () => {
  const { runItem } = await import('../workers3/quant-bot/lib/outbox.js');
  const old = { id: 'run-2026-11-27-postclose-x', session: 'postclose', day: '2026-11-27', outcome: 'failed', summary: 'Strategist did not finish', ended: 1 };
  assert.equal(runItem(old, MON), null);
  assert.equal(runItem({ ...old, day: MON }, MON).title, 'Helios: strategist did not run');
  assert.equal(runItem({ ...old, outcome: 'ok', results: '[]' }, MON).title, 'Helios research ready');
  // Batch 11 E1h: each session names itself (was "Research now" for all but pre-market and post-close).
  const ok = { ...old, day: MON, outcome: 'ok', results: '[]' };
  assert.match(runItem({ ...ok, session: 'midday' }, MON).body, /^Midday:/);
  assert.match(runItem({ ...ok, session: 'invest' }, MON).body, /^Invest run:/);
  assert.match(runItem({ ...ok, session: 'now' }, MON).body, /^Research now:/);
  assert.match(runItem({ ...ok, session: 'odd' }, MON).body, /^Research run:/);
  // 2026-12-23: a refusal for the deflated Sharpe alone is named a near miss.
  const near = { pass: false, reasons: ['deflated Sharpe 0.24, under 0.5 for the variants tried'] }, bad = { pass: false, reasons: ['profit factor 0.9, under 1.2', 'deflated Sharpe 0.01'] };
  assert.equal(runItem({ ...ok, session: 'premarket', results: JSON.stringify([near, near]) }, MON).body, 'Before the open: 0 passed, 2 refused (all near misses: only the luck test failed).');
  assert.equal(runItem({ ...ok, session: 'premarket', results: JSON.stringify([near, bad]) }, MON).body, 'Before the open: 0 passed, 2 refused (1 near miss: only the luck test failed).');
  assert.equal(runItem({ ...ok, session: 'premarket', results: JSON.stringify([bad]) }, MON).body, 'Before the open: 0 passed, 1 refused.');
});

test('a post-close run that finishes after the 17:15 template (the PC opened late) fills the brief when it is read', async (t) => {
  const { briefTick } = await brief;
  const { conn, env, request } = await fixture(t);
  setMode(conn, 'paper');
  assert.equal(await briefTick(env, ny(TUE, '17:15'), { broker: spyBroker(600, 600, TUE) }), 'ready');
  assert.equal(read(conn, TUE).claude, false);
  assert.equal((await request('/brief/' + TUE)).brief.claude, false);   // nothing later yet: the template stays
  conn.prepare("INSERT INTO lab_runs (id, session, day, model, started, ended, outcome, summary, results) VALUES (?,?,?,?,?,?,?,?,?)")
    .run('late', 'postclose', TUE, 'claude_code/sonnet', ny(TUE, '20:40'), ny(TUE, '20:48'), 'ok', 'Late but here: two swings pass.', JSON.stringify([{ id: 'swing-a', name: 'Swing A', pass: true }]));
  const b = (await request('/brief/' + TUE)).brief;
  assert.equal(b.claude, true); assert.equal(b.late, true);
  assert.equal(b.commentary, 'Late but here: two swings pass.');
  assert.deepEqual(b.lineup, [{ id: 'swing-a', name: 'Swing A' }]);
  assert.equal(read(conn, TUE).claude, true);   // stored once, so the next read is plain
});

test('Tony 2026-12-07: a failed try followed by one that worked is said plainly (tries: failed, at, why, okAt)', async (t) => {
  const { briefTick, failedTries } = await brief;
  const { conn, env, DB } = await fixture(t);
  setMode(conn, 'paper');
  const opts = { broker: spyBroker(600, 600, MON) };
  await briefTick(env, ny(MON, '16:20'), opts);
  const ins = conn.prepare("INSERT INTO lab_runs (id, session, day, model, started, ended, outcome, summary, results) VALUES (?,?,?,?,?,?,?,?,?)");
  ins.run('f1', 'postclose', MON, 'claude_code/opus', ny(MON, '16:25'), ny(MON, '16:38'), 'failed', 'Strategist did not run: the strategist did not answer with the JSON proposal It tries again within 5 minutes (try 1 of 3).', '[]');
  ins.run('ok2', 'postclose', MON, 'claude_code/opus', ny(MON, '16:40'), ny(MON, '16:50'), 'no-edge', 'Nothing new passed the Gate today.', '[]');
  assert.equal(await briefTick(env, ny(MON, '16:51'), opts), 'ready');
  const b = read(conn, MON);
  assert.equal(b.claude, true);
  assert.deepEqual(b.tries, { failed: 1, at: ny(MON, '16:25'), why: 'the strategist did not answer with the JSON proposal', okAt: ny(MON, '16:50') });
  assert.equal(await failedTries(DB, TUE), null, 'a day with no failure has no tries');
});

// Tony 2026-12-31: "In the daily brief ensure profit locking shows in there/count towards the pNL." CVX as it happened on December 30.
const LOCK_DAY = '2026-12-30', END_DAY = '2027-01-05', CVX = 'nc-rs-momentum-swing-1-CVX-1';
const cvxLock = (day = LOCK_DAY, more = {}) => ({ n: 1, from: ny(day, '09:30'), at: ny(day, '09:34'), qty: 4, avg: 207.22, sold: 214.01, soldAt: ny(day, '09:33'), bought: 213.915, back: 4, banked: 27.16, cost: -0.38, result: 'locked', ...more });
function addLocked(conn, { status = 'held', locks = [cvxLock()], fills }) {
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,opened,status,why,spec,order_body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(CVX, 'CVX', 'rs-momentum-swing', 1, 'long', 'swing', 4, 210.37, 199.24, 226.4, 1, 1, ny('2026-12-23', '09:32'), status, 'fixture', '{}', JSON.stringify({ locks }));
  fills.forEach(([day, hhmm, side, qty, price], i) => conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('cvx' + i, CVX, ny(day, hhmm), qty, price, side));
}
const IN = ['2026-12-23', '09:32', 'buy', 4, 207.22], SOLD = [LOCK_DAY, '09:32', 'sell', 4, 214.01], BACK = [[LOCK_DAY, '09:33', 'buy', 3, 213.9], [LOCK_DAY, '09:33', 'buy', 1, 213.96]];

test('a profit locked in counts on its own day: shown, realized, and never added on top of the account\'s move', async (t) => {
  const { briefTick } = await brief;
  const { conn, env, request } = await fixture(t);
  setMode(conn, 'paper');
  addLocked(conn, { fills: [IN, SOLD, ...BACK] });
  snapshot(conn, { date: LOCK_DAY, equity: 4983.66, dayPnl: -7.66 });
  assert.equal(await briefTick(env, ny(LOCK_DAY, '16:20'), { broker: spyBroker(600, 600, LOCK_DAY) }), 'numbers');
  const b = read(conn, LOCK_DAY);
  assert.deepEqual([b.pnl, b.closedPnl, b.lockedPnl, b.realizedPnl, b.heldPnl], [-7.66, 0, 27.16, 27.16, -34.82]);
  assert.deepEqual(b.locked.map((l) => [l.symbol, l.strategy, l.qty, l.sold, l.banked]), [['CVX', 'rs-momentum-swing', 4, 214.01, 27.16]]);
  assert.deepEqual([b.trades, b.wins, b.winRate, b.pf, b.best], [0, 0, null, null, null], 'an open trade is not a win yet');
  assert.deepEqual(b.perStrategy.filter((s) => s.locked), [{ id: 'rs-momentum-swing', trades: 0, wins: 0, pnl: 27.16, locked: 1 }]);
  assert.match(b.headline, /^Down \$7\.66 \(-0\.15%\).* · no trades closed · \+\$27\.16 locked in on CVX · held positions -\$34\.82\.$/);

  // A brief stored before briefs counted locks reads the same, and the stored one is left as it was.
  const { locked, lockedPnl, closedLocked, realizedPnl, ...old } = b;
  const stored = JSON.stringify({ ...old, perStrategy: [{ id: 'rs-momentum-swing', trades: 0, wins: 0, pnl: 0, stage: 'paper' }], closedPnl: 0, heldPnl: -7.66, headline: 'Down $7.66 · no trades closed · held positions -$7.66.', commentary: 'Written by Claude.', claude: true, ready: true });
  conn.prepare('UPDATE bot_briefs SET body = ? WHERE day = ?').run(stored, LOCK_DAY);
  const r = (await request('/brief/' + LOCK_DAY)).brief;
  assert.deepEqual([r.pnl, r.closedPnl, r.lockedPnl, r.realizedPnl, r.heldPnl, r.headline, r.commentary], [-7.66, 0, 27.16, 27.16, -34.82, b.headline, 'Written by Claude.']);
  assert.deepEqual(r.perStrategy, [{ id: 'rs-momentum-swing', trades: 0, wins: 0, pnl: 27.16, stage: 'paper', locked: 1 }]);
  assert.equal(conn.prepare('SELECT body FROM bot_briefs WHERE day = ?').get(LOCK_DAY).body, stored);
});

test('the day the trade closes counts only what came after its lock; the week adds up once', async (t) => {
  const { briefTick, rollup, withLocks } = await brief;
  const { conn, env, DB } = await fixture(t);
  setMode(conn, 'paper');
  addLocked(conn, { status: 'closed', fills: [IN, SOLD, ...BACK, [END_DAY, '11:00', 'sell', 4, 226.4]] });
  addTrade(conn, 'orb', 'AMD', -10, ny(END_DAY, '10:00'));
  snapshot(conn, { date: END_DAY, equity: 5030, dayPnl: 41 });
  await briefTick(env, ny(END_DAY, '16:20'), { broker: spyBroker(600, 600, END_DAY) });
  const b = read(conn, END_DAY);
  assert.deepEqual([b.closedPnl, b.lockedPnl, b.realizedPnl, b.heldPnl], [39.94, 0, 39.94, 1.06], '77.10 less the 27.16 of December 30, less the 10 lost');
  assert.deepEqual([b.trades, b.wins, b.grossWin, b.grossLoss, b.best.pnl], [2, 1, 77.1, 10, 77.1], 'the record is about the whole trade');
  assert.deepEqual(b.lockedBefore, [{ symbol: 'CVX', strategy: 'rs-momentum-swing', banked: 27.16 }]);
  assert.deepEqual(b.perStrategy.map((s) => [s.id, s.trades, s.pnl]).sort(), [['orb', 1, -10], ['rs-momentum-swing', 1, 49.94]]);
  assert.match(b.headline, /2 trades closed, 1 won \(\+\$39\.94 today, \+\$27\.16 locked in before\) · held positions \+\$1\.06\.$/);
  // December 30, read once the trade is over: still that day's 27.16. The two days make the trade's 77.10.
  const lockDay = await withLocks(DB, { day: LOCK_DAY, mode: 'paper', pnl: -7.66, pnlPct: -0.15, trades: 0, wins: 0, grossWin: 0, grossLoss: 0, perStrategy: [], headline: 'h' });
  assert.deepEqual([lockDay.realizedPnl, lockDay.heldPnl], [27.16, -34.82]);
  const w = rollup([lockDay, b]);
  assert.deepEqual([w.pnl, w.locks, w.lockedPnl, w.trades], [33.34, 1, 27.16, 2]);
  assert.deepEqual(w.perStrategy.find((s) => s.id === 'rs-momentum-swing'), { id: 'rs-momentum-swing', trades: 1, wins: 1, pnl: 77.1, locked: 1 });
});

test('locked in and closed the same day, sold and not bought back, or no lock at all', async (t) => {
  const { dayLocks, countLocks, splitPnl, dayTrades, tally } = await brief, D0 = Date.parse(LOCK_DAY + 'T00:00:00-05:00');
  const split = async (DB) => { const tr = await dayTrades(DB, D0, D0 + 86400000); return splitPnl(countLocks({ pnl: 60, ...tally(tr), perStrategy: [] }, await dayLocks(DB, D0, D0 + 86400000))); };
  const same = await fixture(t); addLocked(same.conn, { status: 'closed', fills: [IN, SOLD, ...BACK, [LOCK_DAY, '15:00', 'sell', 4, 226.4]] });
  assert.deepEqual(await split(same.DB), { closedPnl: 49.94, heldPnl: -17.1, realizedPnl: 77.1 });
  const sold = await fixture(t); addLocked(sold.conn, { status: 'closed', locks: [cvxLock(LOCK_DAY, { bought: null, back: 0, result: 'sold' })], fills: [IN, SOLD] });
  assert.deepEqual(await split(sold.DB), { closedPnl: 0, heldPnl: 32.84, realizedPnl: 27.16 });
  const none = await fixture(t); addTrade(none.conn, 'orb', 'AMD', 10, ny(LOCK_DAY, '10:00'));
  assert.deepEqual(await split(none.DB), { closedPnl: 10, heldPnl: 50, realizedPnl: 10 });
});

test('a desk\'s Today counts its locks the same way', async () => {
  const { deskNumbers } = await import('../workers3/quant-bot/lib/desk.js');
  const strategies = [{ id: 's', stage: 'paper', spec: JSON.stringify({ horizon: 'swing', side: 'long' }) }], L = (banked) => ({ strategy: 's', banked });
  const swing = (trades, locks) => { const d = deskNumbers(strategies, {}, trades, locks).find((x) => x.id === 'swing'); return [d.trades, d.pnl, d.locked]; };
  assert.deepEqual(swing([], { locked: [L(27.16)], closed: [] }), [0, 27.16, 1]);
  assert.deepEqual(swing([{ strategy: 's', pnl: 77.1 }], { locked: [], closed: [L(27.16)] }), [1, 49.94, undefined]);
  assert.deepEqual(swing([{ strategy: 's', pnl: 5 }]), [1, 5, undefined]);
});

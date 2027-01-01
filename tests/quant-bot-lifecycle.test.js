// Helios N5 (A1-Priv docs/TradeHub/quant/n4-05.md): strategy lifecycle and the learning loop, against the
// real quant-bot schema in SQLite (the D1 stand-in of quant-bot-state.test.js).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const worker = import('../workers3/quant-bot/worker.js');
const life = import('../workers3/quant-bot/lib/lifecycle.js');
const key = 'orca_sk_fixture_n5_life';
const FRI = '2026-11-27', MON = '2026-11-30';
const ny = (day, hhmm) => Date.parse(`${day}T${hhmm}:00-05:00`);

async function fixture(t, { trials = false } = {}) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  if (!trials) conn.exec("DELETE FROM strategies WHERE json_extract(spec, '$.record') IS NOT NULL; DELETE FROM strategy_life WHERE NOT EXISTS (SELECT 1 FROM strategies s WHERE s.id = strategy_life.id)");   // the shadow trials (migration 0035) have their own test
  function bind(sql, ...args) {
    const query = conn.prepare(sql);
    return { bind: (...values) => bind(sql, ...values), first: async () => query.get(...args), all: async () => ({ results: query.all(...args) }), run: async () => ({ meta: query.run(...args) }) };
  }
  const DB = {
    prepare: bind,
    batch: async (statements) => {
      conn.exec('BEGIN');
      try { const out = []; for (const s of statements) out.push(await s.run()); conn.exec('COMMIT'); return out; } catch (e) { conn.exec('ROLLBACK'); throw e; }
    },
  };
  const { default: app, sha256Hex } = await worker;
  const env = { DB, ALLOWED_KEYS: await sha256Hex(key) };
  const request = async (p, { method = 'GET', body } = {}) => {
    const r = await app.fetch(new Request('https://example.com' + p, { method, headers: { authorization: 'Bearer ' + key }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: r.status, ...(await r.json()) };
  };
  return { conn, DB, env, request };
}

function spec(id, version = 1, extra = {}) {
  return { v: 2, id, version, name: id, thesis: 'fixture', horizon: 'day', timeframe: '5m', side: 'long', maxPositions: 2,
    universe: { symbols: ['AMD'] }, entry: { all: [{ ind: 'close', op: '>', than: { ind: 'vwap' } }] },
    exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1 },
    window: { start: '09:35', end: '15:30' }, flattenBy: null, earningsBlackout: true, from: 'max', to: FRI, rebalance: 'none',
    costs: { slippageCents: 1, fees: 'webull' }, benchmark: 'SPY', ...extra };
}
function addStrategy(conn, id, { version = 1, stage = 'gated', at = 1, report = { expectancyR: 0.3, trades: 80 }, extra = {} } = {}) {
  const s = spec(id, version, extra);
  conn.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, version, 'h-' + id + version, id, stage, JSON.stringify(s), '{"pass":true}', '[]', JSON.stringify(report), at, at);
}
/** The bot evaluated every 15-minute checkpoint of `day` (lib/lifecycle.js sessionCovered). */
const cover = (conn, day, slots = 26) => { for (let i = 0; i < slots; i++) conn.prepare('INSERT OR IGNORE INTO bot_session_slots (day, slot) VALUES (?, ?)').run(day, i); };
const stageOf = (conn, id, version = 1) => conn.prepare('SELECT stage FROM strategies WHERE id = ? AND version = ?').get(id, version).stage;
/** One closed paper trade: risk $10 a share x 1 share, P&L `pnl`. */
function addTrade(conn, id, n, pnl, { version = 1, at = ny(FRI, '10:00') } = {}) {
  const cid = `nc-${id}-${version}-AMD-${at + n}`;
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, 'AMD', id, version, 'long', 'day', 1, 100, 90, 120, at + n, at + n, 'closed', 'fixture', '{}');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('f-o-' + cid, cid, at + n, 1, 100, 'buy');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('f-c-' + cid, cid, at + n + 1, 1, 100 + pnl, 'sell');
}

/** A shadow record the PC wrote (shadow_open totals): `pf` profit factor over `trades` closed trades in `days` sessions. */
function earn(conn, id, { version = 1, trades = 25, wins = 14, pf = 1.6, days = 12, activeDays = Math.min(days, trades), noise = 0.5 } = {}) {
  const gl = 100, gw = pf * gl, n = activeDays;
  // daily results of mean (gw - gl) / n and a spread of `noise` times that mean: the day counts the luck check reads
  const mean = (gw - gl) / n, summary = JSON.stringify({ activeDays: n, daySq: n * mean * mean + (n - 1) * (noise * mean) ** 2 });
  conn.prepare('INSERT INTO shadow_open (id, version, at, live, body, days, trades, wins, gross_win, gross_loss, pnl, summary) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ' +
    'ON CONFLICT(id, version) DO UPDATE SET summary = excluded.summary, days = excluded.days, trades = excluded.trades, wins = excluded.wins, gross_win = excluded.gross_win, gross_loss = excluded.gross_loss, pnl = excluded.pnl')
    .run(id, version, 1, 0, '[]', days, trades, wins, gw, gl, gw - gl, summary);
}
/** gated → shadow → (earned) → paper, as admission does it. */
async function toPaper(conn, env, ids, at) {
  const { admit } = await life;
  await admit(env, at);
  for (const id of ids) earn(conn, id);
  return admit(env, at + 60_000);
}

test('wilson bound, conviction and the trial rules are pure numbers', async () => {
  const { wilsonUpper, convictionOf, trialVerdict, lifeSettings } = await life;
  assert.ok(Math.abs(wilsonUpper(1, 12) - 0.297) < 0.01);
  assert.equal(wilsonUpper(0, 0), 1);
  assert.deepEqual(convictionOf({ rTrades: 0, sumR: 0 }, 0.3), { conviction: 0, e: 0.15, ePaper: null });
  const c = convictionOf({ rTrades: 15, sumR: 6 }, 0.3);
  assert.equal(c.e, 0.257); assert.equal(c.conviction, 0.643);
  assert.equal(convictionOf({ rTrades: 40, sumR: 40 }, 0.3).conviction, 1);
  assert.equal(convictionOf({ rTrades: 20, sumR: -10 }, 0.3).conviction, 0);
  // 2026-12-05 evening: judged on 20 trades (or 10 sessions and 10 trades), kept on PF and average R; a 35% winner at 3 R stays.
  const L = lifeSettings();
  assert.equal(trialVerdict({ trades: 15, wins: 9, winRate: 0.6, pf: 1.4, meanR: 0.2 }, 6, L), null);
  assert.equal(trialVerdict({ trades: 20, wins: 9, winRate: 0.45, pf: 1.4, meanR: 0.2 }, 12, L).stage, 'active');
  assert.equal(trialVerdict({ trades: 20, wins: 7, winRate: 0.35, pf: 1.6, meanR: 0.4 }, 12, L).stage, 'active');
  assert.equal(trialVerdict({ trades: 12, wins: 6, winRate: 0.5, pf: 1.3, meanR: 0.1 }, 10, L).stage, 'active');
  const lost = trialVerdict({ trades: 20, wins: 8, winRate: 0.4, pf: 0.8, meanR: -0.1 }, 12, L);
  assert.equal(lost.stage, 'retired'); assert.match(lost.why, /^Stopped: the trial did not earn its place/);
  assert.equal(trialVerdict({ trades: 20, wins: 10, winRate: 0.5, pf: 1.2, meanR: 0.01 }, 12, L).stage, 'retired');   // under 0.05 R
  assert.match(trialVerdict({ trades: 3, wins: 1, winRate: 0.33, pf: 1 }, 25, L).why, /too rare/);
  // the early stop needs evidence, measured against the strategy's own backtest
  const { killReason, statsOf } = await life;
  const limits = { maxDeployed: 3000, styleShare: { day: 0.5 } };
  const row = (report = {}) => ({ spec: { horizon: 'day' }, report, signals: 0, matched: 0, stage: 'paper' });
  const cold = { trades: 15, wins: 1, winRate: 1 / 15, rTrades: 0, drawdown: 0 };
  assert.match(killReason(cold, row(), L, limits), /^Stopped: win rate 6\.7% over 15 trades/);
  assert.equal(killReason(cold, row({ winRate: 0.25 }), L, limits), null);                     // a 25% backtest winner is not judged on 40%
  assert.equal(killReason({ ...cold, trades: 14 }, row(), L, limits), null);                   // too few trades
  const rs = Array.from({ length: 20 }, (_, i) => (i % 2 ? -0.6 : -0.4));
  const st = { ...statsOf(rs.map((r) => ({ pnl: r * 10, risk: 10 }))), trades: 20, wins: 9, winRate: 0.45, drawdown: 0 };
  if (st.rTrades) assert.match(killReason(st, row(), L, limits) || '', /loses|win rate/);
});

/** quant-bot's mode: admission needs paper (2026-12-03: no shadow stage, no shadow mode). */
// Batch 7 F4: `lifecycle` (optional) is stored with it, e.g. { slots: { day: 12 } } for a test of the twelve-slot pool.
const setMode = (conn, mode, lifecycle = null) => conn.prepare("INSERT INTO bot_settings (version, at, author, reason, body) VALUES ((SELECT COALESCE(MAX(version), 0) + 1 FROM bot_settings), 1, 'tony', 'fixture', ?)").run(JSON.stringify({ mode, paused: false, ...(lifecycle ? { lifecycle } : {}) }));
const ONE_DESK = { slots: { day: 12 }, shadow: { luckFdr: 1 } };   // these older tests fill the whole pool from the Day desk; their thin fixture records test slots, not luck (E1d off)

test('admission (2026-12-05 night): every new strategy into shadow; paper only on an earned shadow record, twelve slots, best shadow PF first; a newer version replaces the older when promoted', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, liveStrategies } = await life;
  for (let i = 0; i < 14; i++) addStrategy(conn, 'strat-' + i, { at: 100 + i });
  assert.deepEqual(await admit(env, ny(FRI, '09:05')), []);   // mode off: nothing to admit to
  setMode(conn, 'paper', ONE_DESK);
  const first = await admit(env, ny(FRI, '09:05'));
  assert.equal(first.length, 14); assert.ok(first.every((m) => m[2] === 'shadow'));
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'strat-13'").get().why, /^Into shadow on 2026-11-27: every signal, no orders, no limit \(backtest 80 trades, 0\.30 R a trade\)/);
  assert.deepEqual(await admit(env, ny(FRI, '09:06')), []);   // nothing earned yet: all stay in shadow
  earn(conn, 'strat-0', { trades: 25, pf: 1.1 });               // under PF 1.15: not yet
  earn(conn, 'strat-1', { trades: 12, days: 4, pf: 3 });        // too few trades
  for (let i = 2; i < 14; i++) earn(conn, 'strat-' + i, { pf: 1.2 + i / 10 });
  earn(conn, 'strat-2', { pf: 1.2, wins: 5 });                  // 20% won: under the 30% floor
  const moved = await admit(env, ny(FRI, '09:10'));
  assert.equal(moved.filter((m) => m[2] === 'paper').length, 11);
  for (const id of ['strat-0', 'strat-1', 'strat-2']) assert.equal(stageOf(conn, id), 'shadow');
  assert.equal(stageOf(conn, 'strat-13'), 'paper');
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'strat-13' AND why LIKE 'To a paper%'").get().why, /To a paper trial on 2026-11-27, held to your risk limits as if live: its shadow record earned it \(25 shadow trades in 12 sessions \(12 with a trade\), PF 2\.50, 56% won/);
  assert.deepEqual(await admit(env, ny(FRI, '09:11')), []);  // idempotent
  const live = await liveStrategies(env.DB);
  assert.equal(live.length, 11);
  assert.ok(live.every((r) => r.stage === 'paper' && r.conviction === 0));
  // a new version starts in shadow; the running one keeps trading until the new one earns its place
  addStrategy(conn, 'strat-13', { version: 2, at: 500 });
  assert.deepEqual((await admit(env, ny(MON, '09:10'))).filter((m) => m[0] === 'strat-13'), [['strat-13', 2, 'shadow']]);
  assert.equal(stageOf(conn, 'strat-13', 1), 'paper');
  earn(conn, 'strat-13', { version: 2, pf: 2 });
  assert.deepEqual((await admit(env, ny(MON, '09:15'))).filter((m) => m[0] === 'strat-13'), [['strat-13', 1, 'retired'], ['strat-13', 2, 'paper']]);
  const ev = conn.prepare("SELECT why FROM bot_events WHERE kind = 'stage' AND strategy = 'strat-13' ORDER BY id").all().map((r) => r.why);
  assert.match(ev.at(-2), /Replaced by version 2/);
  // a waiting or shadow version under a newer version is superseded
  addStrategy(conn, 'strat-x', { version: 1, at: 600 }); addStrategy(conn, 'strat-x', { version: 2, at: 601 });
  const third = await admit(env, ny(MON, '13:20'));
  assert.ok(third.some((m) => m[0] === 'strat-x' && m[1] === 1 && m[2] === 'retired'));
  assert.equal(stageOf(conn, 'strat-x', 2), 'shadow');
  // the twelfth slot goes to the best earned record
  earn(conn, 'strat-x', { version: 2, pf: 4 });
  await admit(env, ny(MON, '13:25'));
  assert.equal(stageOf(conn, 'strat-x', 2), 'paper');
});
test('Batch 7 F4: each desk has its own slots; a full desk waits or bumps only its own trial, never another desk\'s', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit } = await life;
  setMode(conn, 'paper', { slots: { day: 1, swing: 1, invest: 0, scalp: 0 }, shadow: { luckFdr: 1 } });   // slots, not luck (E1d off)
  const daily = { timeframe: '1d', window: null, entry: { all: [{ ind: 'close', op: '>', than: { ind: 'sma', args: [20] } }] }, exit: { any: [{ stop: 'atr', value: 2 }, { target: 'r', value: 2 }, { bars: 10 }] } };
  const swing = { ...daily, horizon: 'swing' };
  addStrategy(conn, 'day-a', { at: 100, report: { expectancyR: 0.1, trades: 50 } }); addStrategy(conn, 'day-b', { at: 101 }); addStrategy(conn, 'swing-a', { at: 102, extra: swing });
  await toPaper(conn, env, ['day-a', 'swing-a'], ny(FRI, '09:05'));
  assert.equal(stageOf(conn, 'day-a'), 'paper'); assert.equal(stageOf(conn, 'swing-a'), 'paper');
  earn(conn, 'day-b', { pf: 3 });
  assert.deepEqual((await admit(env, ny(FRI, '10:00'))).filter((m) => m[2] !== 'shadow'), [], 'the Day desk is full: day-b waits, though the pool has room');
  conn.prepare("UPDATE strategy_life SET paper_days = 8, conviction = 0").run();
  assert.deepEqual(await admit(env, ny(MON, '10:00')), [['day-a', 1, 'shadow'], ['day-b', 1, 'paper']], 'it bumps the Day trial, not the Swing one');
  assert.equal(stageOf(conn, 'swing-a'), 'paper');
  addStrategy(conn, 'inv-a', { at: 103, extra: { ...daily, horizon: 'invest' } });
  await admit(env, ny(MON, '10:05')); earn(conn, 'inv-a', { pf: 3 });
  assert.deepEqual((await admit(env, ny(MON, '10:06'))).filter((m) => m[2] !== 'shadow'), [], 'a desk with no slots never takes paper or bumps another desk');
  const { lifeSettings, patchLife } = await import('../workers3/quant-bot/lib/life-rules.js');
  assert.deepEqual(lifeSettings({}).slots, { day: 10, swing: 10, invest: 2, scalp: 10 }, 'defaults: 32 slots over four desks');
  assert.equal(patchLife({}, { slots: { scalp: 5 } }).slots.scalp, 5);
  assert.throws(() => patchLife({}, { slots: { crypto: 2 } }), /unknown lifecycle setting: slots\.crypto/);
  assert.throws(() => patchLife({}, { slots: { day: 13 } }), /from 0 to 12/);
});
test('admission: a full book makes room for an earned shadow record, only after bumpAfter sessions with no edge, three a day', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit } = await life;
  setMode(conn, 'paper', ONE_DESK);
  for (let i = 0; i < 12; i++) addStrategy(conn, 'run-' + i, { at: 100 + i, report: { expectancyR: 0.1 + i / 100, trades: 50 } });
  await toPaper(conn, env, Array.from({ length: 12 }, (_, i) => 'run-' + i), ny(FRI, '09:05'));
  assert.equal(stageOf(conn, 'run-11'), 'paper');
  addStrategy(conn, 'better', { at: 900, report: { expectancyR: 0.5, trades: 60 } });
  await admit(env, ny(FRI, '10:00'));
  earn(conn, 'better', { pf: 2 });
  assert.deepEqual(await admit(env, ny(FRI, '10:01')), []);          // nobody has had their chance yet
  conn.prepare("UPDATE strategy_life SET paper_days = 8 WHERE id IN ('run-0', 'run-1')").run();
  conn.prepare("UPDATE strategy_life SET conviction = 0.2 WHERE id = 'run-0'").run();   // run-0 has a measured edge: kept
  const moved = await admit(env, ny(MON, '10:00'));
  assert.deepEqual(moved, [['run-1', 1, 'shadow'], ['better', 1, 'paper']]);
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'run-1' AND why LIKE 'Made room%'").get().why, /Made room for better: 0 paper trades in 8 sessions/);
  assert.equal(stageOf(conn, 'run-0'), 'paper');
  // a shadow record that has not earned it never bumps anyone
  addStrategy(conn, 'unproven', { at: 901 });
  conn.prepare("UPDATE strategy_life SET paper_days = 9").run();
  conn.prepare("UPDATE strategy_life SET conviction = 0").run();
  assert.deepEqual((await admit(env, ny(MON, '10:05'))).filter((m) => m[2] !== 'shadow'), []);
  // at most three a day
  for (let i = 0; i < 4; i++) addStrategy(conn, 'top-' + i, { at: 950 + i });
  await admit(env, ny(MON, '10:06'));
  for (let i = 0; i < 4; i++) earn(conn, 'top-' + i, { pf: 3 });
  const bumped = (await admit(env, ny(MON, '10:10'))).filter((m) => m[2] === 'paper');
  assert.equal(bumped.length, 2);                                       // run-1 already made room today
});
test('replay: drift kills a paper strategy, a partly evaluated or errored day judges nothing', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { admit } = await life;
  setMode(conn, 'paper');
  for (const id of ['good-one', 'bad-one']) addStrategy(conn, id);
  await toPaper(conn, env, ['good-one', 'bad-one'], ny(FRI, '09:05'));
  cover(conn, FRI, 5);
  const unjudged = await request('/lifecycle/replay', { method: 'POST', body: { day: FRI, results: [{ id: 'bad-one', version: 1, signals: 12, matched: 0, missedLive: 12, extraLive: 0 }] } });
  assert.match(unjudged.results[0].unjudged, /evaluated 5 of 13 checkpoints/);
  conn.prepare("DELETE FROM bot_replays").run();
  cover(conn, FRI, 14);
  const res = await request('/lifecycle/replay', { method: 'POST', body: { day: FRI, results: [
    { id: 'good-one', version: 1, signals: 10, matched: 9, missedLive: 1, extraLive: 0 },
    { id: 'bad-one', version: 1, signals: 20, matched: 10, missedLive: 6, extraLive: 4 },   // 50% off, over 35% of 15+
  ] } });
  assert.equal(res.status, 200);
  assert.equal(stageOf(conn, 'good-one'), 'paper');
  assert.equal(stageOf(conn, 'bad-one'), 'shadow');
  assert.equal((await request('/lifecycle/replay', { method: 'POST', body: { day: FRI, results: [{ id: 'good-one', version: 1, signals: 0, matched: 0, missedLive: 0, extraLive: 0 }] } })).results[0].already, true);
  cover(conn, MON);
  conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES ('broker-guard-2026-11-30-1', 1, ?, 'guard', 'three errors')").run(MON);
  const err = await request('/lifecycle/replay', { method: 'POST', body: { day: MON, results: [{ id: 'good-one', version: 1, signals: 20, matched: 0, missedLive: 20, extraLive: 0 }] } });
  assert.match(err.results[0].unjudged, /data or broker error/);
  assert.equal(stageOf(conn, 'good-one'), 'paper');
  assert.equal((await request('/lifecycle/replay', { method: 'POST', body: { day: MON, results: [{ id: 'x', version: 1, signals: 1, matched: 2, missedLive: 0, extraLive: 0 }] } })).status, 400);
});

test('review: keep, stop, the evidence-based stops, conviction logged, once a day and only after the close', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { review } = await life;
  for (const id of ['keeper', 'loser', 'coldhand', 'deepdd', 'drifter']) { addStrategy(conn, id, { stage: 'paper' }); }
  conn.prepare("UPDATE strategies SET stage = 'active' WHERE id = 'drifter'").run();
  for (let i = 0; i < 20; i++) addTrade(conn, 'keeper', i, i < 13 ? 10 : -5);       // 65%, PF 3.71, +0.48 R a trade
  for (let i = 0; i < 20; i++) addTrade(conn, 'loser', i, i < 8 ? 5 : -5);         // 40%, PF 0.67: no early stop, the trial fails
  for (let i = 0; i < 15; i++) addTrade(conn, 'coldhand', i, i < 1 ? 5 : -2);      // 1 of 15: upper bound under 40%
  for (let i = 0; i < 4; i++) addTrade(conn, 'deepdd', i, -45);                    // -$180 > 10% of the $1,500 day sleeve
  assert.equal(await review(env, ny(FRI, '12:59')), null);   // before the half day's close + 5
  const out = await review(env, ny(FRI, '13:06'));
  assert.equal(out.strategies.filter((x) => !x.id.startsWith('scanner-')).length, 5);   // + the 4 Scanner lanes, judged the same way
  assert.equal(stageOf(conn, 'keeper'), 'active');
  assert.equal(stageOf(conn, 'loser'), 'shadow');
  assert.equal(stageOf(conn, 'coldhand'), 'shadow');
  assert.equal(stageOf(conn, 'deepdd'), 'shadow');
  assert.equal(stageOf(conn, 'drifter'), 'active');
  assert.equal(await review(env, ny(FRI, '13:30')), null);   // once a day
  const keeper = conn.prepare("SELECT * FROM strategy_life WHERE id = 'keeper'").get();
  assert.equal(keeper.trades, 20); assert.equal(keeper.wins, 13); assert.equal(keeper.paper_days, 1);
  assert.ok(keeper.conviction > 0.5);
  const why = conn.prepare("SELECT why FROM bot_events WHERE kind = 'stage' AND strategy = 'keeper' ORDER BY id").all().map((r) => r.why);
  // Batch 12 AQ5: the default conviction is the calibrated one (win chance x payoff, core/forecast.js calibratedConviction).
  assert.ok(why.some((w) => /Conviction 0\.00 → \d\.\d\d: 20 paper trades, calibrated win chance \d+% at \d\.\d\d R won per R lost/.test(w)), why.join(' | '));
  assert.match(why.at(-1), /Kept after its trial/);
  // D8b: its last 7 trades lost (3.5R below its best), so it trades at half size until it wins again (core/size-learn.js).
  assert.equal(keeper.size_x, 0.5);
  assert.ok(why.some((w) => /^Trading smaller from tomorrow: size x0\.5: 7 losses in a row, 3\.5R below its best/.test(w)), why.join(' | '));
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'coldhand'").get().why, /^Stopped: win rate 6\.7% over 15 trades; even its 90% upper bound \d+\.\d% is under 40%/);
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'loser'").get().why, /^Stopped: the trial did not earn its place/);
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'deepdd'").get().why, /\$180\.00 from its peak, over 10% of its \$1500 sleeve/);
  // the drift rule: an active strategy whose live decisions disagree on over 35% of 15+ signals
  cover(conn, FRI, 14);
  await request('/lifecycle/replay', { method: 'POST', body: { day: FRI, results: [{ id: 'drifter', version: 1, signals: 20, matched: 12, missedLive: 8, extraLive: 0 }] } });
  assert.equal(stageOf(conn, 'drifter'), 'shadow');
  const view = await request('/lifecycle');
  const k = view.strategies.find((s) => s.id === 'keeper');
  assert.equal(k.sizeX, 0.5);   // D8b: the view carries its size factor
  assert.equal(k.trades, 20); assert.ok(Math.abs(k.winRate - 0.65) < 1e-9); assert.ok(Math.abs(k.pf - 130 / 35) < 0.01); assert.equal(k.backtest.expectancyR, 0.3);
  assert.equal(view.strategies.find((s) => s.id === 'loser').inactive, false);
  assert.equal(view.strategies.find((s) => s.id === 'loser').stage, 'shadow');
  assert.equal(view.review.day, FRI);
  assert.ok(view.setups.length >= 1);
});

test('stage route: Tony any, Claude retire only, Iris pause only; resume returns to the prior stage', async (t) => {
  const { conn, request } = await fixture(t);
  addStrategy(conn, 'mover', { stage: 'active' });
  const stage = (author, s, why = 'fixture') => request('/strategies/stage', { method: 'POST', body: { id: 'mover', stage: s, why, author } });
  assert.equal((await stage('claude', 'paused')).status, 403);
  assert.equal((await stage('neo', 'retired')).status, 403);
  assert.equal((await stage('neo', 'paused', 'Tony asked in chat')).status, 200);
  assert.equal(stageOf(conn, 'mover'), 'paused');
  assert.equal((await stage('neo', 'paused')).status, 409);
  assert.equal((await stage('tony', 'resume')).stage, 'active');
  assert.equal(stageOf(conn, 'mover'), 'active');
  assert.equal((await stage('tony', 'resume')).status, 409);
  assert.equal((await stage('claude', 'retired', 'thesis broken: regime turned risk-off')).status, 200);
  assert.equal(stageOf(conn, 'mover'), 'retired');
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'mover'").get().why, /Claude: thesis broken/);
  assert.equal((await stage('tony', 'killed')).status, 404);
  assert.equal((await request('/strategies/stage', { method: 'POST', body: { id: 'mover', stage: 'paused', author: 'bob', why: 'x' } })).status, 400);
});

test('settings: Tony changes the lifecycle rules inside their ranges; Claude cannot', async (t) => {
  const { request } = await fixture(t);
  const put = (author, lifecycle, version) => request('/settings', { method: 'PUT', body: { version, author, reason: 'fixture', settings: { lifecycle } } });
  const before = await request('/settings');
  assert.equal(before.settings.lifecycle.keep.minPF, 1.15);
  assert.equal(before.settings.lifecycle.keep.minExpectancyR, 0.05);
  assert.equal(before.settings.lifecycle.kill.recentN, 20);
  assert.equal((await put('tony', { maxLive: 33 }, 0)).status, 400);
  assert.equal((await put('tony', { shadowSessions: 2, matchMin: 90 }, 0)).status, 200);   // retired settings: ignored, never an error
  assert.equal((await request('/settings')).settings.lifecycle.shadowSessions, undefined);
  assert.equal((await put('tony', { keep: { minTrades: 2.5 } }, 1)).status, 400);
  assert.equal((await put('claude', { maxLive: 4 }, 1)).status, 403);
  const ok = await put('tony', { maxLive: 4, kill: { sleeveDD: 6 } }, 1);
  assert.equal(ok.status, 200);
  const after = await request('/settings');
  assert.equal(after.settings.lifecycle.maxLive, 4);
  assert.equal(after.settings.lifecycle.kill.sleeveDD, 6);
  assert.equal(after.settings.lifecycle.kill.wilsonUpper, 40);
});

test('fires: shadow and post-fire skip events and paper intents, by bar, for the PC replay', async (t) => {
  const { conn, DB, request } = await fixture(t);
  const { logEvent } = await import('../workers3/quant-bot/lib/state.js');
  const bar = ny(FRI, '10:00');
  await logEvent(DB, { key: 'a', ts: bar + 360000, kind: 'shadow', strategy: 's-one', version: 1, symbol: 'AMD', why: 'fired', barTime: bar, fired: true });
  await logEvent(DB, { key: 'b', ts: bar + 360000, kind: 'skip', strategy: 's-one', version: 1, symbol: 'NVDA', why: 'cap', barTime: bar, fired: true });
  await logEvent(DB, { key: 'c', ts: bar + 360000, kind: 'skip', strategy: 's-one', version: 1, symbol: 'TSLA', why: 'No fresh closed 5m bar', barTime: bar, fired: false });
  addTrade(conn, 's-two', 0, 5, { at: bar });
  const { fires, gaps, regime } = await request('/lifecycle/fires?day=' + FRI);
  assert.deepEqual(fires.map((f) => f.strategy + ':' + f.symbol).sort(), ['s-one:AMD', 's-one:NVDA', 's-two:AMD']);
  assert.deepEqual(gaps.map((g) => [g.symbol, g.bar_time, g.ts]), [['TSLA', bar, bar + 360000]], 'a bar the bot could not read');
  assert.equal(regime, null);
  conn.prepare("INSERT INTO bot_meta (k, v, at) VALUES ('desk:regime', ?, 1)").run(JSON.stringify({ date: FRI, label: 'chop' }));
  assert.equal((await request('/lifecycle/fires?day=' + FRI)).regime, 'chop');
  assert.equal((await request('/lifecycle/fires?day=' + MON)).regime, null, 'only that day\'s own regime');
  assert.equal((await request('/lifecycle/fires?day=nope')).status, 400);
});

test('fires: a daily paper trade placed today on the previous session bar counts for today (MSFT, 2026-12-04)', async (t) => {
  const { conn, request } = await fixture(t);
  const prevBar = ny(FRI, '00:00') - 86_400_000, placed = ny(FRI, '09:31');
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('nc-daily-1-MSFT-' + prevBar, 'MSFT', 's-daily', 1, 'long', 'swing', 1, 456.4, 421.36, null, prevBar, placed, 'held', 'fixture', '{}');
  const { fires } = await request('/lifecycle/fires?day=' + FRI);
  assert.deepEqual(fires.map((f) => [f.strategy, f.symbol, f.bar_time]), [['s-daily', 'MSFT', prevBar]]);
});

test('a newer gated version never hides the running one; Claude retires the running version; admission needs a running bot', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { liveStrategies, admit, getLifecycle } = await life;
  addStrategy(conn, 'runner', { stage: 'paper', at: 10 });
  addStrategy(conn, 'runner', { version: 2, stage: 'gated', at: 20 });
  assert.deepEqual((await liveStrategies(env.DB)).map((r) => [r.id, r.version]), [['runner', 1]]);
  const view = await (await getLifecycle(env)).json();
  assert.deepEqual(view.strategies.filter((s) => s.source !== 'scanner').map((s) => [s.id, s.version, s.next]), [['runner', 1, { version: 2, stage: 'gated' }]]);
  const res = await request('/strategies/stage', { method: 'POST', body: { id: 'runner', stage: 'retired', why: 'edge gone', author: 'claude' } });
  assert.equal(res.version, 1);
  assert.equal(stageOf(conn, 'runner', 1), 'retired');
  assert.equal(stageOf(conn, 'runner', 2), 'gated');
  assert.equal((await request('/strategies/stage', { method: 'POST', body: { id: 'runner', version: '2', stage: 'paused', why: 'x', author: 'tony' } })).status, 409);
  await request('/settings', { method: 'PUT', body: { version: 0, author: 'tony', reason: 'off for the day', settings: { mode: 'off' } } });
  assert.deepEqual(await admit(env, ny(MON, '09:05')), []);
  assert.equal(stageOf(conn, 'runner', 2), 'gated');                   // off: not even into shadow
});

test('admission keeps the union of symbols inside the 40 a tick can evaluate; held symbols shard first', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit } = await life;
  const { shardsFor } = await import('../workers3/quant-bot/lib/evaluate.js');
  const syms = (from, n) => Array.from({ length: n }, (_, i) => 'S' + String(from + i).padStart(2, '0'));
  const put = (id, symbols, at) => {
    const s = spec(id, 1, { universe: { symbols } });
    conn.prepare("INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,1,?,?, 'gated', ?, '{}', '[]', '{}', ?, ?)").run(id, 'h' + id, id, JSON.stringify(s), at, at);
  };
  setMode(conn, 'paper');
  put('wide-a', syms(0, 30), 30); put('wide-b', syms(30, 20), 20); put('small-c', syms(30, 5), 10);
  const moved = (await toPaper(conn, env, ['wide-a', 'wide-b', 'small-c'], ny(FRI, '09:05'))).filter((m) => m[2] === 'paper');
  assert.deepEqual(moved.map((m) => m[0]).sort(), ['small-c', 'wide-a']);   // wide-b would make 50 symbols
  assert.equal(stageOf(conn, 'wide-b'), 'shadow');
  const shards = shardsFor([{ spec: { universe: { symbols: syms(0, 45) } } }], [{ sym: 'ZZZ' }]);
  assert.equal(shards[0][0], 'ZZZ');
  assert.ok(shards.slice(0, 4).flat().includes('ZZZ'));
});

test('N6: TradeHub origins get CORS (preflight included); other origins do not', async () => {
  const { default: app } = await worker;
  const ok = await app.fetch(new Request('https://x/health', { headers: { origin: 'https://a1-priv.av1.workers.dev' } }), {});
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://a1-priv.av1.workers.dev');
  assert.equal(ok.headers.get('access-control-expose-headers'), 'etag');
  const pre = await app.fetch(new Request('https://x/settings', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } }), {});
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-methods'), /PUT/);
  const bad = await app.fetch(new Request('https://x/health', { headers: { origin: 'https://evil.example' } }), {});
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  assert.equal((await app.fetch(new Request('https://x/state', { headers: { origin: 'https://a1-priv.av1.workers.dev' } }), {})).status, 401);
});

test('N7: /trades lists closed paper trades with P&L and R for the Scorecard', async (t) => {
  const { conn, request } = await fixture(t);
  addTrade(conn, 'keeper', 0, 10, { at: Date.now() - 3600000 });
  addTrade(conn, 'keeper', 1, -5, { at: Date.now() - 3500000 });
  const r = await request('/trades?days=7');
  assert.equal(r.trades.length, 2);
  assert.deepEqual(r.trades.map((x) => [x.symbol, x.pnl, x.r]), [['AMD', 10, 1], ['AMD', -5, -0.5]]);
});

test('the Cortex journal includes old closed trades and held trades with their original fills', async (t) => {
  const { conn, request } = await fixture(t);
  const old = Date.now() - 400 * 86_400_000;
  addTrade(conn, 'keeper', 0, 10, { at: old });
  const cid = 'nc-held-1-AMD-x';
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, 'AMD', 'held', 1, 'long', 'swing', 2, 100, 90, 130, old, old, 'held', 'fixture', JSON.stringify({ timeframe: '1d', horizon: 'swing', side: 'long', exit: { any: [{ stop: 'atr', value: 2 }, { bars: 15 }] } }));
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('held-entry', cid, old, 2, 100, 'buy');
  conn.prepare('INSERT INTO bot_events (event_key,ts,day,kind,symbol,strategy,version,why) VALUES (?,?,?,?,?,?,?,?)').run('stop-held-1', old + 60_000, '2025-01-02', 'stop-move', 'AMD', 'held', 1, 'Trail to break-even at +1R');
  conn.prepare('INSERT INTO bot_events (event_key,ts,day,kind,symbol,strategy,version,why) VALUES (?,?,?,?,?,?,?,?)').run('stop-other', old + 60_000, '2025-01-02', 'stop-move', 'MSFT', 'held', 1, 'not this trade');
  const journal = await request('/trades?journal=1');
  const held = journal.trades.find((x) => x.id === cid);
  assert.equal(held.status, 'held');
  assert.deepEqual([held.pnl, held.r], [null, null], 'an open trade has no result (2026-12-17: PLTR read -83.75 R while it was up)');
  assert.deepEqual(held.fills, [{ id: 'held-entry', side: 'buy', at: old, qty: 2, price: 100 }]);
  // D9 (A20): every stored field for the journal: the target, why it entered, its stop moves (this ticker's only), no exit yet
  assert.equal(held.target, 130); assert.equal(held.why, 'fixture'); assert.equal(held.stopNow, 90); assert.equal(held.exitWhy, null);
  assert.deepEqual(held.stopMoves, [{ at: old + 60_000, why: 'Trail to break-even at +1R' }]);
  assert.deepEqual(held.hold, { tf: '1d', bars: 15, style: 'swing', side: 'long' }, 'an open trade carries its own exit clock (when it expires)');
  assert(journal.trades.every((x) => x.status !== 'closed' || !('hold' in x)), 'a closed one does not');
  assert(journal.trades.some((x) => x.status === 'closed' && x.pnl === 10 && x.fills.length === 2));
  assert.deepEqual((await request('/trades')).trades, []);
});

test('N7 review: /trades keeps a trade whose entry is older than the window (the window picks trades by their exit)', async (t) => {
  const { conn, request } = await fixture(t);
  const old = Date.now() - 70 * 86_400_000;
  const cid = 'nc-swing-1-AMD-x';
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, 'AMD', 'swing', 1, 'long', 'swing', 2, 100, 90, 130, old, old, 'closed', 'fixture', '{}');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('o1', cid, old, 2, 100, 'buy');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('c1', cid, Date.now() - 86_400_000, 2, 110, 'sell');
  const r = await request('/trades?days=60');
  assert.deepEqual(r.trades.map((x) => [x.strategy, x.pnl]), [['swing', 20]]);
});

test('any capital: Tony raises or lowers the book and every cap; incoherent limits are refused; Claude still only tightens', async (t) => {
  const { request } = await fixture(t);
  const put = (author, limits, version) => request('/settings', { method: 'PUT', body: { version, author, reason: 'fixture', settings: { limits } } });
  const big = await put('tony', { book: 250000, maxDeployed: 150000, maxPosition: 40000, maxShortExposure: 60000, maxPositions: 12, riskMaxPct: 1 }, 0);
  assert.equal(big.status, 200, JSON.stringify(big));
  assert.equal(big.settings.limits.book, 250000);
  const small = await put('tony', { book: 800, maxDeployed: 600, maxPosition: 300, maxShortExposure: 200 }, 1);
  assert.equal(small.status, 200, JSON.stringify(small));
  assert.equal((await put('tony', { maxPosition: 700 }, 2)).status, 400);           // a position over the deployed cap
  assert.equal((await put('tony', { riskMinPct: 3, riskMaxPct: 1 }, 2)).status, 400);
  assert.equal((await put('claude', { book: 900 }, 2)).status, 403);                // Claude cannot raise
  assert.equal((await put('claude', { maxDeployed: 500 }, 2)).status, 200);         // ...but can tighten
});

test('any capital: the sizing scales with the book and a new book rebases the drawdown peak (no false halt)', async () => {
  const { size, scaleLimits, checkLimits, LIMITS } = await import('../workers3/quant-bot/core/risk-book.js');
  const { reconcile } = await import('../workers3/quant-bot/lib/reconcile.js');
  const L10 = scaleLimits(LIMITS, 50000);
  assert.deepEqual([L10.maxDeployed, L10.maxPosition, L10.maxShortExposure], [30000, 15000, 15000]);
  assert.deepEqual(checkLimits(L10), []);
  assert.equal(checkLimits(scaleLimits(LIMITS, 100_000_000)).length, 0);           // any book, both ends
  assert.equal(checkLimits(scaleLimits(LIMITS, 100)).length, 0);
  // Risk % stays inside the band every strategy is checked against, or the Gate's band would be empty.
  assert.ok(checkLimits({ ...LIMITS, riskMinPct: 2, riskMaxPct: 3 }).length > 0);
  assert.ok(checkLimits({ ...LIMITS, riskMinPct: 0.1 }).length > 0);
  const order = { price: 100, stop: 98, style: 'day', side: 'long', riskPctOverride: 0.5 };
  assert.equal(size(order, { positions: [] }, LIMITS).shares, 12);                 // $25 risk / $2
  assert.equal(size(order, { positions: [] }, L10).shares, 125);                   // ten times the book, ten times the shares
  assert.equal(size(order, { positions: [] }, scaleLimits(LIMITS, 500)).shares, 1); // a tiny book still sizes (floor of one share)
  const acct = { equity: '100000', last_equity: '100000', buying_power: '400000' };
  const before = reconcile(acct, [], [], [], { startingEquity: 100000, peak: 5000, book: 5000 }, LIMITS);
  assert.equal(before.risk.state, 'ok');
  const lower = { ...LIMITS, book: 2000, maxDeployed: 1200, maxPosition: 600, maxShortExposure: 600 };
  const after = reconcile(acct, [], [], [], { startingEquity: 100000, peak: 5000, book: 5000 }, lower);
  assert.equal(after.peak, 2000);
  assert.equal(after.equity, 2000);
  assert.equal(after.risk.state, 'ok');                                            // not a 60% "drawdown"
  assert.equal(after.book, 2000);
});

// 2026-12-05 evening (Tony): shadow is back, stopped strategies are inactive (never deleted) and can be reactivated, and
// the Scanner's GO and WATCH signals trade on paper through four lanes seeded by migration 0012.
const overnightSpec = () => spec('overnight-hold', 1, { horizon: 'swing', timeframe: '1d', entryAt: 'close', window: undefined, flattenBy: undefined,
  exit: { any: [{ stop: 'percent', value: 10 }, { bars: 1, at: 'open' }] }, sizing: { kind: 'equal' }, maxPositions: 40, universe: { symbols: ['AMD', 'MU'] }, entry: { all: [{ ind: 'close', op: '>', than: 0 }] } });

test('shadow: a buy-at-the-close strategy goes to shadow, gets its daily record, and never reaches paper even when its record earns it', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { admit, liveStrategies } = await life;
  const s = overnightSpec();
  const pub = await request('/strategies', { method: 'POST', body: { id: s.id, version: 1, spec: s, gate: { pass: false, reasons: ['profit factor 1.06, under 1.2'] }, report: { trades: 40956, winRate: 0.502, profitFactor: 1.058 } } });
  assert.equal(pub.status, 200, JSON.stringify(pub)); assert.equal(pub.stage, 'shadow'); assert.equal(pub.gate.pass, false);
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'overnight-hold'").get().why, /^Into shadow: .*; it can still prove itself forward/);
  setMode(conn, 'paper');
  earn(conn, s.id, { trades: 400, wins: 210, pf: 1.5, days: 12 });
  assert.deepEqual(await admit(env, ny(MON, '09:05')), []);
  assert.deepEqual(await liveStrategies(env.DB), []);
  const v = (await request('/lifecycle')).strategies.find((x) => x.id === s.id);
  assert.equal(v.stage, 'shadow'); assert.equal(v.shadow.ready, false); assert.match(v.shadow.paperBlock, /stays in shadow/); assert.equal(v.shadow.trades, 400);
  const day = (d, pnl, equity, trades = []) => ({ day: d, pnl, equity, trades, holding: d === MON ? ['AMD'] : [] });
  const t1 = { symbol: 'AMD', side: 'long', shares: 10, entry: 100, exit: 101, entryT: ny(FRI, '00:00'), exitT: ny(MON, '00:00'), pnl: 12.5, ret: 0.01, reason: 'time' }, t2 = { symbol: 'MU', side: 'long', entry: 50, exit: 49.5, pnl: -5, ret: -0.01, reason: 'time' };
  const open = [{ symbol: 'AMD', side: 'long', shares: 9, entry: 105, entryT: ny(MON, '00:00'), mark: 106, markT: ny(MON, '15:55'), pnl: 9, ret: 0.0095, stop: 94.5, target: null }];
  const post = (body) => request('/shadow/days', { method: 'POST', body: { id: s.id, version: 1, ...body } });
  assert.equal((await post({ days: [day(FRI, 7.5, 7.5, [t1, t2]), day(MON, 0, 7.5)], open, asOf: ny(MON, '15:56'), live: true })).status, 200);
  assert.equal((await post({ days: [{ day: 'nope' }] })).status, 400);
  assert.equal((await post({ days: [], open: [{ symbol: 'X' }] })).status, 400);
  assert.equal((await request('/shadow/days', { method: 'POST', body: { id: 'strat-none', version: 1, days: [] } })).status, 404);
  const sh = await request('/shadow');
  assert.equal(sh.strategies.length, 1);
  // D9 (A20): the journal's Shadow sub-tab pages every shadow trade by whole days, newest first, open positions on page one
  const all = await request('/shadow/trades');
  assert.deepEqual(all.trades.map((x) => [x.symbol, x.strategy, x.day]), [['AMD', s.id, FRI], ['MU', s.id, FRI]]); assert.equal(all.next, null);
  assert.deepEqual(all.open.map((p) => [p.symbol, p.strategy, p.mark]), [['AMD', s.id, 106]]); assert.equal(all.trades[0].reason, 'time');
  const p1 = await request('/shadow/trades?days=1');
  assert.equal(p1.trades.length, 0); assert.equal(p1.next, MON);   // Monday closed nothing
  const p2 = await request('/shadow/trades?days=1&before=' + MON);
  assert.equal(p2.trades.length, 2); assert.equal(p2.next, null); assert.deepEqual(p2.open, []);
  const one = sh.strategies[0];
  assert.equal(one.twin, false); assert.equal(one.live, true); assert.equal(one.asOf, ny(MON, '15:56')); assert.equal(one.entryAt, 'close'); assert.equal(one.exitAtOpen, true);
  assert.deepEqual(one.days.map((d) => [d.day, d.trades, d.wins, d.pnl]), [[MON, 0, 0, 0], [FRI, 2, 1, 7.5]]);   // newest first
  assert.deepEqual(one.open.map((p) => [p.symbol, p.mark, p.pnl]), [['AMD', 106, 9]]);
  assert.deepEqual(one.days[1].list.map((x) => x.symbol), ['AMD', 'MU']); assert.equal(one.recent, undefined);   // sent once, in its day
  assert.equal(one.summary.pnl, 7.5); assert.equal(one.summary.trades, 2); assert.equal(one.summary.pf, 2.5); assert.equal(one.summary.upDays, 1);
  assert.equal(one.summary.open, 1); assert.equal(one.summary.openPnl, 9); assert.equal(one.summary.total, 16.5);
  assert.equal(one.backtest.trades, 40956);
  // the totals the lifecycle reads come from the record itself
  assert.deepEqual({ ...conn.prepare("SELECT days, trades, wins, gross_win, gross_loss, pnl FROM shadow_open WHERE id = 'overnight-hold'").get() }, { days: 2, trades: 2, wins: 1, gross_win: 12.5, gross_loss: 5, pnl: 7.5 });
  // the whole record is re-sent each time: it replaces, never doubles
  await post({ days: [day(FRI, 7.5, 7.5, [t1, t2]), day(MON, 0, 7.5)], open });
  assert.equal((await request('/shadow')).strategies[0].days.length, 2);
  // Tony stops it: inactive; reactivated, it goes back to shadow with a fresh record
  assert.equal((await request('/strategies/stage', { method: 'POST', body: { id: s.id, stage: 'paused', why: 'x', author: 'tony' } })).status, 409);
  assert.equal((await request('/strategies/stage', { method: 'POST', body: { id: s.id, stage: 'retired', why: 'enough', author: 'tony' } })).status, 200);
  assert.equal((await post({ days: [] })).status, 409);
  assert.equal((await request('/shadow')).strategies.length, 0);
  const back = await request('/strategies/stage', { method: 'POST', body: { id: s.id, stage: 'reactivate', why: 'try again', author: 'tony' } });
  assert.equal(back.stage, 'shadow');
  const again = (await request('/shadow')).strategies[0];
  assert.equal(again.days.length, 0); assert.equal(again.open.length, 0);
});

test('short admission requires a profitable cutoff-verified shadow record', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { admit } = await life;
  setMode(conn, 'paper');
  const s = spec('short-proof', 1, { side: 'short' });
  const pub = await request('/strategies', { method: 'POST', body: { id: s.id, version: 1, spec: s, gate: { pass: true } } });
  assert.equal(pub.stage, 'shadow');
  earn(conn, s.id);
  assert.deepEqual(await admit(env, ny(MON, '09:05')), [], 'legacy totals do not qualify');
  const trade = (pnl, exitT) => ({ symbol: 'AMD', side: 'short', entry: 100, exit: 100 - pnl,
    pnl, ret: pnl / 100, entryT: ny(FRI, '12:40'), exitT });
  const post = (wins, exitT) => request('/shadow/days', { method: 'POST', body: {
    id: s.id, version: 1, intradayVerified: true, asOf: ny(FRI, '13:15'),
    days: [{ day: FRI, pnl: 0, equity: 0, trades: Array.from({ length: 30 }, (_, i) => trade(i < wins ? 2 : -3, exitT)) }],
  } });
  assert.equal((await post(20, ny(FRI, '12:51'))).status, 400);
  assert.equal((await post(20, ny(MON, '09:45'))).status, 400);
  assert.equal((await post(15, ny(FRI, '12:50'))).status, 200);
  assert.deepEqual(await admit(env, ny(MON, '09:10')), [], 'same-session losses do not qualify');
  assert.equal((await post(24, ny(FRI, '12:50'))).status, 200);
  assert.deepEqual(await admit(env, ny(MON, '09:12')), [], 'thirty trades of one day are one event (Batch 16 HR2)');
  const days = ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', FRI].map((day) => ({ day, pnl: 5, equity: 0,
    trades: [2, 2, 2, 2, -3].map((pnl) => ({ ...trade(pnl, ny(day, '12:50')), entryT: ny(day, '12:40') })) }));
  assert.equal((await request('/shadow/days', { method: 'POST', body: { id: s.id, version: 1, intradayVerified: true, asOf: ny(FRI, '13:15'), days } })).status, 200);
  assert.deepEqual(await admit(env, ny(MON, '09:15')), [[s.id, 1, 'paper']]);
});

test('shadow is the playground: a spec that failed the Gate shadows, earns paper on its forward record; a failing record is stopped on evidence; the uncapped twin of a paper trial is listed', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { admit, review, shadowVerdict, shadowStats, lifeSettings } = await life;
  const L = lifeSettings();
  assert.equal(shadowVerdict(shadowStats({ days: 12, active_days: 12, trades: 25, wins: 14, gross_win: 160, gross_loss: 100, pnl: 60 }), L).promote, true);
  assert.equal(shadowVerdict(shadowStats({ days: 12, active_days: 12, trades: 25, wins: 14, gross_win: 110, gross_loss: 100, pnl: 10 }), L).promote, false);   // PF 1.10
  assert.equal(shadowVerdict(shadowStats({ days: 10, active_days: 10, trades: 10, wins: 6, gross_win: 150, gross_loss: 100, pnl: 50 }), L).promote, true);    // 10 sessions, 10 trades
  assert.match(shadowVerdict(shadowStats({ days: 10, active_days: 10, trades: 30, wins: 9, gross_win: 70, gross_loss: 100, pnl: -30 }), L).stop, /^Stopped in shadow: 30 shadow trades in 10 sessions \(10 with a trade\), PF 0\.70/);
  assert.equal(shadowVerdict(shadowStats({ days: 9, active_days: 9, trades: 300, wins: 90, gross_win: 70, gross_loss: 100, pnl: -30 }), L).stop, null);   // one bad week of a busy strategy is not evidence
  assert.match(shadowVerdict(shadowStats({ days: 40, active_days: 40, trades: 3, wins: 1, gross_win: 10, gross_loss: 5, pnl: 5 }), L).stop, /too rare/);
  setMode(conn, 'paper');
  const failed = spec('near-miss');
  const pub = await request('/strategies', { method: 'POST', body: { id: 'near-miss', version: 1, spec: failed, gate: { pass: false, reasons: ['profit factor 1.10, under 1.2'] } } });
  assert.equal(pub.stage, 'shadow');
  earn(conn, 'near-miss', { pf: 1.8 });
  assert.deepEqual(await admit(env, ny(MON, '09:04')), []);   // E1a: a Gate failure takes the flagged road (day: 2 x 30 trades)
  earn(conn, 'near-miss', { pf: 1.8, trades: 65, wins: 36 });
  const moved = await admit(env, ny(MON, '09:05'));
  assert.deepEqual(moved, [['near-miss', 1, 'paper']]);
  // a record that keeps losing is stopped at the review and lands in Inactive
  await request('/strategies', { method: 'POST', body: { id: 'loser-shadow', version: 1, spec: spec('loser-shadow'), gate: { pass: true } } });
  earn(conn, 'loser-shadow', { trades: 40, wins: 10, pf: 0.6, days: 15 });
  await review(env, ny(MON, '16:06'));
  assert.equal(stageOf(conn, 'loser-shadow'), 'retired');
  const view = await request('/lifecycle');
  const l = view.strategies.find((x) => x.id === 'loser-shadow');
  assert.equal(l.inactive, true); assert.match(l.why, /^Stopped in shadow/);
  assert.ok(view.review.shadows.some((x) => x.id === 'loser-shadow' && x.stage === 'retired'));
  // the paper trial's uncapped twin: the PC writes its record, /shadow lists it as a twin
  assert.equal((await request('/shadow/days', { method: 'POST', body: { id: 'near-miss', version: 1, days: [], open: [] } })).status, 200);
  const twins = (await request('/shadow')).strategies.filter((x) => x.twin);
  assert.deepEqual(twins.map((x) => [x.id, x.stage]), [['near-miss', 'paper']]);
});
test('reactivate: only an inactive strategy, a fresh trial from that moment; Tony and the PC may, Claude may not', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { admit, review } = await life;
  setMode(conn, 'paper');
  addStrategy(conn, 'comeback', { stage: 'paper' });
  for (let i = 0; i < 15; i++) addTrade(conn, 'comeback', i, i < 1 ? 5 : -2);
  await review(env, ny(FRI, '13:06'));
  assert.equal(stageOf(conn, 'comeback'), 'shadow');
  const stage = (author, s = 'reactivate') => request('/strategies/stage', { method: 'POST', body: { id: 'comeback', stage: s, why: 'fixture', author } });
  assert.equal((await stage('tony', 'killed')).status, 200);          // a stop by hand is a real stop
  assert.equal(stageOf(conn, 'comeback'), 'killed');
  assert.equal((await stage('claude')).status, 403);
  const r = await stage('tony');
  assert.equal(r.stage, 'shadow');                                    // shadow first, as every new strategy
  assert.equal((await stage('cortex')).status, 409);                               // not inactive any more
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'comeback'").get().why, /^Reactivated \(Tony: fixture\): back in shadow first, then paper when its shadow record earns it/);
  assert.equal(conn.prepare("SELECT trades FROM strategy_life WHERE id = 'comeback'").get().trades, 0);
  assert.deepEqual(await admit(env, ny(MON, '09:05')), []);           // not earned yet
  earn(conn, 'comeback');
  const moved = await admit(env, ny(MON, '09:06'));
  assert.ok(moved.some((m) => m[0] === 'comeback' && m[2] === 'paper'));
  // the old 15 losing trades are before trial_from: the next review sees a clean record and stops nothing
  cover(conn, MON);
  await review(env, ny(MON, '16:06'));
  assert.equal(stageOf(conn, 'comeback'), 'paper');
  const view = await request('/lifecycle');
  const c = view.strategies.find((s) => s.id === 'comeback');
  assert.equal(c.trades, 0); assert.equal(c.inactive, false);
  assert.equal((await request('/strategies/stage', { method: 'POST', body: { id: 'nobody', stage: 'reactivate', why: 'x', author: 'tony' } })).status, 404);
});

test('Scanner lanes: seeded on paper, outside the slot pool; GO and WATCH signals become entries at T1, stale or graded ones do not', async (t) => {
  const { DB } = await fixture(t);
  const { scannerLanes, laneSkip, laneCandidate, readPlan, scannerOutcomes, DAY_FRESH_MS, BAR_MS } = await import('../workers3/quant-bot/lib/scanner.js');
  const lanes = await scannerLanes(DB);
  assert.deepEqual(lanes.map((l) => l.id).sort(), ['scanner-go-day', 'scanner-go-swing', 'scanner-invest', 'scanner-watch-day', 'scanner-watch-swing']);
  // 2026-12-11 (D1 rows read): day lanes read 30 minutes each minute; swing and invest 5 days every 5th minute of the first
  // two hours, then never; only the lanes' horizons are asked for.
  {
    const T = ny(MON, '12:00'), DAY5 = T - 5 * 86_400_000, o = 9 * 60 + 30, at = (m) => ({ minutes: o + m, openMin: o });
    assert.deepEqual(readPlan(T, at(10), lanes), { since: DAY5, horizons: ['day', 'invest', 'swing'] }, 'swing window, 5th minute: the 5-day read');
    const p11 = readPlan(T, at(11), lanes);
    assert.deepEqual(p11.horizons, ['day']);
    assert.ok(p11.since >= T - 30 * 60_000 && T - p11.since > DAY_FRESH_MS + BAR_MS, 'other minutes: 30 minutes, still every fresh day signal');
    assert.deepEqual(readPlan(T, at(200), lanes).horizons, ['day'], 'after the first two hours: day only');
    const longOnly = lanes.filter((l) => l.spec.scanner.horizon !== 'day');
    assert.equal(readPlan(T, at(11), longOnly), null, 'no day lane, off the 5th minute: no read at all');
    assert.equal(readPlan(T, at(200), longOnly), null);
    // The Invest lane gets its tranche even though SPY is not on Helios's list (and quant-api is asked for 'invest').
    const inv = lanes.find((l) => l.id === 'scanner-invest');
    const sess = { date: MON, minutes: o + 10, openMin: o, open: true };
    const tAt = ny(MON, '10:00') - 3 * 86_400_000;
    const tranche = { id: 'inv1', symbol: 'SPY', verdict: 'GO', horizon: 'invest', dir: 'long', setup: 'accumulate', score: 100, entry: 500, stop: 480, targets: [540, 560], at: tAt, expires: tAt + 183 * 86_400_000, status: 'open' };
    await DB.prepare("INSERT OR REPLACE INTO bot_meta (k, v, at) VALUES ('watchlist', ?, ?)").bind(JSON.stringify(['AMD', 'NVDA']), T).run();
    let asked = '';
    const fetchFn = async (u) => { asked = u; return { ok: true, json: async () => ({ ok: true, signals: [tranche] }) }; };
    const out = await scannerOutcomes({ CORTEX_SECRET: 'x', DB }, [inv], ny(MON, '09:40'), sess, { fetchFn });
    assert.match(asked, /horizons=invest$/);
    assert.deepEqual(out.outcomes.map((x) => [x.symbol, x.strategy]), [['SPY', 'scanner-invest']]);
    const swingSig = { ...tranche, id: 'sw9', horizon: 'swing', setup: 'pullback' };
    const goSw = lanes.find((l) => l.id === 'scanner-go-swing');
    const out2 = await scannerOutcomes({ CORTEX_SECRET: 'x', DB }, [goSw], ny(MON, '09:40'), sess, { fetchFn: async () => ({ ok: true, json: async () => ({ ok: true, signals: [swingSig] }) }) });
    assert.equal(out2.outcomes.length, 0, 'a swing signal off the list is still dropped');
    await DB.prepare("DELETE FROM bot_meta WHERE k = 'watchlist'").run();
  }
  assert.ok(lanes.every((l) => l.stage === 'paper' && l.spec.source === 'scanner'));
  const goDay = lanes.find((l) => l.id === 'scanner-go-day'), goSwing = lanes.find((l) => l.id === 'scanner-go-swing');
  const at = ny(MON, '10:00'), session = { date: MON, minutes: 10 * 60 + 10, openMin: 9 * 60 + 30 };
  const sig = { id: 'x1', symbol: 'AMD', verdict: 'GO', horizon: 'day', dir: 'long', setup: 'orb', score: 81, entry: 100, stop: 98, targets: [104, 108], at, expires: at + 3_600_000, status: 'open' };
  assert.equal(laneSkip(goDay, sig, { now: at + 6 * 60_000, session }), null);
  assert.equal(laneSkip(goDay, { ...sig, verdict: 'WATCH' }, { now: at + 6 * 60_000, session }), 'other lane');
  assert.equal(laneSkip(goDay, sig, { now: at + 40 * 60_000, session }), 'stale');
  assert.equal(laneSkip(goDay, { ...sig, status: 'hit_t1' }, { now: at + 6 * 60_000, session }), 'already graded');
  const c = laneCandidate(goDay, sig);
  assert.deepEqual([c.symbol, c.side, c.price, c.stop, c.target, c.strategy], ['AMD', 'long', 100, 98, 104, 'scanner-go-day']);
  assert.match(c.why, /^Scanner GO: orb long on AMD/);
  // Batch 16 HR1: a stop under 0.9% is refused in words, the day share is split in three, and the entry keeps today's session.
  {
    const { tightStop } = await import('../workers3/quant-bot/lib/scanner.js'), { checkCandidate } = await import('../workers3/quant-bot/lib/evaluate.js');
    assert.equal(tightStop(sig), null);
    assert.equal(tightStop({ ...sig, stop: 99.1 }), null, 'exactly 0.9% trades');
    assert.match(tightStop({ ...sig, stop: 99.5 }), /only 0\.50% away/);
    assert.equal(tightStop({ ...sig, stop: 99.5, horizon: 'swing' }), null);
    const up = { label: 'rally', move: 0.02, intraday: 0.01, asOf: at }, now = at + 6 * 60_000;
    const day = { ...session, open: true, tape: up, fundTapes: { SPY: up } };
    const short = { ...sig, id: 'x2', dir: 'short', stop: 102, targets: [96] }, tight = { ...sig, id: 'x3', symbol: 'MSFT', stop: 99.6 };
    const { outcomes } = await scannerOutcomes({ CORTEX_SECRET: 'x', DB }, [goDay], now, day, { fetchFn: async () => ({ ok: true, json: async () => ({ ok: true, signals: [sig, short, tight] }) }) });
    const [l, s] = outcomes;
    assert.deepEqual(outcomes.map((x) => [x.symbol, x.side, !!x.skip]), [['AMD', 'long', false], ['AMD', 'short', false], ['MSFT', 'long', true]]);
    assert.deepEqual([l.today, s.today], [{ side: 'with', tape: 'rally' }, { side: 'against', tape: 'rally' }]);
    assert.match(s.why, /Today is a rally, against this short\.$/);
    assert.equal(laneCandidate(goDay, sig).today, undefined, 'an unread session says nothing');
    const { LIMITS } = await import('../workers3/quant-bot/core/risk-book.js');
    const limits = { ...LIMITS, book: 5000, maxDeployed: 3000, maxPosition: 1500, riskMinPct: 1, riskMaxPct: 1.25, styleShare: { day: 0.5, swing: 0.35, invest: 0.15 } };
    const empty = { positions: [], dayPnl: 0, equity: 5000, peak: 5000 }, ask = (p) => checkCandidate(p, empty, limits, { session: day }).qty;
    assert.equal(ask(l), 5, '$500 of the $1,500 day share, not all 15');
    assert.equal(ask({ ...l, price: 800, stop: 790, target: 815 }), 1, 'one share of a $800 stock still fits');
    assert.equal(ask({ ...l, split: undefined }), 15, 'a rule strategy sizes as before');
  }
  // a swing signal from the last close trades in the first two hours of the next session; a short swing never
  const sw = { ...sig, horizon: 'swing', at: ny(FRI, '16:00'), expires: ny(MON, '16:00') + 86_400_000 * 5 };
  assert.equal(laneSkip(goSwing, sw, { now: at, session }), null);
  assert.equal(laneSkip(goSwing, { ...sw, dir: 'short' }, { now: at, session }), 'a short is a day trade only');
  assert.equal(laneSkip(goSwing, sw, { now: at, session: { ...session, minutes: 13 * 60 } }), 'past its first two hours');
  // Batch 7 F4: the Invest lane takes the Scanner's accumulate tranche the session after the close, for the Invest Trader
  const inv = lanes.find((l) => l.id === 'scanner-invest');
  const tr = { ...sig, symbol: 'SPY', horizon: 'invest', setup: 'accumulate', entry: 600, stop: 570, targets: [660, 690], at: ny(FRI, '16:00'), expires: ny(FRI, '16:00') + 183 * 86_400_000 };
  assert.equal(laneSkip(inv, tr, { now: at, session }), null);
  assert.equal(laneSkip(goSwing, tr, { now: at, session }), 'other lane', 'a swing lane never takes an invest tranche');
  assert.equal(laneSkip(inv, sw, { now: at, session }), 'other lane', '...nor the Invest lane a swing setup');
  const ic = laneCandidate(inv, tr);
  assert.deepEqual([ic.symbol, ic.side, ic.style, ic.price, ic.stop, ic.target, ic.window], ['SPY', 'long', 'invest', 600, 570, 660, undefined], 'the invest share of the risk book, no day window');
  // 2026-12-30: the four tranches the caps refused all fit now, one share each; Live keeps its own band
  {
    const { checkCandidate } = await import('../workers3/quant-bot/lib/evaluate.js'), { LIMITS } = await import('../workers3/quant-bot/core/risk-book.js');
    const limits = { ...LIMITS, maxDeployed: 5000, riskMinPct: 1, styleShare: { ...LIMITS.styleShare, invest: 0.3 } };
    const take = (symbol, entry, stop, extra = {}) => checkCandidate({ ...laneCandidate(inv, { ...tr, symbol, entry, stop, targets: [entry * 1.2] }), ...extra }, { positions: [], dayPnl: 0 }, limits, { session });
    for (const [sym, e, s] of [['SPY', 719.14, 686.75], ['QQQ', 638.94, 606.23], ['QQQ', 677.99, 606.23], ['SPY', 740.23, 686.75]]) {
      const v = take(sym, e, s);
      assert.deepEqual([v.ok, v.qty], [true, 1], sym + ' ' + e + ': ' + v.why);
    }
    assert.equal(take('QQQ', 677.99, 606.23, { step: 0.25 }).ok, false, 'a Live entry never takes the allowance');
    assert.equal(take('QQQ', 677.99, 570).ok, false, 'over 2% of the book is still refused');
  }
  // 2026-12-30: a signal from the last session before a long weekend is still fresh; one from the session before is not
  {
    const at0 = ny('2026-12-24', '00:00'), mon = ny('2026-12-28', '11:00'), s28 = { ...session, date: '2026-12-28', minutes: 11 * 60 };
    const w = { ...tr, at: at0, expires: at0 + 183 * 86_400_000 };
    assert.equal(laneSkip(inv, w, { now: mon, session: s28 }), null, 'Thursday to Monday');
    assert.equal(laneSkip(inv, { ...w, at: ny('2026-12-23', '00:00') }, { now: mon, session: s28 }), 'stale');
  }
  const { roleOf } = await import('../workers3/quant-bot/core/roles.js');
  assert.deepEqual(lanes.map((l) => [l.id, roleOf(l.spec)]).sort(), [['scanner-go-day', 'day'], ['scanner-go-swing', 'swing'], ['scanner-invest', 'invest'], ['scanner-watch-day', 'day'], ['scanner-watch-swing', 'swing']], 'each lane belongs to its desk\'s Trader');
});

test('Batch 5 D4: a strategy the Critic flagged moves to paper only on a stronger shadow record (twice the trades, PF +0.15), and the reason says so', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, shadowVerdict, criticOf, CRITIC_OVERRIDE } = await life;
  const { lifeSettings } = await import('../workers3/quant-bot/lib/life-rules.js');
  const L = lifeSettings({});
  const st = (trades, pf, days = 12) => ({ trades, days, activeDays: days, pf, winRate: 0.5, pnl: 100 });
  const flag = { pass: false, cause: 'costs: doubled costs wipe it out' };
  assert.equal(shadowVerdict(st(25, 1.6), L).promote, true);
  assert.equal(shadowVerdict(st(25, 1.6), L, flag).promote, false);                 // 25 < 40
  assert.equal(shadowVerdict(st(40, 1.25), L, flag).promote, false);                // PF under 1.30
  assert.equal(shadowVerdict(st(12, 1.6, 30), L, flag).promote, false);             // no sessions shortcut
  assert.equal(shadowVerdict(st(40, 1.6), L, flag).overrode, true);
  assert.match(shadowVerdict(st(1, 1), L, flag).need, /at 40 trades with PF 1\.3, 30% won and a profit, from at least 5 different days \(stricter: the Critic flagged it, costs: doubled costs wipe it out\)/);
  assert.equal(shadowVerdict(st(25, 1.6), L, { pass: true }).promote, true);        // clean: the usual rule
  assert.deepEqual(criticOf({ critic_pass: 0, critic_cause: 'pbo: x', gate_pass: 1 }), { pass: false, cause: 'pbo: x', gate: true });
  assert.deepEqual(criticOf({}), { pass: null, cause: null, gate: null });
  // 2026-12-23: a near miss (the deflated Sharpe alone, at 0.1 or more) is judged like a Gate pass; anything else stays flagged.
  const dsr = (v, n = 1) => ({ gate_pass: 0, gate_n: n, gate_why: `deflated Sharpe ${v}, under 0.5 for the variants tried` });
  assert.deepEqual(criticOf(dsr('0.24')), { pass: null, cause: null, gate: true, nearMiss: true });
  assert.equal(criticOf(dsr('0.05')).pass, false, 'too far under: still flagged');
  assert.equal(criticOf(dsr('0.24', 2)).pass, false, 'two reasons: still flagged');
  assert.equal(criticOf({ gate_pass: 0, gate_n: 1, gate_why: 'profit factor 1.1, under 1.2' }).pass, false);
  assert.match(shadowVerdict(st(1, 1), L, criticOf(dsr('0.24'))).need, /near miss: only the luck test failed/);
  assert.doesNotMatch(shadowVerdict(st(1, 1), L, criticOf(dsr('0.24'))).need, /stricter/);
  assert.equal(CRITIC_OVERRIDE.tradesX, 2);

  setMode(conn, 'paper');
  addStrategy(conn, 'clean-1', { at: 100 }); addStrategy(conn, 'flag-1', { at: 101 }); addStrategy(conn, 'flag-2', { at: 102 });
  for (const id of ['flag-1', 'flag-2']) conn.prepare('UPDATE strategies SET gate = ? WHERE id = ?').run(JSON.stringify({ pass: true, reasons: [], critic: { pass: false, cause: 'regime: loses in chop', tests: [] } }), id);
  await admit(env, ny(FRI, '09:05'));
  earn(conn, 'clean-1'); earn(conn, 'flag-1');                                       // 25 trades, PF 1.6
  earn(conn, 'flag-2', { trades: 65, wins: 36, pf: 1.6 });                        // a flagged day strategy: 2 x 30 (D8)
  await admit(env, ny(FRI, '09:10'));
  assert.equal(stageOf(conn, 'clean-1'), 'paper');
  assert.equal(stageOf(conn, 'flag-1'), 'shadow');
  assert.equal(stageOf(conn, 'flag-2'), 'paper');
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'flag-2' AND why LIKE 'To a paper%'").get().why, /strong enough to override the Critic's flag \(regime: loses in chop\)/);
});

test('Batch 11 E1a: a Helios Gate failure still runs in shadow but never has an easier road to paper than a flagged pass', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, shadowVerdict, criticOf } = await life;
  const { lifeSettings } = await import('../workers3/quant-bot/lib/life-rules.js');
  const L = lifeSettings({});
  const failed = criticOf({ gate_pass: 0, gate_why: 'profit factor 0.9 under 1.2' });
  assert.deepEqual(failed, { pass: false, cause: 'it failed the Helios Gate (profit factor 0.9 under 1.2)', gate: false });
  assert.equal(criticOf({ gate_pass: 0, critic_pass: 0, critic_cause: 'c' }).cause, 'c');   // a Critic verdict, when present, speaks for itself
  const st = (trades, pf, days = 12) => ({ trades, days, activeDays: days, pf, winRate: 0.5, pnl: 100 });
  assert.equal(shadowVerdict(st(10, 1.6, 10), L, failed).promote, false);   // the old easy road: 10 sessions, 10 trades
  assert.equal(shadowVerdict(st(25, 1.6), L, failed).promote, false);       // 25 < 40 (swing: 2 x 20)
  assert.equal(shadowVerdict(st(40, 1.6), L, failed).promote, true);
  assert.match(shadowVerdict(st(1, 1), L, failed).need, /\(stricter: it failed the Helios Gate \(profit factor 0\.9 under 1\.2\)\)/);

  setMode(conn, 'paper');
  addStrategy(conn, 'gate-fail', { at: 100 });
  conn.prepare('UPDATE strategies SET gate = ? WHERE id = ?').run(JSON.stringify({ pass: false, reasons: ['profit factor 0.9 under 1.2'] }), 'gate-fail');
  await admit(env, ny(FRI, '09:05'));
  assert.equal(stageOf(conn, 'gate-fail'), 'shadow');                        // the playground stays open
  earn(conn, 'gate-fail', { trades: 12, wins: 7, days: 10 });
  await admit(env, ny(FRI, '09:10'));
  assert.equal(stageOf(conn, 'gate-fail'), 'shadow');                        // the sessions shortcut is closed to it
  earn(conn, 'gate-fail', { trades: 65, wins: 36, days: 14 });                   // a day strategy: 2 x 30
  await admit(env, ny(FRI, '09:15'));
  assert.equal(stageOf(conn, 'gate-fail'), 'paper');
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'gate-fail' AND why LIKE 'To a paper%'").get().why, /outweigh its Helios Gate failure/);
});

test('Batch 5 D8: promotion to paper follows the style (swing 20, day 30, scalp 100 or 10 sessions with 60), with a progress share for the tab', async () => {
  const { shadowVerdict, shadowView } = await life;
  const { lifeSettings, patchLife } = await import('../workers3/quant-bot/lib/life-rules.js');
  const L = lifeSettings({});
  const st = (trades, days = 5) => ({ trades, days, activeDays: days, pf: 1.5, winRate: 0.5, pnl: 50 });
  const swing = { horizon: 'swing', timeframe: '1d' }, day = { horizon: 'day', timeframe: '5m' }, scalp = { horizon: 'day', timeframe: '1m', style: 'scalp' };
  assert.equal(shadowVerdict(st(20), L, null, swing).promote, true);
  assert.equal(shadowVerdict(st(20), L, null, day).promote, false);
  assert.equal(shadowVerdict(st(30), L, null, day).promote, true);
  assert.equal(shadowVerdict(st(99), L, null, scalp).promote, false);
  assert.equal(shadowVerdict(st(100), L, null, scalp).promote, true);
  assert.equal(shadowVerdict(st(59, 12), L, null, scalp).promote, false);          // ten sessions, but under 60 trades
  assert.equal(shadowVerdict(st(60, 10), L, null, scalp).promote, true);
  assert.equal(shadowVerdict(st(10, 10), L, null, day).promote, true);             // day and swing keep 10 sessions with 10
  assert.match(shadowVerdict(st(1), L, null, scalp).need, /at 100 trades \(or 10 sessions and 60 trades\)/);
  assert.equal(shadowVerdict(st(1), L, null, scalp).style, 'scalp');
  assert.equal(shadowVerdict(st(15), L, null, day).progress, 0.5);
  assert.equal(shadowVerdict(st(30, 5), L, null, scalp).progress, 0.5);            // sessions 5/10 and trades 30/60: 0.5
  assert.equal(shadowVerdict(st(500), L, null, scalp).progress, 1);
  assert.equal(shadowVerdict(st(50), L, { pass: false, cause: 'x' }, scalp).progress, 0.25);   // flagged: 200 trades, no sessions route
  const P = patchLife({}, { shadow: { scalpTrades: 150, dayTrades: 40 } });
  assert.equal(shadowVerdict(st(120), P, null, scalp).promote, false);
  assert.equal(shadowVerdict(st(40), P, null, day).promote, true);
  assert.throws(() => patchLife({}, { shadow: { scalpTrades: 5 } }), /scalpTrades/);
  const v = shadowView(day, { days: 4, trades: 15, wins: 8, gross_win: 150, gross_loss: 100, pnl: 50 }, L, {});
  assert.equal(v.progress, 0.5);
  assert.equal(v.style, 'day');
});

test('Batch 7 F1: an invest strategy moves to paper at 8 shadow trades (or 30 sessions with 5), and is never stopped as too rare', async () => {
  const { shadowVerdict } = await life;
  const { lifeSettings, patchLife } = await import('../workers3/quant-bot/lib/life-rules.js');
  const L = lifeSettings({});
  const st = (trades, days = 5, over = {}) => ({ trades, days, activeDays: days, pf: 1.5, winRate: 0.5, pnl: 50, ...over });
  const invest = { horizon: 'invest', timeframe: '1d' };
  assert.equal(shadowVerdict(st(7), L, null, invest).promote, false);
  assert.equal(shadowVerdict(st(8), L, null, invest).promote, true);
  assert.equal(shadowVerdict(st(4, 40), L, null, invest).promote, false);           // 40 sessions, under 5 trades
  assert.equal(shadowVerdict(st(5, 30), L, null, invest).promote, true);
  assert.equal(shadowVerdict(st(5, 12), L, null, invest).promote, false);           // swing's 10 sessions do not apply
  assert.equal(shadowVerdict(st(2, 120, { pnl: 5 }), L, null, invest).stop, null);   // rare by design: never "too rare"
  assert.match(shadowVerdict(st(1), L, null, invest).need, /at 8 trades \(or 30 sessions and 5 trades\)/);
  assert.equal(shadowVerdict(st(4), L, null, invest).progress, 0.5);
  assert.equal(shadowVerdict(st(8), L, { pass: false, cause: 'x' }, invest).promote, false);   // flagged: 16 trades
  assert.equal(shadowVerdict(st(16), L, { pass: false, cause: 'x' }, invest).promote, true);
  assert.equal(shadowVerdict(st(20), L, null, { horizon: 'swing', timeframe: '1d' }).promote, true);   // swing unchanged
  assert.equal(shadowVerdict(st(2, 41), L, null, { horizon: 'swing', timeframe: '1d' }).stop, 'Stopped in shadow: too rare to judge (2 trades in 41 sessions)');
  assert.equal(shadowVerdict(st(10), patchLife({}, { shadow: { investTrades: 12 } }), null, invest).promote, false);
  assert.throws(() => patchLife({}, { shadow: { investTrades: 1 } }), /investTrades/);
});

test('Batch 5 D8: every paper strategy carries a live-readiness score and checklist; paper R uses the stop the order opened with', async (t) => {
  const { conn, request } = await fixture(t);
  const { tradesOf } = await life;
  addStrategy(conn, 'rd-1', { stage: 'paper' });
  addStrategy(conn, 'sh-1', { stage: 'shadow' });
  conn.prepare('INSERT INTO strategy_life (id, version, stage, since, trial_from, paper_days, trades, wins, gross_win, gross_loss, pnl, signals, matched, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('rd-1', 1, 'paper', 1, 0, 4, 3, 2, 30, 10, 20, 12, 12, 1);
  addTrade(conn, 'rd-1', 1, 15); addTrade(conn, 'rd-1', 2, 15); addTrade(conn, 'rd-1', 3, -10);
  // A trailed trade: opened with a $10 stop (stop0 90), the trail moved it to 99; R is +2 on the opening risk, not +20.
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,stop0,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('nc-tr', 'AMD', 'rd-1', 1, 'long', 'day', 1, 100, 99, 90, 130, 50, 50, 'closed', 'fixture', '{}');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('f-o-tr', 'nc-tr', 50, 1, 100.02, 'buy');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('f-c-tr', 'nc-tr', 51, 1, 120.02, 'sell');
  const tr = (await tradesOf({ prepare: (s) => ({ bind: (...a) => ({ all: async () => ({ results: conn.prepare(s).all(...a) }) }) }) }, 'rd-1', 1)).find((x) => x.id === 'nc-tr');
  assert.equal(Math.round(tr.r * 100) / 100, 2);
  const res = await request('/lifecycle');
  assert.equal(res.ok, true);
  const rd = res.strategies.find((s) => s.id === 'rd-1'), sh = res.strategies.find((s) => s.id === 'sh-1');
  assert.ok(rd.readiness && Array.isArray(rd.readiness.items), 'a paper strategy has readiness');
  assert.equal(sh.readiness, null);
  assert.equal(rd.readiness.ready, false);
  const it = (k) => rd.readiness.items.find((x) => x.key === k);
  assert.equal(it('trades').pass, false);                                   // 3 of the 30 a day strategy needs
  assert.match(it('trades').need, /30 for a day strategy/);
  assert.equal(it('missed').pass, true);                                    // 12 of 12 replayed signals caught
  assert.equal(it('losses').pass, null);                                    // one loss: too few to judge
  assert.equal(it('live').pass, null);
  assert.ok(rd.readiness.score > 0 && rd.readiness.score < 60, String(rd.readiness.score));
});

test('D9: Tony\'s Allow extended hours switch lets a strategy with extended sessions onto paper, and takes it back', async (t) => {
  const { liveStrategies } = await life;
  const { conn, env, request } = await fixture(t);
  const s = spec('night-owl', 1, { sessions: ['regular', 'overnight'] });
  conn.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('night-owl', 1, 'h-night', 'night-owl', 'paper', JSON.stringify(s), '{"pass":true}', '[]', '{}', 1, 1);
  addStrategy(conn, 'day-only', { stage: 'paper' });
  assert.deepEqual((await liveStrategies(env.DB)).map((r) => r.id).sort(), ['day-only'], 'overnight without the switch: not traded');
  const lc = await request('/lifecycle');
  const owl = lc.strategies.find((x) => x.id === 'night-owl');
  assert.deepEqual(owl.sessions, ['regular', 'overnight']); assert.deepEqual(owl.approvedSessions, []);
  assert.equal((await request('/strategies/sessions', { method: 'POST', body: { id: 'night-owl', sessions: ['lunch'] } })).status, 400);
  assert.equal((await request('/strategies/sessions', { method: 'POST', body: { id: 'nobody-here', sessions: ['overnight'] } })).status, 404);
  const on = await request('/strategies/sessions', { method: 'POST', body: { id: 'night-owl', sessions: ['overnight'], why: 'asked on the page' } });
  assert.equal(on.status, 200); assert.deepEqual(on.sessions, ['overnight']);
  assert.deepEqual((await liveStrategies(env.DB)).map((r) => r.id).sort(), ['day-only', 'night-owl'], 'approved: traded');
  assert.deepEqual((await request('/lifecycle')).strategies.find((x) => x.id === 'night-owl').approvedSessions, ['overnight']);
  assert.equal((await request('/strategies/sessions', { method: 'POST', body: { id: 'night-owl', sessions: ['overnight'] } })).unchanged, true, 'the same answer writes nothing');
  const ev = conn.prepare("SELECT why, kind FROM bot_events WHERE event_key LIKE 'sessions-night-owl-%' ORDER BY ts").all();
  assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'edit'); assert.match(ev[0].why, /^Tony allowed extended hours: overnight \(asked on the page\)$/);
  await request('/strategies/sessions', { method: 'POST', body: { id: 'night-owl', sessions: [] } });
  assert.deepEqual((await liveStrategies(env.DB)).map((r) => r.id).sort(), ['day-only'], 'taken back: regular hours only');
  assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM strategy_approvals").get().n, 0);
});

test('shadow writes (2026-12-08): one request a pass, only changed days written, drops and resets, a bad record refused alone, the cap, and a 304 when nothing changed', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { default: app } = await worker;
  for (const id of ['sa-one', 'sa-two', 'sa-three']) addStrategy(conn, id, { stage: 'shadow' });
  addStrategy(conn, 'sa-paper', { stage: 'paper' });
  const tr = (pnl) => ({ symbol: 'AMD', side: 'long', entry: 100, exit: 100 + pnl / 10, pnl, ret: pnl / 1000, reason: 'target' });
  const day = (d, pnl, trades = [tr(pnl)]) => ({ day: d, pnl, equity: pnl, trades, holding: [] });
  const batch = (records) => request('/shadow/days', { method: 'POST', body: { records } });
  // first pass: whole records (resets) for two strategies in ONE request; a third with a bad day is refused alone
  const first = await batch([{ id: 'sa-one', version: 1, days: [day(FRI, 10), day(MON, -4)], open: [], asOf: ny(MON, '15:00') },
    { id: 'sa-two', version: 1, days: [day(FRI, 5)], open: [], asOf: ny(MON, '15:00') },
    { id: 'sa-three', version: 1, days: [{ day: 'nope' }] }, { id: 'sa-none', version: 1, days: [] }]);
  assert.equal(first.status, 200);
  assert.deepEqual(first.results.map((r) => [r.id, r.ok, r.status || null]), [['sa-one', true, null], ['sa-two', true, null], ['sa-three', false, 400], ['sa-none', false, 404]]);
  const at = (id) => conn.prepare('SELECT day, at, pnl FROM shadow_days WHERE id = ? ORDER BY day').all(id).map((r) => ({ ...r }));
  assert.deepEqual(at('sa-one').map((r) => [r.day, r.pnl]), [[FRI, 10], [MON, -4]]);
  const kept = conn.prepare("SELECT days, trades, wins, gross_win, gross_loss, pnl, summary FROM shadow_open WHERE id = 'sa-one'").get();
  assert.deepEqual([kept.days, kept.trades, kept.wins, kept.gross_win, kept.gross_loss, kept.pnl], [2, 2, 1, 10, 4, 6]);
  assert.deepEqual(JSON.parse(kept.summary), { upDays: 1, activeDays: 2, daySq: 116, drawdown: 4, first: FRI, last: MON });
  // the next pass sends only Monday's change, with the summary of the whole record; Friday's row is not rewritten
  const friAt = at('sa-one')[0].at;
  const summary = { days: 2, upDays: 2, trades: 2, wins: 2, grossWin: 13, grossLoss: 0, pnl: 13, drawdown: 0, first: FRI, last: MON };
  const second = await batch([{ id: 'sa-one', version: 1, reset: false, days: [day(MON, 3)], drop: [], summary, open: [], asOf: ny(MON, '15:15') }]);
  assert.equal(second.results[0].ok, true);
  assert.deepEqual(at('sa-one').map((r) => [r.day, r.pnl]), [[FRI, 10], [MON, 3]]);
  assert.equal(at('sa-one')[0].at, friAt);
  assert.equal(conn.prepare("SELECT pnl FROM shadow_open WHERE id = 'sa-one'").get().pnl, 13);
  // changed days need their summary
  assert.equal((await batch([{ id: 'sa-one', version: 1, reset: false, days: [], open: [], asOf: ny(MON, '15:20') }])).results[0].status, 400);
  // a dropped day is deleted; an older pass never overwrites a newer one
  await batch([{ id: 'sa-one', version: 1, reset: false, days: [], drop: [FRI], summary: { ...summary, days: 1, first: MON }, open: [], asOf: ny(MON, '15:30') }]);
  assert.deepEqual(at('sa-one').map((r) => r.day), [MON]);
  await batch([{ id: 'sa-one', version: 1, days: [day(FRI, 99), day(MON, 99)], open: [], asOf: ny(MON, '15:10') }]);
  assert.deepEqual(at('sa-one').map((r) => [r.day, r.pnl]), [[MON, 3]]);
  // a reset replaces: a day it no longer carries goes
  await batch([{ id: 'sa-two', version: 1, days: [day(MON, 1)], open: [], asOf: ny(MON, '15:30') }]);
  assert.deepEqual(at('sa-two').map((r) => r.day), [MON]);
  // GET /shadow: the kept summary, then a 304 while nothing changes
  const get = (etag) => app.fetch(new Request('https://example.com/shadow', { headers: { authorization: 'Bearer ' + key, ...(etag ? { 'if-none-match': etag } : {}) } }), env);
  const r1 = await get();
  const body = await r1.json(), tag = r1.headers.get('etag');
  const one = body.strategies.find((s) => s.id === 'sa-one');
  assert.equal(one.summary.pnl, 13); assert.equal(one.summary.days, 1); assert.equal(one.days.length, 1); assert.equal(body.cap, 400);   // the summary the PC sent
  assert.equal((await get(tag)).status, 304); assert.equal((await get('W/' + tag)).status, 304);   // weak: what a browser gets back once Cloudflare compressed it
  await batch([{ id: 'sa-two', version: 1, days: [day(MON, 2)], open: [], asOf: ny(MON, '15:45') }]);
  assert.equal((await get(tag)).status, 200);
  // GET /shadow/list: every twin and the shadow strategies, oldest first, with specs
  const list = await request('/shadow/list');
  assert.deepEqual(list.strategies.map((s) => [s.id, s.stage]), [['sa-paper', 'paper'], ['sa-one', 'shadow'], ['sa-three', 'shadow'], ['sa-two', 'shadow']]);
  assert.ok(list.strategies.every((s) => s.spec && s.spec.universe && Array.isArray(s.symbols)));
  assert.deepEqual(list.waiting, []);
});

test('shadow cap: past SHADOW_CAP shadow strategies, the newest wait their turn (twins never count)', async (t) => {
  const { conn, request } = await fixture(t);
  const { SHADOW_CAP } = await import('../workers3/quant-bot/lib/shadow.js');
  assert.equal(SHADOW_CAP, 400);
  for (let i = 0; i < SHADOW_CAP + 3; i++) addStrategy(conn, 'cap-' + String(i).padStart(3, '0'), { stage: 'shadow', at: 1000 + i });
  addStrategy(conn, 'cap-paper', { stage: 'paper', at: 99999 });
  const list = await request('/shadow/list');
  assert.equal(list.strategies.filter((s) => s.stage === 'shadow').length, SHADOW_CAP);
  assert.ok(list.strategies.some((s) => s.id === 'cap-paper'));
  assert.deepEqual(list.waiting, ['cap-400', 'cap-401', 'cap-402']);
});

test('Batch 11 E1d: the luck check keeps only shadow records that stand out from every record racing (Benjamini-Hochberg)', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, luckP, luckCheck, shadowStats } = await life;
  // twelve active days whose spread is `noise` times their mean
  const st = (trades, wins, gw, gl, noise = 0.5) => { const m = (gw - gl) / 12; return shadowStats({ days: 12, trades, wins, gross_win: gw, gross_loss: gl, pnl: gw - gl, active_days: 12, day_sq: 12 * m * m + 11 * (noise * m) ** 2 }); };
  assert.equal(luckP(st(0, 0, 0, 0)), 1);
  assert.equal(luckP(st(10, 0, 0, 50)), 1);
  assert.ok(luckP(st(37, 35, 200, 10)) < 1e-4);                 // nearly every trade won with fair payoffs: no luck
  const coin = luckP(st(40, 20, 101, 100));                       // even payoffs, half won: a coin
  assert.ok(coin > 0.4 && coin < 0.7, String(coin));
  assert.ok(luckP(st(400, 260, 300, 100, 5)) > 0.2);              // many wins, but the days themselves swing too much (HR2)
  const many = Array.from({ length: 50 }, (_, i) => ({ key: 'n' + i, st: st(25, 13, 110, 100) }));
  const strong = { key: 'strong', st: st(60, 45, 300, 100) };
  const out = luckCheck([...many, strong], 0.2);
  assert.equal(out.get('strong').pass, true);
  assert.equal(out.get('n0').pass, false);
  assert.equal(luckCheck(many, 1).get('n0').pass, true);          // 1 turns the check off

  setMode(conn, 'paper', { slots: { day: 12 } });
  for (let i = 0; i < 20; i++) addStrategy(conn, 'race-' + i, { at: 100 + i });
  await admit(env, ny(FRI, '09:05'));
  for (let i = 0; i < 19; i++) earn(conn, 'race-' + i, { trades: 31, wins: 13, pf: 1.2, noise: 8 });   // meets the counts, looks like noise
  earn(conn, 'race-19', { trades: 80, wins: 56, pf: 3 });
  const moved = (await admit(env, ny(FRI, '09:10'))).filter((m) => m[2] === 'paper');
  assert.deepEqual(moved, [['race-19', 1, 'paper']]);
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'race-19' AND why LIKE 'To a paper%'").get().why, /luck check p .+ among 20 racing/);
  const view = await (async () => { const { getLifecycle } = await life; return (await getLifecycle(env)).json(); })();
  const r0 = view.strategies.find((x) => x.id === 'race-0');
  assert.equal(r0.shadow.ready, false); assert.equal(r0.shadow.waitingOnLuck, true); assert.match(r0.shadow.need, /the luck check/);
  const { lifeSettings, patchLife } = await import('../workers3/quant-bot/lib/life-rules.js');
  assert.equal(lifeSettings({}).shadow.luckFdr, 0.2);
  assert.throws(() => patchLife({}, { shadow: { luckFdr: 0 } }), /from 0\.01 to 1/);
});

test('Batch 16 HR2: one signal on every ticker is one event: a one-day burst never reaches paper, and empty records do not raise the bar', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, luckCheck, luckP, shadowStats, shadowVerdict } = await life;
  const { lifeSettings, patchLife } = await import('../workers3/quant-bot/lib/life-rules.js');
  // December 9: a SOXX signal at 2:05 PM on 37 tickers, 35 won. Three sessions on record, one day with trades.
  setMode(conn, 'paper', { slots: { day: 12 } });
  for (const id of ['burst', 'steady', 'old-host', 'empty-1', 'empty-2']) addStrategy(conn, id, { at: 100 });
  await admit(env, ny(FRI, '09:05'));
  earn(conn, 'burst', { trades: 37, wins: 35, pf: 10, days: 3, activeDays: 1 });
  earn(conn, 'steady', { trades: 60, wins: 40, pf: 2.5, days: 9, activeDays: 8 });
  earn(conn, 'old-host', { trades: 60, wins: 45, pf: 3 });
  conn.prepare("UPDATE shadow_open SET summary = ? WHERE id = 'old-host'").run(JSON.stringify({ upDays: 8, drawdown: 1 }));   // its host has not sent the day counts yet
  assert.deepEqual((await admit(env, ny(FRI, '09:10'))).filter((m) => m[2] === 'paper'), [['steady', 1, 'paper']]);
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'steady' AND why LIKE 'To a paper%'").get().why, /60 shadow trades in 9 sessions \(8 with a trade\).+among 1 racing/);
  // a one-day crash is one event too: it does not stop a strategy
  const crash = shadowStats({ days: 12, trades: 37, wins: 1, gross_win: 1, gross_loss: 80, pnl: -79, active_days: 1, day_sq: 6241 });
  assert.equal(shadowVerdict(crash, lifeSettings({})).stop, null);
  assert.match(shadowVerdict({ ...crash, activeDays: 6 }, lifeSettings({})).stop, /^Stopped in shadow/);
  // records that have not met the counts do not race
  const good = shadowStats({ days: 12, trades: 60, wins: 38, gross_win: 180, gross_loss: 100, pnl: 80, active_days: 12, day_sq: 12 * (80 / 12) ** 2 + 11 * (1.4 * 80 / 12) ** 2 });
  const none = Array.from({ length: 90 }, (_, i) => ({ key: 'e' + i, st: shadowStats(null), judged: false }));
  assert.ok(luckP(good) < 0.2 && luckP(good) > 0.2 / 91, String(luckP(good)));
  assert.equal(luckCheck([{ key: 'good', st: good, judged: true }, ...none]).get('good').pass, true);
  assert.equal(luckCheck([{ key: 'good', st: good, judged: true }, ...none]).get('e0').pass, false);
  assert.equal(lifeSettings({}).shadow.minDays, 5);
  assert.throws(() => patchLife({}, { shadow: { minDays: 1 } }), /from 2 to 60/);
});

// Batch 11 E6 (A1-Priv docs/TradeHub/cortex-evolve.md): a change is kept only while it holds up. A kept strategy that got
// worse (Welch's test on its last trades) is stopped; a new version that is stopped hands the slot back to the version
// it replaced, whose own record carries on.
test('E6: a kept strategy that got worse is stopped on a Welch test, and the t tail is right', async () => {
  const { tLower, gotWorse, killReason, statsOf, lifeSettings } = await life;
  assert.equal(tLower(-1.812, 10).toFixed(3), '0.050'); assert.equal(tLower(2.086, 20).toFixed(3), '0.975'); assert.equal(tLower(0, 5), 0.5);
  const good = Array.from({ length: 40 }, (_, i) => (i % 2 ? 1.2 : -0.4)), worse = Array.from({ length: 20 }, (_, i) => (i % 2 ? 0.6 : -0.7));
  const w = gotWorse([...good, ...worse], 20);
  assert.ok(w.p < 0.05 && w.recent < 0 && w.before > 0.3, JSON.stringify(w));
  assert.ok(gotWorse([...good, ...good.slice(0, 20)], 20).p > 0.4, 'the same trades: no decline');
  assert.equal(gotWorse(good.slice(0, 30), 20), null, 'under 20 earlier trades: no test');
  const L = lifeSettings(), limits = { maxDeployed: 3000, styleShare: { day: 0.5 } };
  const trades = [...good, ...worse].map((r, i) => ({ id: i, at: i, pnl: r * 10, r }));
  const st = statsOf(trades);
  const row = (stage) => ({ spec: { horizon: 'day' }, report: {}, signals: 0, matched: 0, stage });
  assert.match(killReason(st, row('active'), L, limits), /^Stopped: it got worse: its last 20 trades averaged -0\.05 R against 0\.40 R before \(a drop that big by chance: p 0\.0\d\d\)/);
  assert.equal(killReason(st, row('paper'), L, limits), null, 'a trial is judged by its trial rules, not this one');
  const better = statsOf([...worse, ...good].map((r, i) => ({ id: i, at: i, pnl: r * 10, r })));
  assert.equal(killReason(better, row('active'), L, limits), null, 'an improving record is never stopped on it');
});

test('E6: a new version that fails hands the slot back to the version it replaced, with its record carrying on', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, review, revertParent } = await life;
  setMode(conn, 'paper', ONE_DESK);
  addStrategy(conn, 'rev-a', { at: 100 });
  await toPaper(conn, env, ['rev-a'], ny(FRI, '09:05'));
  assert.equal(stageOf(conn, 'rev-a'), 'paper');
  const v1From = conn.prepare("SELECT trial_from FROM strategy_life WHERE id = 'rev-a' AND version = 1").get().trial_from;
  for (let i = 0; i < 3; i++) addTrade(conn, 'rev-a', i, 15);
  addStrategy(conn, 'rev-a', { version: 2, at: 500 });
  await admit(env, ny(MON, '09:10'));
  earn(conn, 'rev-a', { version: 2, pf: 2 });
  await admit(env, ny(MON, '09:15'));
  assert.equal(stageOf(conn, 'rev-a', 1), 'retired'); assert.equal(stageOf(conn, 'rev-a', 2), 'paper');
  assert.equal(conn.prepare("SELECT prior_stage FROM strategy_life WHERE id = 'rev-a' AND version = 1").get().prior_stage, 'paper', 'the replaced version remembers its stage');
  for (let i = 0; i < 20; i++) addTrade(conn, 'rev-a', 100 + i, i % 2 ? 5 : -10, { version: 2, at: ny(MON, '10:00') });
  const out = await review(env, ny(MON, '16:10'), { force: true });
  const v2 = out.strategies.find((s) => s.id === 'rev-a' && s.version === 2);
  assert.equal(v2.stage, 'shadow', JSON.stringify(v2));
  assert.deepEqual(v2.reverted, { id: 'rev-a', version: 1, stage: 'paper' });
  assert.equal(stageOf(conn, 'rev-a', 1), 'paper');
  const l1 = conn.prepare("SELECT trial_from, prior_stage FROM strategy_life WHERE id = 'rev-a' AND version = 1").get();
  assert.equal(l1.trial_from, v1From, 'its trial record carries on: its earlier trades still count'); assert.equal(l1.prior_stage, null);
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE strategy = 'rev-a' AND version = 1 ORDER BY id DESC").get().why, /^Back in place of version 2, which did not hold up; its own trial record carries on/);
  assert.equal(await revertParent(env.DB, { id: 'rev-a', version: 2 }, ny(MON, '16:20')), null, 'once only: version 1 already runs');
  // a version replaced over 90 days ago stays retired; so does one retired for any other reason
  addStrategy(conn, 'rev-b', { stage: 'retired', at: 1 }); addStrategy(conn, 'rev-b', { version: 2, stage: 'killed', at: 2 });
  conn.prepare("INSERT INTO strategy_life (id, version, stage, since, prior_stage, why, updated) VALUES ('rev-b', 1, 'retired', 1, 'active', 'Replaced by version 2; its open positions keep their own stop and exits', ?)").run(ny(MON, '09:00') - 91 * 864e5);
  assert.equal(await revertParent(env.DB, { id: 'rev-b', version: 2 }, ny(MON, '16:20')), null);
  conn.prepare("UPDATE strategy_life SET updated = ? WHERE id = 'rev-b'").run(ny(MON, '09:00'));
  assert.deepEqual(await revertParent(env.DB, { id: 'rev-b', version: 2 }, ny(MON, '16:20')), { id: 'rev-b', version: 1, stage: 'active' }, 'a kept version comes back kept');
  addStrategy(conn, 'rev-c', { stage: 'retired', at: 1 }); addStrategy(conn, 'rev-c', { version: 2, stage: 'killed', at: 2 });
  conn.prepare("INSERT INTO strategy_life (id, version, stage, since, why, updated) VALUES ('rev-c', 1, 'retired', 1, 'Stopped: the trial did not earn its place', ?)").run(ny(MON, '09:00'));
  assert.equal(await revertParent(env.DB, { id: 'rev-c', version: 2 }, ny(MON, '16:20')), null);
});

test('Shadow trials (2026-12-17): the Scanner\'s day signals with and without the session rule race in shadow, only the better one reaches paper; streak fades never do', async (t) => {
  const { conn, DB, env, request } = await fixture(t, { trials: true });
  const { admit, review } = await life;
  const { scannerLanes, againstSession } = await import('../workers3/quant-bot/lib/scanner.js');
  const IDS = ['scanner-session-any', 'scanner-session-with', 'streak-fade-1d', 'streak-fade-5d'], stageOf = (id) => conn.prepare('SELECT stage FROM strategies WHERE id = ?').get(id).stage;
  setMode(conn, 'paper');
  // listed for the PC with their specs; nothing trades them
  const list = await request('/shadow/list');
  assert.deepEqual(list.strategies.filter((s) => s.spec.record).map((s) => s.id).sort(), IDS);
  assert.ok(!(await scannerLanes(DB)).some((l) => IDS.includes(l.id)));
  assert.deepEqual(await admit(env, ny(MON, '09:05')), []);
  // the rule: only the 'with' lane refuses, and only a trade against the day
  const lane = (session) => ({ spec: { scanner: { session } } }), c = (side) => ({ side: 'short', today: { side, tape: 'rally' } });
  assert.match(againstSession(lane('with'), c('against')), /against this short, and this lane only trades with the day$/);
  assert.equal(againstSession(lane('with'), c('with')), null); assert.equal(againstSession(lane('any'), c('against')), null);
  assert.equal(againstSession(lane('with'), { side: 'short', today: null }), null); assert.equal(againstSession({ spec: {} }, c('against')), null);
  // one proved, its rival still unjudged: both wait
  earn(conn, 'scanner-session-any', { trades: 60, wins: 36, pf: 1.5, days: 12 });
  earn(conn, 'scanner-session-with', { trades: 3, wins: 2, pf: 1.5, days: 2 });
  earn(conn, 'streak-fade-1d', { trades: 90, wins: 60, pf: 2.2, days: 25 }); conn.exec("UPDATE shadow_open SET intraday_verified = 1 WHERE id LIKE 'streak-%'");
  assert.deepEqual(await admit(env, ny(MON, '09:10')), []);
  // both proved: the better one goes, the other stays in shadow, and the fade never goes
  earn(conn, 'scanner-session-with', { trades: 60, wins: 40, pf: 1.9, days: 12 });
  assert.deepEqual(await admit(env, ny(MON, '09:15')), [['scanner-session-with', 1, 'paper']]);
  assert.deepEqual(await admit(env, ny(MON, '09:20')), []);
  assert.equal(stageOf('scanner-session-any'), 'shadow'); assert.equal(stageOf('streak-fade-1d'), 'shadow');
  assert.ok((await scannerLanes(DB)).some((l) => l.id === 'scanner-session-with'));
  const row = (await request('/lifecycle')).strategies.find((x) => x.id === 'streak-fade-1d');
  assert.equal(row.shadow.ready, false); assert.match(row.shadow.paperBlock, /^Shadow only: it holds shorts overnight/);
  // a losing one is stopped on evidence
  earn(conn, 'streak-fade-5d', { trades: 400, wins: 120, pf: 0.5, days: 40 }); conn.exec("UPDATE shadow_open SET intraday_verified = 1 WHERE id LIKE 'streak-%'");
  await review(env, ny(MON, '16:20'));
  assert.ok(['killed', 'retired'].includes(stageOf('streak-fade-5d')), stageOf('streak-fade-5d'));
});

test('Shadow trials: a streak fade\'s record takes shorts held overnight, and nothing but shorts', async (t) => {
  const { request } = await fixture(t, { trials: true });
  const tr = (side) => ({ symbol: 'PEP', side, shares: 6, entry: 150, exit: 149, entryT: ny(FRI, '16:00'), exitT: ny(MON, '16:00'), pnl: 5.4, ret: 0.006, reason: 'time' });
  const rec = (side) => ({ id: 'streak-fade-1d', version: 1, asOf: ny(MON, '16:30'), live: false, open: [], days: [{ day: MON, pnl: 5.4, equity: 5.4, trades: [tr(side)], holding: [] }] });
  assert.equal((await request('/shadow/days', { method: 'POST', body: rec('long') })).status, 400);
  assert.equal((await request('/shadow/days', { method: 'POST', body: rec('short') })).status, 200);
  const s = (await request('/shadow')).strategies.find((x) => x.id === 'streak-fade-1d');
  assert.equal(s.summary.trades, 1);
});

test('2026-12-31: the page counts a trade as soon as it closes, a stopped strategy keeps the result of a trade it still held, and the book adds up to the Paper Journal', async (t) => {
  const { conn, env, request } = await fixture(t);
  const { review } = await life;
  setMode(conn, 'paper');
  addStrategy(conn, 'runner', { stage: 'paper' }); addStrategy(conn, 'gone', { stage: 'retired' });
  conn.prepare("INSERT INTO strategy_life (id, version, stage, since, updated, trades, pnl) VALUES ('gone', 1, 'retired', 1, 1, 0, 0)").run();
  addTrade(conn, 'runner', 0, 5); addTrade(conn, 'runner', 1, -2); addTrade(conn, 'gone', 2, 1.89);
  addTrade(conn, 'runner', 3, 40);   // still open, with profit locked in on it: never counted as closed
  conn.prepare("DELETE FROM bot_fills WHERE side = 'sell' AND price = 140").run();
  conn.prepare("UPDATE bot_order_intents SET status = 'held', order_body = ? WHERE client_id = (SELECT client_id FROM bot_order_intents WHERE strategy = 'runner' ORDER BY requested DESC LIMIT 1)")
    .run(JSON.stringify({ locks: [{ n: 1, from: 1, banked: 27.16 }] }));
  const view = await request('/lifecycle'), by = (id) => view.strategies.find((x) => x.id === id);
  assert.deepEqual([by('runner').trades, by('runner').pnl, by('runner').winRate, by('runner').open, by('runner').lockedIn], [2, 3, 0.5, 1, 27.16]);
  assert.deepEqual([by('gone').trades, by('gone').pnl, by('gone').inactive], [1, 1.89, true]);
  assert.deepEqual(view.book, { trades: 3, closed: 4.89, open: 1, lockedIn: 27.16 });
  await review(env, ny(MON, '16:06'));
  const row = conn.prepare("SELECT trades, wins, pnl FROM strategy_life WHERE id = 'gone'").get();
  assert.deepEqual([row.trades, row.wins, row.pnl], [1, 1, 1.89]);
  assert.equal(stageOf(conn, 'gone'), 'retired');
});

test('Off paper, back in shadow (Tony 2027-01-01): a fresh record, open trades left alone, and the paper place is earned again on new trades only', async (t) => {
  const { conn, env } = await fixture(t);
  const { admit, review } = await life;
  setMode(conn, 'paper');
  const one = (sql, ...a) => conn.prepare(sql).get(...a);
  addStrategy(conn, 'returner', { stage: 'paper' });
  for (let i = 0; i < 20; i++) addTrade(conn, 'returner', i, i < 8 ? 5 : -5);
  // its uncapped twin looks great: that record must not carry it straight back
  earn(conn, 'returner', { pf: 4 });
  conn.prepare("INSERT INTO shadow_days (id, version, day, at, trades, wins, pnl, equity, body) VALUES ('returner', 1, ?, 1, 3, 3, 30, 30, '{}')").run(FRI);
  const out = (await review(env, ny(FRI, '13:06'))).strategies.find((x) => x.id === 'returner');
  assert.equal(out.stage, 'shadow'); assert.equal(out.offPaper, true);
  const l = one("SELECT * FROM strategy_life WHERE id = 'returner'");
  assert.match(l.why, /^Stopped: the trial did not earn its place: .*20 trades.*; back in shadow with a fresh record, and it can earn its paper place again$/);
  assert.deepEqual([l.stage, l.trades, l.signals, l.paper_days, l.conviction, l.size_x, l.trial_from, l.since], ['shadow', 0, 0, 0, 0, 1, null, ny(FRI, '13:06')]);
  assert.equal(one("SELECT COUNT(*) AS n FROM shadow_open WHERE id = 'returner'").n + one("SELECT COUNT(*) AS n FROM shadow_days WHERE id = 'returner'").n, 0);
  assert.equal(one("SELECT COUNT(*) AS n FROM bot_order_intents WHERE strategy = 'returner'").n, 20, 'its paper trades stay in the Journal');
  assert.deepEqual(await admit(env, ny(MON, '09:05')), [], 'nothing new earned: it does not bounce back');
  earn(conn, 'returner', { pf: 2 });
  assert.ok((await admit(env, ny(MON, '09:10'))).some((m) => m[0] === 'returner' && m[2] === 'paper'), 'new shadow trades earn its place again');
  cover(conn, MON);
  const again = (await review(env, ny(MON, '16:06'))).strategies.find((x) => x.id === 'returner');
  assert.equal(again.stage, 'paper'); assert.equal(again.trades, 0, 'the old losing trades no longer count');
});
test('Off paper: a strategy with a newer version waiting in shadow stops, and the newer one carries on; a plain Scanner lane stops as before', async (t) => {
  const { conn, env } = await fixture(t);
  const { review } = await life;
  setMode(conn, 'paper');
  addStrategy(conn, 'older', { stage: 'paper' }); addStrategy(conn, 'older', { version: 2, stage: 'shadow', at: 900 });
  for (let i = 0; i < 20; i++) addTrade(conn, 'older', i, i < 8 ? 5 : -5);
  await review(env, ny(FRI, '13:06'));
  assert.equal(stageOf(conn, 'older', 1), 'retired'); assert.equal(stageOf(conn, 'older', 2), 'shadow');
  assert.match(conn.prepare("SELECT why FROM strategy_life WHERE id = 'older' AND version = 1").get().why, /; version 2 carries on in shadow$/);
  const { reactivateTo } = await life;
  assert.equal(reactivateTo({ source: 'scanner' }), 'paper');
});
test('A paper trial with few trades: an invest strategy is never stopped as too rare; every other desk is; a losing one still is', async () => {
  const { trialVerdict } = await life, { LIFE_DEFAULTS: L } = await import('../workers3/quant-bot/lib/life-rules.js');
  const few = { trades: 3, wins: 1, winRate: 0.33, pf: 1, meanR: 0 };
  assert.equal(trialVerdict(few, 500, L, { horizon: 'invest', timeframe: '1w' }), null);
  assert.match(trialVerdict(few, 60, L, { horizon: 'swing', timeframe: '1d' }).why, /too rare/);
  assert.equal(trialVerdict({ trades: 20, wins: 6, winRate: 0.3, pf: 0.7, meanR: -0.2 }, 90, L, { horizon: 'invest', timeframe: '1w' }).stage, 'retired');
});
test('Off paper reads as such in the alerts and on the Desk, never as a new shadow strategy', async () => {
  const { leftPaper, BACK_IN_SHADOW } = await import('../workers3/quant-bot/lib/life-rules.js');
  assert.equal(leftPaper('shadow', 'Made room for x: 0 paper trades' + BACK_IN_SHADOW), true);
  assert.equal(leftPaper('shadow', 'Into shadow on 2027-01-04'), false); assert.equal(leftPaper('retired', BACK_IN_SHADOW), false);
});

test('32 strategies (Tony 2027-01-01: Day 10, Swing 10, Scalp 10, Invest 2): all run, and the review costs the same few queries as for 7', async (t) => {
  const counted = async (n) => {
    const { conn, env } = await fixture(t), { review, liveStrategies, MAX_LIVE } = await life;
    setMode(conn, 'paper');
    for (let i = 0; i < n; i++) { addStrategy(conn, 'many-' + i, { stage: 'paper', at: i + 1 }); for (let k = 0; k < 3; k++) addTrade(conn, 'many-' + i, i * 10 + k, k ? 5 : -5); }
    assert.equal(MAX_LIVE, 32);
    assert.equal((await liveStrategies(env.DB)).length, n);
    let q = 0; const DB = { prepare: (x) => { q++; return env.DB.prepare(x); }, batch: env.DB.batch };
    const out = await review({ ...env, DB }, ny(FRI, '13:06'));
    assert.equal(out.strategies.filter((x) => x.id.startsWith('many-') && x.trades === 3).length, n);
    assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM strategy_life WHERE id LIKE 'many-%' AND trades = 3 AND paper_days = 1 AND last_day = ?").get(FRI).n, n);
    return q;
  };
  const few = await counted(7), many = await counted(32);
  assert.equal(many, few); assert.ok(many < 25, many + ' queries');
});
test('32 strategies: a busy minute goes out in packs of 8, each strategy once a group, held positions once; a quiet one as before', async () => {
  const { packsOf, PACK } = await import('../workers3/quant-bot/lib/paper-tick.js');
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: 'p' + i, spec: { timeframe: i < 10 ? '1d' : ['1m', '5m', '5m', '15m'][i % 4], entry: { all: [{ ind: 'close', op: '>', value: 1 }] }, exit: { any: [{ stop: 'atr', value: 2 }] } } })), held = [{ id: 'h' }], groups = [['A'], ['B'], ['C'], ['D']];
  const at = (m) => ({ date: FRI, minutes: m, openMin: 570 });
  const busy = packsOf(groups, rows, held, at(631)), A = busy.filter(([g]) => g[0] === 'A');
  assert.equal(PACK, 8); assert.ok(busy.length <= 16); assert.ok(busy.every(([, pack]) => pack.length <= PACK));
  assert.deepEqual(A.flatMap(([, pack]) => pack.map((r) => r.id)).sort(), rows.slice(10).map((r) => r.id).sort());
  assert.deepEqual(A.map(([, , own]) => own.length), [1, 0, 0]);
  const quiet = packsOf(groups, rows, held, at(633));
  assert.equal(quiet.length, 4); assert.equal(quiet[0][1], rows); assert.equal(quiet[0][2], held);
});

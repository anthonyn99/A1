// Graded forecasts (Batch 16 HR5; A1-Priv docs/TradeHub/helios-refine-6.md): workers3/quant-bot/lib/forecasts.js on a REAL
// SQLite D1 with every migration. A forecast is stored once and never rewritten, graded once, and earns no weight until
// its own record beats the plain average.
//
// Run: node --test tests/quant-bot-forecasts.test.js
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
const load = (p) => import(pathToFileURL(path.join(WDIR, p)).href);
const NOW = Date.parse('2026-12-17T22:00:00Z');
async function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a), async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; }, async run() { return { meta: { changes: Number(sql.prepare(q).run(...args).changes) } }; } });
  // D1's batch answers each statement with its rows.
  const env = { DB: { prepare: (q) => stmt(q), batch: async (l) => { const out = []; for (const s of l) out.push(await s.all()); return out; } } };
  const F = await load('lib/forecasts.js');
  F.resetLeanMemo();
  const j = async (p) => (await p).json(), url = (q = '') => new URL('https://x/forecasts' + q);
  return { sql, env, F, post: (b, now = NOW) => j(F.postForecasts(env, b, now)), get: (q) => j(F.getForecasts(env, url(q), NOW)) };
}
const day = (i) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
const row = (d, o = {}) => ({ id: `${d}:days:sp100`, day: d, kind: 'days', key: 'sp100', sym: 'SPY', bucket: 'sp100', past: 5, f1: 0.004, f5: 0.01, f20: -0.01, b1: 0.0005, b5: 0.002, b20: 0.01, ...o });

test('a forecast is stored once and graded once; nothing rewrites it', async () => {
  const f = await fixture();
  assert.equal((await f.post({ rows: [row(day(0))] })).ok, true);
  await f.post({ rows: [row(day(0), { f1: -0.9 })] });
  assert.equal(f.sql.prepare('SELECT f1 FROM market_forecasts').get().f1, 0.004, 'the first numbers stay');
  assert.equal((await f.get('?open=1')).rows.length, 0, 'older than 60 days: no longer graded');
  const d = '2026-12-10'; await f.post({ rows: [row(d)] });
  assert.equal((await f.get('?open=1')).rows.length, 1);
  await f.post({ grades: [{ id: `${d}:days:sp100`, a1: 0.01 }] });
  await f.post({ grades: [{ id: `${d}:days:sp100`, a1: -0.5, a5: 0.02 }] });
  assert.deepEqual({ ...f.sql.prepare('SELECT a1, a5, a20 FROM market_forecasts WHERE day = ?').get(d) }, { a1: 0.01, a5: 0.02, a20: null });
  const v = await f.get();
  assert.deepEqual([v.record.days.sp100[1].n, v.record.days.sp100[1].right, v.record.days.sp100[1].plain, v.record.days.sp100[1].weight], [1, 1, 1, 0]);
  assert.equal(v.day, d); assert.equal(v.newest.length, 1);
});

test('a forecast that arrives graded, or with a wrong id or a mad move, is refused', async () => {
  const f = await fixture();
  for (const bad of [{ a1: 0.01 }, { id: 'x' }, { f1: 9 }, { kind: 'guess' }, { src: 'mine' }, { day: 'today' }]) assert.equal((await f.post({ rows: [row(day(0), bad)] })).ok, false, JSON.stringify(bad));
  assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM market_forecasts').get().n, 0);
});

test('weight: none before 60 graded days, none without an edge, some with a real one', async () => {
  const f = await fixture();
  const grade = async (n, act) => { const rows = Array.from({ length: n }, (_, i) => row(day(i))); await f.post({ rows }); return (await f.post({ grades: rows.map((r, i) => ({ id: r.id, a1: act(i) })) })).view.record.days.sp100[1]; };
  const early = await grade(30, (i) => 0.004 + (i % 3) * 0.001);
  assert.ok(early.t > 2 && early.weight === 0, 'a lucky month counts for nothing');
  const good = await grade(80, (i) => 0.004 + (i % 3) * 0.001);
  assert.equal(good.days, 80); assert.ok(good.weight > 0);
  const g = await fixture(), rows = Array.from({ length: 120 }, (_, i) => row(day(i)));
  await g.post({ rows }); const r = (await g.post({ grades: rows.map((x, i) => ({ id: x.id, a1: 0.0005 + (i % 2 ? 0.01 : -0.0099) })) })).view.record.days.sp100[1];
  assert.equal(r.weight, 0, 'right half the time is no edge, however many days');
});

test('the seven-year test never counts in the live record, but gives backtests their series', async () => {
  const f = await fixture();
  const rows = [row(day(0), { src: 'replay', a1: 0.01, a5: 0.01, a20: 0.01 }), row(day(1), { src: 'replay' })];
  const v = (await f.post({ rows, replay: { years: 10, days: { sp100: { 1: { n: 1700, right: 860 } } } } })).view;
  assert.deepEqual(v.record, { days: {}, streak: {} }); assert.equal(v.replay.years, 10);
  await f.post({ rows: [row('2026-12-16')] });
  const { lean } = await f.get('?series=1');
  assert.deepEqual(lean.days, [day(0), day(1), '2026-12-16']); assert.ok(Math.abs(lean[1][0] - 0.0035) < 1e-9); assert.ok(lean[20][0] < 0);
  assert.equal((await f.F.leanNow(f.env.DB, NOW)).days.length, 3);
});

test('a rule on the forecast: the bot and the backtest read the day before inside a session, and no forecast means no trade', async () => {
  const M = await load('core/market-forecast.js'), { evalLast } = await load('core/live-eval.js');
  const ny = (d, hm) => Date.parse(`${d}T${hm}:00-05:00`), lean = { days: ['2026-12-15', '2026-12-16'], 1: [-0.01, 0.01], 5: [null, 0.02], 20: [0, 0] };
  const five = [ny('2026-12-16', '10:00'), ny('2026-12-17', '09:30'), ny('2026-12-17', '10:00')].map((t) => ({ t }));
  assert.deepEqual(M.leanOn(five, lean, true)[1], [-0.01, 0.01, 0.01]);
  assert.deepEqual(M.leanOn([{ t: ny('2026-12-16', '00:00') }, { t: ny('2026-12-17', '00:00') }], lean, false)[1], [0.01, null]);
  assert.deepEqual(M.leanOn([{ t: ny('2026-12-24', '10:00') }], lean, true)[1], [null], 'a forecast a week old is none');
  const bars = Array.from({ length: 80 }, (_, i) => { const t = ny('2026-12-16', '00:00') - (79 - i) * 86_400_000; return { t, o: 100, h: 101, l: 99, c: 100, v: 1e6 }; });
  const spec = { timeframe: '1d', horizon: 'swing', side: 'long', entry: { all: [{ ind: 'forecast.market', args: ['1'], op: '>', than: 0 }] }, exit: { any: [{ bars: 1 }] } };
  assert.equal(evalLast(spec, bars, { lean }).fire, true);
  assert.equal(evalLast(spec, bars, { lean: { ...lean, 1: [0.01, -0.01] } }).fire, false);
  assert.equal(evalLast(spec, bars, {}).fire, false);
});

test('the cards\' track record: live and backfilled days count from November 16, the seven-year test never does', async () => {
  const f = await fixture(), M = await load('core/market-forecast.js');
  const streak = (d, sym, o = {}) => ({ ...row(d), id: `${d}:streak:${sym}`, kind: 'streak', key: sym, sym, bucket: 'up3', run: 3, past: 9, ...o });
  await f.post({ rows: [row('2026-11-13', { src: 'backfill' }), row('2026-11-16', { src: 'backfill' }), row('2026-11-17', { src: 'backfill', f1: -0.004 }), row('2026-11-18', { src: 'replay', a1: 0.5 }), row('2026-12-16'), streak('2026-12-16', 'AMD'), streak('2026-12-16', 'NVDA', { f1: -0.01 })],
    replay: { years: 7, days: { sp100: { 1: { n: 100, right: 51 } } }, streak: { up3: { 1: { n: 10, right: 4 } }, up5: { 1: { n: 10, right: 5 } } } } });
  assert.equal((await f.post({ rows: [row('2026-12-15', { src: 'backfill', a1: 0.1 })] })).ok, false, 'a backfilled day is graded by the pass, never by its sender');
  assert.ok((await f.get('?open=1')).rows.some((r) => r.day === '2026-11-16'), 'a backfilled day waits for its grades like a live one');
  await f.post({ grades: [{ id: '2026-11-16:days:sp100', a1: 0.01, a5: -0.01 }, { id: '2026-11-17:days:sp100', a1: 0.02 }, { id: '2026-12-16:streak:AMD', a1: 0.03 }, { id: '2026-12-16:streak:NVDA', a1: 0.01 }] });
  const { scores } = await f.get('?scores=1'), d = scores.days.sp100;
  assert.equal(scores.since, '2026-11-16'); assert.equal(d.from, '2026-11-16');
  assert.deepEqual(d.h, { 1: [2, 1, 2, 1, 2], 5: [1, 0, 0, 2, 1], 20: [0, 0, 0, 3, 0] });
  assert.deepEqual(d.log.map((x) => x.day), ['2026-12-16', '2026-11-17', '2026-11-16']); assert.deepEqual(d.log[2], { day: '2026-11-16', f: [0.004, 0.01, -0.01], a: [0.01, -0.01, null] });
  assert.deepEqual(scores.streak.h[1], [2, 1, 2, 0, 1], 'two calls on one day are one day'); assert.deepEqual(scores.streak.syms.AMD[1], [1, 1, 1, 0, 1]); assert.deepEqual(scores.streak.buckets.up3[5], [0, 0, 0, 2, 0]);
  assert.deepEqual(scores.past.days.sp100[1], [100, 51]); assert.deepEqual(scores.past.streak[1], [20, 9]);
  const [one] = M.scoreRows(scores, 'days', 'sp100'); assert.equal(one.share, 0.5); assert.equal(one.past, 0.51);
  assert.match(M.scoreLine(scores, 'days', 'sp100'), /^Since 2026-11-16: right 1 of 2 for the next day \(its usual direction alone: 2; 1 waiting\)/);
  assert.equal(M.scoreLine(scores, 'days', 'XLF'), ''); assert.deepEqual((await f.get()).record.days, {}, 'a backfilled day earns no weight');
});

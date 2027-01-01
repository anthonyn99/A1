// Batch 5 D6 (A1-Priv docs/TradeHub/quant-desk.md): the bot reads every timeframe. 1m and 30m come from Alpaca; 2m, 2h
// and 4h are built from 1m or 30m bars with the backtest's own aggregate (anchored at 09:30), kept as CLOSED buckets in
// their own cache and topped up from the newest closed bucket only; 1w is built from the daily bars, finished weeks only;
// a strategy is due the minute after its bar closes (1w on the first trading day of the week).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const market = import('../workers3/quant-bot/lib/market.js');
const shard = import('../workers3/quant-bot/lib/shard.js');
const alpaca = import('../workers3/quant-bot/lib/alpaca.js');
const MIN = 60_000;
const at = (date, time) => Date.parse(date + 'T' + time + ':00-05:00');
const memoryCache = () => {
  const store = new Map();
  return { match: async (req) => store.get(req.url)?.clone(), put: async (req, response) => store.set(req.url, response.clone()) };
};
const session = (date, minutes) => ({ date, minutes, openMin: 570, closeMin: 960, open: true });
// A bar row every `step` minutes of the regular session of `date`, up to `until` (exclusive).
const rows = (date, step, until = at(date, '16:00')) => {
  const out = [];
  for (let t = at(date, '09:30'), k = 0; t < until; t += step * MIN, k++) out.push([t, 100 + k, 101 + k, 99 + k, 100.5 + k, 10]);
  return out;
};

test('1m is an Alpaca timeframe', async () => {
  const { BROKER_TF } = await alpaca;
  assert.equal(BROKER_TF['1m'], '1Min');
  assert.equal(BROKER_TF['30m'], '30Min');
  assert.equal(BROKER_TF['4h'], undefined);
});

test('4h is built from 30m bars at the open; only closed buckets are kept; a re-read fetches from the newest one', async () => {
  const { loadBars } = await market;
  const date = '2026-12-08', calls = [];
  const all = [...rows('2026-12-04', 30), ...rows('2026-12-07', 30), ...rows(date, 30)];
  const broker = { bars: async (group, tf, start, end) => { calls.push({ tf, start, end }); return Object.fromEntries(group.map((s) => [s, all.filter((r) => r[0] >= start && r[0] + 30 * MIN <= end)])); } };
  const cache = memoryCache();
  let now = at(date, '13:31');
  const first = await loadBars(broker, ['AAA'], '4h', now, session(date, 811), cache);
  assert.equal(calls[0].tf, '30m');
  const times = first.AAA.map((b) => new Date(b[0]).toISOString().slice(11, 16));
  // 14:30Z = 09:30 New York; the 13:30 bucket of the 8th is still forming at 13:31, so it is not kept.
  assert.ok(first.AAA.length >= 5);
  assert.equal(times.at(-1), '14:30');
  assert.equal(first.AAA.at(-1)[4], all.find((r) => r[0] === at(date, '13:00'))[4]);
  assert.equal(new Set(times).size <= 2, true, times.join(' '));
  now = at(date, '16:01');
  const second = await loadBars(broker, ['AAA'], '4h', now, session(date, 961), cache);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].start, at(date, '13:30'), 'fetches from the end of the newest closed bucket');
  assert.equal(second.AAA.at(-1)[0], at(date, '13:30'));
  assert.equal(second.AAA.at(-1)[4], all.at(-1)[4]);
  await loadBars(broker, ['AAA'], '4h', now + 20_000, session(date, 961), cache);
  assert.equal(calls.length, 2, 'no second read inside the same base bar');
});

test('2m comes from 1m; 30m straight from Alpaca', async () => {
  const { loadBars } = await market;
  const date = '2026-12-08', asked = [];
  const one = rows(date, 1, at(date, '10:00')), half = rows(date, 30, at(date, '10:30'));
  const broker = { bars: async (group, tf) => { asked.push(tf); return Object.fromEntries(group.map((s) => [s, tf === '1m' ? one : half])); } };
  const two = await loadBars(broker, ['AAA'], '2m', at(date, '10:00') + 20_000, session(date, 600), memoryCache());
  assert.equal(two.AAA.length, 15);
  assert.equal(two.AAA[0][2], 102, 'the high of the first two minutes');
  const thirty = await loadBars(broker, ['AAA'], '30m', at(date, '10:30') + 20_000, session(date, 630), memoryCache());
  assert.equal(thirty.AAA.length, 2);
  assert.equal(thirty.AAA[1][0], at(date, '10:00'));
  assert.deepEqual(asked, ['1m', '30m']);
});

test('1w is built from the daily bars, finished weeks only', async () => {
  const { loadBars, isFresh } = await market;
  const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07'];
  const daily = days.map((d, k) => [Date.parse(d + 'T05:00:00Z'), 10 + k, 12 + k, 9 + k, 11 + k, 1]);
  const broker = { bars: async (group) => Object.fromEntries(group.map((s) => [s, daily])) };
  const now = at('2026-12-08', '09:31');
  const w = await loadBars(broker, ['AAA'], '1w', now, session('2026-12-08', 571), memoryCache());
  assert.equal(w.AAA.length, 1, 'the week of the 7th is not over');
  assert.equal(w.AAA[0][2], 16);
  assert.ok(isFresh({ t: w.AAA[0][0] }, '1w', now, session('2026-12-08', 571)));
  assert.ok(!isFresh({ t: Date.parse('2026-11-23T05:00:00Z') }, '1w', now, session('2026-12-08', 571)));
});

test('a strategy is due the minute after its bar closes', async () => {
  const { due } = await shard;
  const s = (date, m) => session(date, m);
  assert.ok(due(s('2026-12-08', 572), '1m') && due(s('2026-12-08', 600), '1m') && !due(s('2026-12-08', 571), '1m'));
  assert.ok(due(s('2026-12-08', 573), '2m') && !due(s('2026-12-08', 574), '2m'));
  assert.ok(due(s('2026-12-08', 601), '30m') && !due(s('2026-12-08', 616), '30m'));
  assert.ok(due(s('2026-12-08', 811), '4h') && !due(s('2026-12-08', 691), '4h'));
  assert.ok(due(s('2026-12-08', 691), '2h'));
  assert.ok(due(s('2026-12-07', 571), '1w'), 'Monday');
  assert.ok(!due(s('2026-12-08', 571), '1w'), 'Tuesday');
  assert.ok(due(s('2026-11-24', 571), '1d'));
  assert.ok(due(s('2026-01-20', 571), '1w'), 'Tuesday after a Monday holiday');
});

test('a 5m strategy with a 30m filter: the bot fires only with the 30m bars, as the backtest does', async () => {
  const { candidate, htfOf } = await import('../workers3/quant-bot/lib/evaluate.js');
  const { withDefaults } = await import('../workers3/quant-bot/core/strategy.js');
  const { aggregate } = await import('../workers3/quant-bot/core/timeframes.js');
  const day = (date, start, slope) => rows(date, 5).map((r, k) => { const p = start + k * slope; return { t: r[0], o: p, h: p + 0.2, l: p - 0.2, c: p + 0.1, v: 1000 }; });
  const m5 = [...day('2026-12-07', 120, -0.1), ...day('2026-12-08', 112, 0.15)].filter((b) => b.t < at('2026-12-08', '11:00'));
  const m30 = aggregate(m5, '30m');
  const spec = withDefaults({ v: 2, name: 'mtf-bot', side: 'long', horizon: 'day', timeframe: '5m', universe: { symbols: ['X'] },
    entry: { all: [{ ind: 'close', op: '>', than: { ind: 'ema', args: [3], tf: '30m' } }, { ind: 'close', tf: '30m', op: '>', than: 113 }] },
    exit: { any: [{ stop: 'atr', value: 1.5 }, { bars: 3 }] }, window: { start: '09:30', end: '15:30' }, sizing: { kind: 'fixedRisk', value: 1 }, maxPositions: 1 }, { today: '2026-12-08' }).spec;
  const now = at('2026-12-08', '11:00') + 30_000, sess = session('2026-12-08', 660);
  const row = { id: 'mtf-bot', version: 1, spec };
  assert.deepEqual(Object.keys(htfOf(spec, 'X', { bars: { '30m': { X: m30 } } })), ['30m']);
  assert.equal(htfOf({ ...spec, entry: { all: [{ ind: 'rsi', op: '<', than: 30 }] } }, 'X', { bars: {} }), null);
  const without = candidate(row, 'X', { bars: { '5m': { X: m5 } } }, { now, session: sess });
  assert.equal(without, null, 'no 30m bars: the filter never holds');
  const withBars = candidate(row, 'X', { bars: { '5m': { X: m5 }, '30m': { X: m30 } } }, { now, session: sess });
  assert.ok(withBars && !withBars.skip, JSON.stringify(withBars));
});

test('a SOXX-led strategy: the bot reads the leader from the same timeframe group', async () => {
  const { candidate } = await import('../workers3/quant-bot/lib/evaluate.js');
  const { withDefaults } = await import('../workers3/quant-bot/core/strategy.js');
  const t0 = at('2026-12-08', '09:30');
  const mk = (n, f) => Array.from({ length: n }, (_, k) => { const p = f(k); return { t: t0 + k * 5 * MIN, o: p, h: p + 0.1, l: p - 0.1, c: p, v: 1000 }; });
  const intc = [...mk(78, (k) => 40 + k * 0.01).map((b) => ({ ...b, t: b.t - 86_400_000 })), ...mk(19, (k) => 41 + k * 0.01)];
  const soxx = [...mk(78, () => 200).map((b) => ({ ...b, t: b.t - 86_400_000 })), ...mk(19, (k) => (k === 18 ? 203 : 200))];
  const spec = withDefaults({ v: 2, name: 'lead-bot', side: 'long', horizon: 'day', timeframe: '5m', universe: { symbols: ['INTC'] }, leader: { symbol: 'SOXX' },
    entry: { all: [{ ind: 'roc', args: [1], src: 'lead', op: '>', than: 0.004 }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { bars: 2 }] },
    window: { start: '09:30', end: '15:30' }, sizing: { kind: 'fixedRisk', value: 1 }, maxPositions: 1 }, { today: '2026-12-08' }).spec;
  const now = intc.at(-1).t + 5 * MIN + 30_000, sess = session('2026-12-08', 571 + 19 * 5);
  const row = { id: 'lead-bot', version: 1, spec };
  assert.equal(candidate(row, 'INTC', { bars: { '5m': { INTC: intc } } }, { now, session: sess }), null, 'no leader bars: no signal');
  const fired = candidate(row, 'INTC', { bars: { '5m': { INTC: intc, SOXX: soxx } } }, { now, session: sess });
  assert.ok(fired && !fired.skip, JSON.stringify(fired));
  assert.equal(candidate(row, 'INTC', { bars: { '5m': { INTC: intc, SOXX: soxx.slice(0, -1) } } }, { now, session: sess }), null, 'the leader\'s newest bar missing: no signal');
});

test('a 200-week average gets its years of weeks, read once a week; other weekly rules keep the built ones', async () => {
  const { loadLongWeeks, LONG_WEEKS } = await market, { inspectShard } = await shard, { longestDays } = await import('../workers3/quant-bot/core/timeframes.js');
  const now = at('2026-12-08', '09:31'), calls = [], W = 7 * 86_400_000, mon = Date.parse('2026-12-07T05:00:00Z');
  const broker = { bars: async (g, tf, start, end) => { calls.push(tf); assert.ok(Number.isFinite(start) && Number.isFinite(end) && start < end, tf + ' asks for real times'); if (tf !== '1w') return Object.fromEntries(g.map((s) => [s, []]));
    return Object.fromEntries(g.map((s) => [s, Array.from({ length: 300 }, (_, i) => [mon - (299 - i) * W, 100, 101, 99, 100, 10])])); } };
  const cache = memoryCache(), got = await loadLongWeeks(broker, ['AAA'], now, session('2026-12-08', 571), cache);
  assert.equal(got.AAA.length, LONG_WEEKS);
  assert.equal(got.AAA.at(-1)[0], mon - W, 'this week is not over, so it is left out');
  await loadLongWeeks(broker, ['AAA'], now + 86_400_000, session('2026-12-09', 571), cache);
  assert.deepEqual(calls, ['1w']);
  const sp = (n) => ({ timeframe: '1d', universe: { symbols: ['AAA'] }, entry: { all: [{ ind: 'low', op: 'crossesBelow', than: { ind: 'sma', args: [n], tf: '1w' } }] }, exit: { any: [{ stop: 'atr', value: 12 }, { bars: 250 }] } });
  assert.equal(longestDays(sp(200)), 1000); assert.equal(longestDays(sp(40)), 200);
  for (const [n, direct] of [[200, true], [40, false]]) {
    calls.length = 0;
    await inspectShard({ DB: null }, ['AAA'], [{ id: 'x', version: 1, spec: sp(n) }], now, session('2026-12-08', 571), { cache: memoryCache(), broker });
    assert.equal(calls.includes('1w'), direct, n + ' weeks');
  }
});

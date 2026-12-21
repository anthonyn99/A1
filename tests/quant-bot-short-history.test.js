// Tony 2026-12-21 ("doesn't matter if price history too little"): a new listing with fewer daily bars than a
// strategy's look-backs is still read (core/live-eval.js fitSpec), instead of skipping "Needs 202 bars".
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const signal = import('../workers3/quant-bot/core/live-signal.js');
const liveEval = import('../workers3/quant-bot/core/live-eval.js');
const strategy = import('../workers3/quant-bot/core/strategy.js');
const holidays = import('../workers3/quant-bot/core/holidays.js');
const session = { date: '2026-12-21', minutes: 9 * 60 + 31, openMin: 570, closeMin: 960, half: false };
const now = Date.parse('2026-12-21T14:31:30Z');

/** n daily bars (midnight New York, as Alpaca stamps them) ending Friday 2026-12-18: a steady climb, then a five-day dip. */
async function daily(n) {
  const { isTradingDay } = await holidays;
  const days = [];
  for (let t = Date.parse('2026-12-18T05:00:00Z'); days.length < n; t -= 86_400_000) if (isTradingDay(new Date(t).toISOString().slice(0, 10))) days.unshift(t);
  let p = 40;
  return days.map((t, i) => {
    const o = p, c = i >= n - 5 ? o * 0.985 : o * (1 + (i % 3 === 0 ? -0.004 : 0.012));
    p = c;
    return { t, o, h: Math.max(o, c) * 1.006, l: Math.min(o, c) * 0.994, c, v: 1_000_000 + (i % 7) * 50_000 };
  });
}

async function rsiRevert() {
  const { withDefaults } = await strategy;
  return withDefaults({ id: 'largecap-rsi-revert', name: 'Large-cap RSI pullback', horizon: 'swing', timeframe: '1d', side: 'long',
    universe: { symbols: ['SPCX'] },
    entry: { all: [{ ind: 'close', op: '>', than: { ind: 'sma', args: [200] } }, { ind: 'rsi', args: [5], op: '<', than: 25 }] },
    exit: { any: [{ stop: 'atr', value: 3 }, { ind: 'close', op: '>', than: { ind: 'sma', args: [5] } }, { bars: 10 }] } }, { today: '2026-12-18' }).spec;
}

test('a new listing with 150 daily bars is read with its 200-day average cut to fit, not skipped', async () => {
  const { candidate } = await signal;
  const spec = await rsiRevert();
  const row = { id: 'largecap-rsi-revert', version: 1, stage: 'paper', spec };
  const bars = await daily(150);
  const out = candidate(row, 'SPCX', { bars: { '1d': { SPCX: bars, SPY: bars } } }, { now, session });
  assert.ok(out && !out.skip, 'expected a signal, got ' + JSON.stringify(out));
  assert.equal(out.symbol, 'SPCX');
  assert.ok(out.stop > 0 && out.stop < out.price);
  assert.match(out.why, /Read on 150 bars of history \(sma\(200\) as sma\(149\)\)\./);
});

test('under 20 bars it still skips, and says how many it has', async () => {
  const { candidate } = await signal;
  const row = { id: 'largecap-rsi-revert', version: 1, stage: 'paper', spec: await rsiRevert() };
  const bars = await daily(12);
  assert.equal(candidate(row, 'ANT', { bars: { '1d': { ANT: bars } } }, { now, session }).skip, 'Needs at least 20 bars (has 12)');
});

test('fitSpec leaves a spec that fits alone and cuts only the look-backs that do not', async () => {
  const { fitSpec } = await liveEval;
  const spec = await rsiRevert();
  assert.equal(fitSpec(spec, 300).spec, spec);
  const cut = fitSpec(spec, 60);
  assert.deepEqual(cut.cuts, ['sma(200) as sma(59)']);
  assert.deepEqual(cut.spec.entry.all[0].than.args, [59]);
  assert.deepEqual(cut.spec.entry.all[1].args, [5]);   // rsi(5) has its value: only settles less
  assert.deepEqual(spec.entry.all[0].than.args, [200]);   // the original is untouched
  // MACD keeps fast under slow; a smoothed rule whose raw length fits is left as it is (weekly MACD on 60 weeks).
  const macd = { timeframe: '1w', entry: { all: [{ ind: 'macd.hist', op: '>', than: 0 }] }, exit: { any: [] } };
  assert.equal(fitSpec(macd, 60).spec, macd);
  const m = fitSpec(macd, 25).spec.entry.all[0].args;
  assert.ok(m[0] < m[1] && m[1] + m[2] <= 25, String(m));
});

test('the same-minute volume baseline is scaled up to 19 sessions from 5 or more', async () => {
  const { minuteVolume, withVolume } = await signal;
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];
  const rows = days.map((d) => [Date.parse(d + 'T14:30:00Z'), 1, 1, 1, 1, 100]);   // 09:30 New York, 100 shares each
  assert.equal(minuteVolume(rows, '2026-12-09')[570], 1900);   // 600 over 6 sessions, as 19
  assert.equal(minuteVolume(rows.slice(0, 4), '2026-12-09')[570], undefined);   // 4 sessions: still no baseline
  const [bar] = withVolume([{ t: Date.parse('2026-12-09T14:30:00Z'), o: 1, h: 1, l: 1, c: 1, v: 200 }], '2026-12-09', minuteVolume(rows, '2026-12-09'));
  assert.equal(bar.closedRvol, 200 * 20 / 2100);   // twice the usual volume, about 1.9x
});

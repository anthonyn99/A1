// Batch 22 HE3: the bot's earnings rules. The market context carries each stock's last three reports (lib/context.js); a
// shard reads them only when a rule needs them, and an old or missing row means the rule does not hold.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ctx = import('../workers3/quant-bot/lib/context.js');
const NOW = Date.parse('2026-12-28T15:00:00Z'), DAY = 86400000;

function store() {
  let body = null;
  return { get body() { return body; }, prepare: (sql) => ({ bind: (...a) => ({ run: async () => { body = a[1]; } }), first: async () => (body ? { body } : null) }) };
}
const row = (x = {}) => ({ asOf: NOW, next: '2027-02-03', reports: [['2026-08-05', 'amc', 1.2, 1], ['2026-11-04', null, null, 1.1]], reportsAt: NOW, ...x });

test('rows with reports are stored, rows without them stay valid, and bad ones are refused', async () => {
  const { putMarketContext, readMarketContext } = await ctx, DB = store();
  assert.equal((await putMarketContext({ DB }, { earnings: { AMD: row(), NVDA: { asOf: NOW, next: null } } }, NOW)).status, 200);
  assert.deepEqual((await readMarketContext(DB)).AMD.reports[1], ['2026-11-04', null, null, 1.1]);
  for (const bad of [{ reports: 'x' }, { reports: [['2026-08-05', 'noon', 1, 1]] }, { reports: [['bad', null, 1, 1]] }, { reports: [['2026-08-05', null, '1', 1]] }, { reportsAt: undefined }, { reports: Array(4).fill(['2026-08-05', null, 1, 1]) }]) {
    assert.equal((await putMarketContext({ DB }, { earnings: { AMD: row(bad) } }, NOW)).status, 400, JSON.stringify(bad));
  }
});

test('the rules get the reports and the next date; a row read over five days ago gives none', async () => {
  const { reportsFrom, earningsGuard } = await ctx;
  assert.deepEqual(reportsFrom({ AMD: row() }, ['AMD', 'NVDA'], NOW), { AMD: [{ day: '2026-08-05', time: 'amc', eps: 1.2, est: 1 }, { day: '2026-11-04', time: null, eps: null, est: 1.1 }, { day: '2027-02-03' }] });
  assert.deepEqual(reportsFrom({ AMD: row({ reportsAt: NOW - 6 * DAY }) }, ['AMD'], NOW), {});
  assert.deepEqual(earningsGuard({ AMD: row() }, 'AMD', '2026-12-28', NOW), { known: true, soon: false }, 'the blackout reads the same row as before');
});

test('a shard asks for the context only when a rule reads earnings', async () => {
  const { inspectShard } = await import('../workers3/quant-bot/lib/shard.js');
  const { withDefaults } = await import('../workers3/quant-bot/core/strategy.js');
  const spec = (all) => withDefaults({ v: 2, id: 'e', version: 1, name: 'E', side: 'long', horizon: 'swing', timeframe: '1d', entry: { all }, exit: { any: [{ stop: 'atr', value: 2 }, { bars: 5 }] }, universe: { symbols: ['AMD'] } }).spec;
  const session = { open: true, date: '2026-12-28', minutes: 571, openMin: 570, half: false }, frames = [];
  const broker = { bars: async (symbols, tf) => { frames.push(tf); return {}; } };
  for (const [all, want] of [[[{ ind: 'rsi', op: '<', than: 99 }], 0], [[{ ind: 'daysSinceEarnings', op: '<', than: 9 }], 1]]) {
    let reads = 0;
    const DB = { prepare: (sql) => ({ bind() { return this; }, first: async () => { if (/bot_market_context/.test(sql)) reads++; return null; }, all: async () => ({ results: [] }), run: async () => ({}) }) };
    await inspectShard({ DB }, ['AMD'], [{ id: 'e', version: 1, stage: 'paper', spec: spec(all) }], Date.parse('2026-12-28T14:31:00Z'), session, { cache: null, broker });
    assert.equal(reads, want, JSON.stringify(all));
  }
});

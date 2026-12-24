// quant-api providers/tracker-gap.js: the futures' and the dollar's missing morning (2026-12-24, "no bars in range").
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const load = (f) => import('../workers2/quant-api/' + f);
const ledger = () => ({ blocked: () => '', spend: () => true, note() {} });
const NOW = Date.parse('2026-12-24T14:00:00Z'), MIN = 60_000;   // Thursday 9:00 in New York
const minutes = (price, from = NOW - 10 * 60 * MIN, to = NOW) => ({ barData: { priceBars: Array.from({ length: (to - from) / MIN }, (_, i) => ({ tradeTimeinMills: String(from + i * MIN), open: price, high: price + 1, low: price - 1, close: price, volume: 5 })) } });
const yahoo = [{ t: NOW - 9 * 60 * MIN, o: 60, h: 60, l: 60, c: 60, v: 1 }];   // stops at midnight New York
const mock = (t, by) => { const asked = []; t.mock.method(globalThis, 'fetch', async (raw) => { const s = new URL(raw).searchParams.get('symbol'); asked.push(s); return by[s] ? Response.json(by[s]) : new Response('down', { status: 503 }); }); return asked; };

test('the gap is filled from the contract Yahoo is quoting, in the chart\'s own bars', async (t) => {
  const { gapBars } = await load('providers/tracker-gap.js');
  const asked = mock(t, { '@BZ.1': minutes(58), '@BZ.2': minutes(60) });
  const got = await gapBars(ledger(), 'BZMAIN', '5m', yahoo, { price: 60.05, t: NOW - 11 * MIN }, NOW - 5 * 3_600_000, NOW, NOW);
  assert.deepEqual(asked, ['@BZ.1', '@BZ.2']);
  assert.equal(got.length, 60);
  assert.equal(got.every((b) => b.c === 60 && b.t % 300_000 === 0), true);
});
test('nothing is asked for a stock, a daily chart, a weekend, or when nothing is missing', async (t) => {
  const { gapBars } = await load('providers/tracker-gap.js');
  const asked = mock(t, {}), ref = { price: 60, t: NOW };
  const from = NOW - 5 * 3_600_000, sat = Date.parse('2026-12-26T15:00:00Z');
  assert.deepEqual(await gapBars(ledger(), 'NVDA', '5m', [], ref, from, NOW, NOW), []);
  assert.deepEqual(await gapBars(ledger(), 'CLMAIN', '1d', [], ref, from, NOW, NOW), []);
  assert.deepEqual(await gapBars(ledger(), 'CLMAIN', '5m', [], { price: 60, t: sat }, sat - 3_600_000, sat, sat), []);
  assert.deepEqual(await gapBars(ledger(), 'CLMAIN', '5m', [{ t: NOW - 15 * MIN, c: 60 }], ref, from, NOW, NOW), []);
  assert.equal(asked.length, 0);
});
test('no contract at Yahoo\'s price: no bars rather than another contract\'s', async (t) => {
  const { gapBars } = await load('providers/tracker-gap.js');
  mock(t, { '@CL.1': minutes(70), '@CL.2': minutes(71) });
  assert.deepEqual(await gapBars(ledger(), 'CLMAIN', '5m', yahoo, { price: 60, t: NOW - 11 * MIN }, NOW - 5 * 3_600_000, NOW, NOW), []);
});
test('CNBC down leaves Yahoo\'s answer standing', async (t) => {
  const { getBars } = await load('lib/data.js');
  t.mock.method(globalThis, 'fetch', async (raw) => (new URL(raw).hostname.includes('yahoo')
    ? Response.json({ chart: { result: [{ meta: { regularMarketPrice: 60, regularMarketTime: (NOW - 11 * MIN) / 1000 }, timestamp: [(NOW - 9 * 60 * MIN) / 1000], indicators: { quote: [{ open: [60], high: [60], low: [60], close: [60], volume: [1] }] } }] } })
    : new Response('down', { status: 503 })));
  const r = await getBars(ledger(), {}, 'CLMAIN', '5m', NOW - 12 * 3_600_000, NOW, true, NOW);
  assert.equal(r.bars.length, 1);
});

// 2027-01-02: a day trade's time limit is kept by the clock (core/hold-clock.js), so the shard sells it the minute it is up:
// no bar is read for it, and a quiet or halted stock is not held until its bars come back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectShard } from '../workers3/quant-bot/lib/shard.js';

const ny = (s) => Date.parse('2026-12-28T' + s + '-05:00');
const spec = { timeframe: '5m', horizon: 'day', universe: { symbols: ['AAA'] }, entry: { all: [] }, exit: { any: [{ stop: 'percent', value: 5 }, { bars: 6 }] } };
const row = { id: 'T1', book: 'paper', sym: 'AAA', side: 'long', style: 'day', opened: ny('10:01:20'), entry: 100, stop: 95, stop0: 95, target: null, spec };
const session = (minutes) => ({ date: '2026-12-28', minutes, open: true, openMin: 570, half: false });
const refuse = new Proxy({}, { get: () => async () => { throw new Error('a bar was read'); } });
const look = (at, minutes, managed = [row]) => inspectShard({ DB: null }, ['AAA'], [], ny(at), session(minutes), { cache: null, broker: refuse, managed });

test('sold in the first minute after 30 minutes, without reading a bar', async () => {
  assert.deepEqual(await look('10:30:00', 630), []);
  assert.deepEqual(await look('10:32:00', 632), [{ exit: true, id: 'T1', book: 'paper', why: 'Maximum hold of 30 minutes reached' }]);
  assert.equal((await look('10:33:00', 633))[0].id, 'T1', 'a minute that failed is tried again the next one');
});
test('Live\'s position the same; another symbol\'s and a daily hold are left alone', async () => {
  assert.equal((await look('10:32:00', 632, [{ ...row, book: 'live' }]))[0].book, 'live');
  assert.deepEqual(await look('10:32:00', 632, [{ ...row, sym: 'BBB' }]), []);
  assert.deepEqual(await look('10:32:00', 632, [{ ...row, spec: { ...spec, timeframe: '1d' } }]), []);
});

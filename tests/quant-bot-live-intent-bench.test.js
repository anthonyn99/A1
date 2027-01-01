// D-1535: a Live Desk entry keeps its decision price (`signal`) through quant-bot's trustedCandidate, so the stored order
// has `bench` and its fill counts toward readiness. REAL SQLite D1 with every migration; a fake broker.
//
// Run: node tests/quant-bot-live-intent-bench.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
const load = (f) => import(pathToFileURL(path.join(WDIR, 'lib', f)).href);
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((s) => s.run())) };
}
const DAY = '2026-11-25', NOW = Date.parse(DAY + 'T15:00:00Z');   // 10:00 New York, a Wednesday
const spec = (id, extra = {}) => ({ v: 2, id, version: 1, name: id, thesis: 'fixture', horizon: 'day', timeframe: '5m', side: 'long', maxPositions: 2,
  universe: { symbols: ['AMD'] }, entry: { all: [{ ind: 'close', op: '>', than: { ind: 'vwap' } }] },
  exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1 },
  window: { start: '09:35', end: '15:30' }, flattenBy: null, earningsBlackout: true, from: 'max', to: DAY, rebalance: 'none',
  costs: { slippageCents: 1, fees: 'webull' }, benchmark: 'SPY', ...extra });
const broker = () => ({
  clock: async () => ({ timestamp: new Date(NOW).toISOString(), is_open: true }),
  calendar: async () => [{ date: DAY, open: '09:30', close: '16:00' }],
});
const good = { symbol: 'AMD', strategy: 'day-a', version: 2, side: 'long', price: 100, stop: 98, target: 104, barTime: NOW - 5 * 60_000, why: 'close above VWAP at $100.00' };

test('a Live Desk entry is stored with the price Helios decided at', async () => {
  const [L, O] = await Promise.all([load('live-intent.js'), load('orders.js')]);
  const db = realD1();
  db.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('day-a', 2, 'h-a', 'day-a', 'paper', JSON.stringify(spec('day-a', { version: 2 })), '{"pass":true}', '[]', '{}', 1, 1);
  db.sql.prepare("INSERT INTO bot_settings VALUES (1, ?, 'tony', 'test', ?)").run(NOW, '{"mode":"paper","paused":false}');
  let sent = null;
  const execute = async (input) => {
    sent = await O.submitEntry(db, { submit: async () => ({ id: 'b1', status: 'accepted' }) }, input.outcomes[0], { spec: spec('day-a', { version: 2 }) }, 1, NOW);
    return { checked: true };
  };
  await L.postIntent({ DB: db }, { outcomes: [{ ...good, signal: 99.98 }] }, { now: NOW, broker: broker(), cache: null, execute });
  assert.equal(sent?.ok, true, sent?.why);
  const row = db.sql.prepare('SELECT order_body FROM bot_order_intents').get();
  assert.deepEqual(JSON.parse(row.order_body).bench, { price: 99.98, src: 'signal close', at: NOW });
});

test('a missing, invalid or far-off signal is dropped and the entry still trades', async () => {
  const L = await load('live-intent.js');
  const rows = [{ id: 'day-a', version: 2, stage: 'paper', spec: spec('day-a', { version: 2 }), conviction: 0.5, sizeX: 1 }];
  for (const signal of [undefined, 'x', 0, -1, 90, 110]) {
    const t = L.trustedCandidate({ ...good, signal }, rows, NOW);
    assert.equal(t.refuse, undefined, String(signal));
    assert.equal('signal' in t, false, String(signal));
  }
});

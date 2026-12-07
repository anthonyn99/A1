// Batch 5 D9 (A1-Priv docs/TradeHub/quant-desk.md): the overnight mental stop (quant-bot lib/night-guard.js), against
// the real quant-bot schema in SQLite and a played Alpaca.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const guard = import('../workers3/quant-bot/lib/night-guard.js');
const NIGHT = Date.parse('2026-12-08T22:30:00-05:00');   // Tuesday 22:30 New York: the overnight session
const DAY = Date.parse('2026-12-08T11:00:00-05:00');

function fixture(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  function bind(sql, ...args) {
    const query = conn.prepare(sql);
    return { bind: (...values) => bind(sql, ...values), first: async () => query.get(...args), all: async () => ({ results: query.all(...args) }), run: async () => ({ meta: query.run(...args) }) };
  }
  return { conn, env: { DB: { prepare: bind } } };
}
function intent(conn, id, strategy, symbol, side, stop, status = 'held') {
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, symbol, strategy, 1, side, 'swing', 10, 100, stop, 130, 1, 1, status, 'fixture', '{}');
}
const approve = (conn, id, sessions) => conn.prepare('INSERT INTO strategy_approvals (id, sessions, author, at) VALUES (?,?,?,?)').run(id, JSON.stringify(sessions), 'tony', 1);
function broker(prices, { held = false } = {}) {
  const b = { submitted: [], cancelled: [], barsCalls: [] };
  b.bars = async (symbols, tf, start, end, feed) => { b.barsCalls.push({ symbols, tf, end, feed }); return Object.fromEntries(symbols.map((s) => [s, prices[s] == null ? [] : [[end - 60_000, 1, 1, 1, prices[s], 100]]])); };
  b.submit = async (body) => { if (held && !b.cancelled.length) { const e = new Error('insufficient qty available for order (held for orders)'); e.status = 403; throw e; } b.submitted.push(body); return { id: 'ord-' + b.submitted.length }; };
  b.orders = async () => [{ id: 'stop-1', symbol: 'AMD', side: 'sell', status: 'new', legs: [] }];
  b.cancel = async (id) => { b.cancelled.push(id); return {}; };
  return b;
}

test('only the overnight session, only approved strategies; a breach sends a limit exit, marks it closing, says why', async (t) => {
  const { nightGuard } = await guard;
  const { conn, env } = fixture(t);
  intent(conn, 'c-amd', 'owl', 'AMD', 'long', 95);
  intent(conn, 'c-nvda', 'owl', 'NVDA', 'short', 180);
  intent(conn, 'c-intc', 'day-only', 'INTC', 'long', 50);   // not approved for overnight: never looked at
  approve(conn, 'owl', ['overnight']);
  const b = broker({ AMD: 94.2, NVDA: 175, INTC: 40 });
  assert.equal(await nightGuard(env, DAY, b), null, 'regular hours: nothing');
  assert.equal(b.barsCalls.length, 0);
  const r = await nightGuard(env, NIGHT, b);
  assert.deepEqual(r, { acted: 1, checked: 2 });
  assert.equal(b.barsCalls[0].feed, 'sip'); assert.deepEqual(b.barsCalls[0].symbols.sort(), ['AMD', 'NVDA']);
  assert.ok(b.barsCalls[0].end <= NIGHT - 16 * 60_000, 'free SIP: ends 16 minutes back');
  assert.deepEqual(b.submitted, [{ symbol: 'AMD', qty: '10', side: 'sell', type: 'limit', time_in_force: 'day', extended_hours: true, limit_price: '93.73', client_order_id: 'c-amd-night' }]);
  assert.equal(conn.prepare("SELECT status FROM bot_order_intents WHERE client_id = 'c-amd'").get().status, 'closing');
  assert.equal(conn.prepare("SELECT status FROM bot_order_intents WHERE client_id = 'c-nvda'").get().status, 'held', 'a short under its stop stays');
  const ev = conn.prepare("SELECT kind, why FROM bot_events WHERE event_key = 'night-stop-c-amd'").get();
  assert.equal(ev.kind, 'exit'); assert.match(ev.why, /Overnight mental stop: the last price \$94\.20 .*16 minutes late.* through the stop \$95\.00.*limit exit went in at \$93\.73/);
  assert.deepEqual(await nightGuard(env, NIGHT + 300_000, b), { acted: 0, checked: 1 }, 'once: the closing one is not checked again');
});

test('no approved position: one read and no Alpaca call; a held stop is taken off first; a short breaches upward', async (t) => {
  const { nightGuard, breached } = await guard;
  const { conn, env } = fixture(t);
  const b0 = broker({});
  assert.deepEqual(await nightGuard(env, NIGHT, b0), { acted: 0, checked: 0 }); assert.equal(b0.barsCalls.length, 0);
  intent(conn, 'c-amd', 'owl', 'AMD', 'long', 95);
  approve(conn, 'owl', ['pre', 'overnight']);
  const b = broker({ AMD: 90 }, { held: true });
  assert.deepEqual(await nightGuard(env, NIGHT, b), { acted: 1, checked: 1 });
  assert.deepEqual(b.cancelled, ['stop-1']); assert.equal(b.submitted.length, 1);
  assert.equal(breached({ side: 'short', stop: 180 }, 181), true); assert.equal(breached({ side: 'short', stop: 180 }, 179), false);
  assert.equal(breached({ side: 'long', stop: 95 }, NaN), false, 'no price: no action');
});

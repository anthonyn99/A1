// The bot's trailing stops (Batch 5 D5; A1-Priv docs/TradeHub/quant-desk.md): lib/evaluate.js trailFor (where the stop
// should be, replayed over the bars since entry as the backtest does) and lib/orders.js trailIntent (Alpaca replaces the
// resting stop leg; the new order joins the leg history; a failure keeps the old stop and is journaled), on a REAL SQLite D1.
//
// Run: node tests/quant-bot-trail.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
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
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { for (const s of list) await s.run(); } };
}

(async () => {
  const E = await import(pathToFileURL(path.join(WDIR, 'lib', 'evaluate.js')).href);
  const O = await import(pathToFileURL(path.join(WDIR, 'lib', 'orders.js')).href);

  // 5-minute bars on Tuesday 2026-12-08 from 09:30 New York (14:30 UTC); the position opened in the 10:00 bar at $100, stop $98.
  const t0 = Date.parse('2026-12-08T14:30:00Z'), M5 = 5 * 60_000;
  const bars = Array.from({ length: 30 }, (_, i) => { const c = 99 + (i % 2) * 0.2; return { t: t0 + i * M5, o: c, h: c + 0.3, l: c - 0.3, c, v: 1e5 }; });
  const run = [100.5, 101, 101.6, 102.4, 102.8];    // the trade runs up past 1 R ($102)
  for (const c of run) { const i = bars.length; bars.push({ t: t0 + i * M5, o: c - 0.2, h: c + 0.3, l: c - 0.4, c, v: 1e5 }); }
  const opened = t0 + 30 * M5 + 60_000;
  const last = bars.at(-1), now = last.t + M5 + 30_000, session = { date: '2026-12-08' };
  const spec = { timeframe: '5m', exit: { any: [{ stop: 'atr', value: 1.5 }], trail: [{ kind: 'breakeven', at: 1 }] } };
  const pos = { side: 'long', entry: 100, stop: 98, stop0: 98, opened };

  const t = E.trailFor(pos, spec, bars, { now, session });
  ok('breakeven reached: the stop should go to the entry', t && t.stop === 100 && t.why === 'breakeven', JSON.stringify(t));
  ok('already there: nothing to move', E.trailFor({ ...pos, stop: 100 }, spec, bars, { now, session }) === null);
  ok('a move under a tenth of an ATR is not worth a replace', E.trailFor({ ...pos, stop: 99.99 }, spec, bars, { now, session }) === null);
  ok('no trail in the spec: nothing', E.trailFor(pos, { ...spec, exit: { any: spec.exit.any } }, bars, { now, session }) === null);
  ok('a stale last bar: nothing', E.trailFor(pos, spec, bars, { now: now + 60 * 60_000, session }) === null);
  ok('R comes from the first stop (stop0), not the moved one', E.trailFor({ ...pos, stop: 99, stop0: 98 }, { ...spec, exit: { ...spec.exit, trail: [{ kind: 'lock', at: 1, lock: 0.5 }] } }, bars, { now, session }).stop === 101);
  const through = [...bars, { t: last.t + M5, o: 99, h: 99.2, l: 97.5, c: 97.8, v: 1e5 }];
  ok('a position already through its first stop is left to the broker\'s stop', E.trailFor(pos, spec, through, { now: now + M5, session }) === null);

  // trailIntent on a real D1 with a fake Alpaca
  const db = realD1();
  db.sql.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec,stop0,broker_id,order_body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('nc-s-1-AMD-1', 'AMD', 's', 1, 'long', 'day', 10, 100, 98, null, 1, 1, 'held', 'fixture', '{}', 98, 'b1', JSON.stringify({ id: 'b1', legs: [{ id: 'leg-stop-1' }] }));
  const row = db.sql.prepare("SELECT * FROM bot_order_intents WHERE client_id = 'nc-s-1-AMD-1'").get();
  const orders = [{ id: 'b1', symbol: 'AMD', side: 'buy', status: 'filled', legs: [{ id: 'leg-stop-1', symbol: 'AMD', side: 'sell', type: 'stop', status: 'new', qty: '10', filled_qty: '0', stop_price: '98.00' }] }];
  const calls = [];
  let open = orders;
  const reads = { orders: async () => open, orderWithLegs: async () => null };
  const broker = { ...reads, async replace(id, body) { calls.push([id, body]); return { id: 'leg-stop-2', symbol: 'AMD', side: 'sell', type: 'stop', status: 'new', stop_price: body.stop_price }; } };
  ok('the stop leg is replaced at the new price', await O.trailIntent(db, broker, row, { stop: 100, why: 'breakeven' }, now, orders) === true && calls.length === 1 && calls[0][0] === 'leg-stop-1' && calls[0][1].stop_price === '100.00');
  const after = db.sql.prepare("SELECT stop, stop0, order_body FROM bot_order_intents WHERE client_id = 'nc-s-1-AMD-1'").get();
  ok('the intent keeps the new stop, the first stop, and the new leg in its history', after.stop === 100 && after.stop0 === 98 && JSON.parse(after.order_body).legs.some((l) => l.id === 'leg-stop-2'));
  const ev = db.sql.prepare("SELECT kind, why, price FROM bot_events WHERE kind = 'stop-move'").get();
  ok('the move is journaled in plain words', ev && /^Stop trailed to \$100\.00 \(breakeven\), from \$98\.00/.test(ev.why) && ev.price === 100, ev && ev.why);
  const row2 = db.sql.prepare("SELECT * FROM bot_order_intents WHERE client_id = 'nc-s-1-AMD-1'").get();
  ok('never back: a looser stop is refused without a call', await O.trailIntent(db, broker, row2, { stop: 99, why: 'atr' }, now, orders) === false && calls.length === 1);
  const failing = { ...reads, async replace() { throw new Error('order is not replaceable'); } };
  const orders2 = [{ ...orders[0], legs: [{ ...orders[0].legs[0], id: 'leg-stop-2', stop_price: '100.00' }] }];
  open = orders2;
  ok('a refused replace keeps the old stop', await O.trailIntent(db, failing, row2, { stop: 101, why: 'atr' }, now + M5, orders2) === false
    && db.sql.prepare("SELECT stop FROM bot_order_intents WHERE client_id = 'nc-s-1-AMD-1'").get().stop === 100);
  ok('and is journaled as a guard', /Alpaca could not move the stop to \$101\.00 \(the trailing stop\): order is not replaceable; it stays at \$100\.00/.test(db.sql.prepare("SELECT why FROM bot_events WHERE kind = 'guard' ORDER BY ts DESC").get().why));
  open = [];
  ok('no working stop order: waits, journaled, no call', await O.trailIntent(db, broker, row2, { stop: 101, why: 'atr' }, now + 2 * M5, []) === false && calls.length === 1);

  // The wiring
  const shard = fs.readFileSync(path.join(WDIR, 'lib', 'shard.js'), 'utf8'), cycle = fs.readFileSync(path.join(WDIR, 'lib', 'paper-cycle.js'), 'utf8'), tick = fs.readFileSync(path.join(WDIR, 'lib', 'paper-tick.js'), 'utf8');
  ok('the shard asks for a trail only when no exit fired', /if \(why\) outcomes\.push\(\{ exit: true, id: row\.id, book: row\.book, why \}\);\n    else \{/.test(shard) && /outcomes\.push\(\{ trail: true, id: row\.id, book: row\.book, stop: t\.stop, why: t\.why \}\)/.test(shard));
  ok('trails never become entries; they reach the cycle on their own', /!result\.exit && !result\.trail/.test(tick) && /trails: failed \? \[\] : outcomes\.filter\(\(result\) => result\.trail\)/.test(tick));
  ok('the cycle moves a stop only after the protection check passed', /await restoreProtection\(db, broker, row, scheduledAt, raw\.get\(row\.symbol\), orders\)\) \{\n(?:[^\n]*\/\/[^\n]*\n)+\s+if \(trailTo\.has\(row\.client_id\) && row\.status === 'held' && !handOf\(row\)\?\.stop\) await trailIntent/.test(cycle));

  console.log(`\nquant-bot-trail: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

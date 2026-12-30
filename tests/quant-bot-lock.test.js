// Lock in profit (workers3/quant-bot lib/lock.js, 2026-12-29): Tony sells an open Helios position to bank its profit and buys the
// same shares back with the same levels, on a played Alpaca (quant-bot-world.js). Contract: A1-Priv docs/TradeHub/lock-profit.md.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { world, NOON, EVENING, DAY } = require('./quant-bot-world.js');

const M = 60_000, body = (w) => JSON.parse(w.row().order_body), locks = (w) => body(w).locks || [], under = (w) => body(w).lock || null;
const fills = (w) => w.conn.prepare('SELECT side, qty, price, client_id FROM bot_fills ORDER BY ts, rowid').all().map((f) => ({ ...f }));
const sent = (w, kind) => w.sent.filter((b) => String(b.client_order_id).startsWith(kind));
const alerts = async (w, live = false) => { const m = await import('../workers3/quant-bot/lib/outbox.js'); return w.events().map((e) => (live ? m.liveItem : m.eventItem)?.(e)).filter(Boolean); };
const LONG = { side: 'long', px: 105 }, SHORT = { side: 'short', stop: 110, target: 80, px: 95 };

test('only Tony, confirmed, on a known open trade in profit', async (t) => {
  const w = world(t);
  for (const bad of [{ confirm: false }, { by: 'iris' }, { by: undefined }, { book: 'shadow' }, { id: 5 }]) assert.equal((await w.lock(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await w.lock({ id: 'nope' })).status, 404);
  assert.deepEqual(w.calls, [], 'Alpaca was never touched');
  for (const [o, said] of [[{ px: 100 }, /not in profit after costs/], [{ px: 95 }, /not in profit/], [{ ...SHORT, px: 100 }, /not in profit/]]) {
    const x = world(t, o), r = await x.lock();
    assert.equal(r.status, 409); assert.match(r.error, said); assert.equal(x.sent.length, 0); assert.equal(under(x), null); assert.equal(x.held, 4);
  }
});

test('sold and bought back at once: one trade, same levels, everything recorded', async (t) => {
  for (const o of [LONG, SHORT]) {
    const long = o.side === 'long', w = world(t, o), before = w.row(), r = await w.lock({ note: ' Took the pop ' });
    assert.equal(r.ok, true); assert.equal(r.state, 'locked'); assert.equal(r.banked, 20); assert.equal(r.qty, 4); assert.equal(r.sold, o.px); assert.equal(r.bought, o.px);
    const row = w.row();
    for (const k of ['client_id', 'strategy', 'version', 'side', 'qty', 'entry_price', 'stop', 'target', 'opened', 'requested', 'bar_time', 'style', 'spec']) assert.equal(row[k], before[k], k + ' is unchanged');
    assert.equal(row.status, 'held'); assert.equal(w.held, 4); assert.equal(w.exits(), long ? 'limit@120.00,stop@90.00' : 'limit@80.00,stop@110.00');
    // The two orders.
    const [out] = sent(w, 'lockout-1-T1'), [back] = sent(w, 'lockin-1-T1');
    assert.deepEqual([out.type, out.side, out.position_intent, out.qty, out.time_in_force], ['market', long ? 'sell' : 'buy', (long ? 'sell' : 'buy') + '_to_close', '4', 'day']);
    assert.deepEqual([back.type, back.side, back.position_intent, back.qty, back.time_in_force, back.order_class], ['market', long ? 'buy' : 'sell', (long ? 'buy' : 'sell') + '_to_open', '4', long ? 'gtc' : 'day', 'bracket']);
    assert.equal(w.sent.length, 2, 'nothing else was sent: the stop came with the buy-back');
    assert.equal(row.broker_id, r && locks(w)[0].buyId);
    // The record.
    assert.match(w.events('hand-lock-done-%')[0].why, long ? /4 shares sold at \$105\.00, bought back at \$105\.00/ : /4 shares covered at \$95\.00, sold short again at \$95\.00/);
    assert.equal(under(w), null);
    const [k] = locks(w);
    assert.deepEqual({ n: k.n, qty: k.qty, avg: k.avg, sold: k.sold, bought: k.bought, back: k.back, banked: k.banked, cost: k.cost, note: k.note, result: k.result }, { n: 1, qty: 4, avg: 100, sold: o.px, bought: o.px, back: 4, banked: 20, cost: 0, note: 'Took the pop', result: 'locked' });
    assert.deepEqual(fills(w).slice(1).map((f) => [f.side, f.qty, f.price, f.client_id]), [[long ? 'sell' : 'buy', 4, o.px, 'T1'], [long ? 'buy' : 'sell', 4, o.px, 'T1']], 'both fills, at once');
    const ev = w.events('fill-%');
    assert.deepEqual(ev.map((e) => e.kind), ['exit', 'entry']); assert.equal(ev[0].why, `Profit locked in by Tony at $${o.px}.00.`);
    assert.match(ev[1].why, long ? /^Bought back at \$105\.00 after Tony locked in the profit\. Same trade: stop \$90\.00, target \$120\.00, same expiry\.$/ : /^Sold short again at \$95\.00/);
    assert.equal(w.events('hand-lock-asked-%').length, 1); assert.equal(w.events('hand-lock-done-%').length, 1);
    assert.deepEqual((await alerts(w)).filter((a) => /lock/i.test(a.title)), [], 'his own doing sends no alert beyond the two fills');
    // The journal: open, one trade.
    let [tr] = await w.trades();
    assert.equal(tr.closed, null); assert.equal(tr.closedBy, undefined); assert.equal(tr.locks.length, 1); assert.equal(tr.locks[0].banked, 20); assert.equal(tr.locking, undefined);
    // The checks after it leave it alone, and it closes as one trade on its first risk ($10 x 4).
    const orders = w.sent.length;
    await w.tick(NOON + M); await w.tick(NOON + 2 * M);
    assert.equal(w.sent.length, orders); assert.equal(w.row().status, 'held'); assert.equal(w.events('fill-%').length, 2);
    w.now = NOON + 3 * M; w.fill([...w.orders.values()].find((x) => x.status === 'new' && x.type === 'limit'), long ? 120 : 80); await w.tick(NOON + 3 * M);
    [tr] = await w.trades();
    assert.equal(w.row().status, 'closed'); assert.equal(tr.pnl, 80); assert.equal(tr.r, 2); assert.ok(tr.closed); assert.match(tr.exitWhy, /^TP hit/); assert.equal(tr.closedBy, undefined);
    assert.equal((await w.lock()).status, 409, 'closed now');
  }
});

test('the price moved between the two orders: the cost of the way back in is on the record, and P&L is the cash', async (t) => {
  const w = world(t, { px: 105 }); w.out = 104.9; w.back = 105.1;
  const r = await w.lock();
  assert.equal(r.banked, 19.6); assert.equal(locks(w)[0].cost, 0.8);
  w.fill([...w.orders.values()].find((x) => x.of && x.type === 'stop'), 90); await w.tick();
  const [tr] = await w.trades(), cash = fills(w).reduce((s, f) => s + (f.side === 'sell' ? 1 : -1) * f.qty * f.price, 0);
  assert.equal(tr.pnl, Math.round(cash * 100) / 100); assert.equal(tr.pnl, -40.8); assert.ok(Math.abs(tr.r + 1.02) < 1e-9);
});

test('again later: numbered, both kept; a close and a new level work after it', async (t) => {
  const w = world(t);
  await w.lock(); w.px = 110; const r = await w.lock({}, NOON + 5 * M);
  assert.equal(r.state, 'locked'); assert.equal(r.banked, 20, 'on the shares bought back at 105'); assert.deepEqual(locks(w).map((l) => l.n), [1, 2]); assert.equal(sent(w, 'lockin-2-T1').length, 1);
  assert.equal((await w.levels({ stop: 101, target: 125 }, NOON + 6 * M)).ok, true); assert.equal(w.exits(), 'limit@125.00,stop@101.00');
  await w.tick(NOON + 7 * M); assert.equal(locks(w).length, 2, 'moving a level keeps the record');
  assert.equal((await w.close({ note: 'Done' }, NOON + 8 * M)).state, 'closed');
  const [tr] = await w.trades(); assert.equal(tr.pnl, 40); assert.equal(tr.r, 1); assert.equal(tr.closeNote, 'Done'); assert.equal(tr.closedBy, 'tony'); assert.equal(tr.locks.length, 2);
});

test('levels he moved, a target the bot watches, a stop alone and a fraction all come back as they were', async (t) => {
  const m = world(t);
  await m.levels({ stop: 95, target: 130 }); await m.lock({}, NOON + M);
  assert.equal(m.exits(), 'limit@130.00,stop@95.00'); assert.equal(body(m).hand.stop, 95); assert.equal(body(m).moved, undefined, 'the old orders are not the ones at work');

  const s = world(t, { kind: 'oto' });
  await s.lock(); assert.equal(sent(s, 'lockin')[0].order_class, 'oto'); assert.equal(s.exits(), 'stop@90.00');

  const h = world(t, { kind: 'oto' });
  await h.levels({ target: 115 }); assert.equal(body(h).hand.watch, true); await h.lock({}, NOON + M);
  assert.equal(sent(h, 'lockin')[0].order_class, 'oto', 'the bot watches the target'); h.px = 116; await h.tick(NOON + 2 * M); await h.tick(NOON + 3 * M);
  assert.equal(h.held, 0); assert.match((await h.trades())[0].exitWhy, /^TP hit: the target Tony set/);

  const f = world(t, { kind: 'oto', qty: 3.5 });
  const r = await f.lock();
  assert.equal(r.state, 'locked'); const [b] = sent(f, 'lockin'); assert.equal(b.order_class, undefined); assert.equal(b.time_in_force, 'day'); assert.equal(b.qty, '3.5');
  assert.equal(f.exits(), 'stop@90.00', 'a stop right after the fill'); assert.equal(f.held, 3.5);
});

test('a cancel that hangs: the check finishes it; one that never lands puts the trade back as it was', async (t) => {
  const w = world(t); w.stuckCancel = true;
  assert.equal((await w.lock()).state, 'soon'); assert.equal(under(w).step, 'selling'); assert.equal(w.sent.length, 0); assert.equal((await w.trades())[0].locking.step, 'selling');
  assert.equal((await w.lock({}, NOON + 1000)).status, 409); assert.equal((await w.close({}, NOON + 1000)).status, 409); assert.equal((await w.levels({ stop: 95 }, NOON + 1000)).status, 409); assert.equal((await w.lock({ undo: true }, NOON + 1000)).status, 409);
  w.stuckCancel = false; await w.tick(NOON + M);
  assert.equal(under(w), null); assert.equal(locks(w)[0].result, 'locked'); assert.equal(w.held, 4); assert.equal(fills(w).length, 3, 'recorded in the same check');

  const x = world(t); x.stuckCancel = true;
  await x.lock(); await x.tick(NOON + M); await x.tick(NOON + 2 * M); await x.tick(NOON + 3 * M);
  assert.equal(under(x), null); assert.equal(x.sent.filter((b) => b.type === 'market').length, 0); assert.equal(x.events('lock-kept-%').length, 1);
  assert.equal((await alerts(x)).filter((a) => a.title === 'Helios: AAA profit not locked in').length, 1);
  x.stuckCancel = false; await x.tick(NOON + 4 * M); await x.tick(NOON + 5 * M);
  assert.match(x.exits(), /stop@90/, 'its stop is back'); assert.equal(x.row().status, 'held');
});

test('the sale: refused, lost, never sent, and part filled', async (t) => {
  const no = world(t); no.sell = 'refuse';
  let r = await no.lock();
  assert.equal(r.state, 'kept'); assert.match(r.why, /Alpaca said/); assert.equal(no.held, 4); assert.equal(no.row().status, 'held'); assert.equal(locks(no).length, 0); assert.equal(no.exits(), 'stop@90.00');
  assert.equal(body(no).watch, true); no.px = 121; no.sell = undefined; await no.tick(); await no.tick(NOON + 2 * M);
  assert.equal(no.held, 0, 'its target is still kept, by the bot'); assert.match((await no.trades())[0].exitWhy, /^TP hit/);

  const lost = world(t); lost.sell = 'lost'; lost.buy = 'lost';
  r = await lost.lock();
  assert.equal(r.state, 'locked'); assert.equal(sent(lost, 'lockout').length, 1); assert.equal(sent(lost, 'lockin').length, 1); assert.equal(lost.held, 4); assert.equal(fills(lost).length, 3);

  const drop = world(t); drop.sell = 'dropped';
  assert.equal((await drop.lock()).state, 'soon'); assert.equal(drop.held, 4);
  drop.sell = undefined; await drop.tick(); assert.equal(locks(drop)[0].result, 'locked');

  const part = world(t); part.sell = 1;
  assert.equal((await part.lock()).state, 'soon'); assert.equal(part.held, 3);
  for (let i = 1; i <= 5; i++) await part.tick(NOON + i * M);
  assert.equal(part.held, 3); assert.equal(part.row().qty, 3); assert.equal(part.row().status, 'held'); assert.equal(part.exits(), 'stop@90.00'); assert.equal(locks(part)[0].result, 'part'); assert.equal(locks(part)[0].banked, 5); assert.equal(sent(part, 'lockin').length, 0);
  assert.equal(part.events('lock-part-%').length, 1);
  const half = world(t), legsOf = half.broker.orderWithLegs; half.sell = 1;   // Alpaca ends the sale part way while he waits
  half.broker.orderWithLegs = async (id) => { const o = half.orders.get(id); if (o && o.status === 'partially_filled') o.status = 'canceled'; return legsOf(id); };
  r = await half.lock();
  assert.deepEqual([r.state, r.qty, r.held, r.banked, r.sold], ['part', 1, 3, 5, 105], 'not "sold": the trade goes on'); assert.equal(half.row().status, 'held'); assert.equal(half.exits(), 'stop@90.00'); assert.equal(sent(half, 'lockin').length, 0);

  part.px = 110; await part.close({}, NOON + 10 * M); const [tr] = await part.trades(); assert.equal(tr.pnl, 35); assert.equal(tr.r, 0.875);
});

test('the buy-back: refused, too late, past a level, part filled', async (t) => {
  const no = world(t); no.buy = 'refuse';
  let r = await no.lock({ note: 'n' });
  assert.equal(r.state, 'sold'); assert.equal(r.banked, 20); assert.match(r.why, /insufficient buying power/); assert.equal(no.held, 0); assert.equal(no.row().status, 'closed'); assert.equal(no.exits(), '');
  let [tr] = await no.trades();
  assert.equal(tr.pnl, 20); assert.equal(tr.r, 0.5); assert.equal(tr.closedBy, 'tony'); assert.equal(tr.closeNote, 'n'); assert.equal(tr.exitWhy, 'Profit locked in by Tony at $105.00.'); assert.equal(tr.locks[0].result, 'sold'); assert.match(tr.locks[0].why, /buying power/);
  assert.equal((await alerts(no)).filter((a) => a.title === 'Helios: AAA sold, not bought back').length, 1);
  assert.ok(tr.hold, 'its time limit stays with it');
  assert.equal((await no.note({ note: 'Later' })).note, 'Later'); assert.equal((await no.trades())[0].closeNote, 'Later'); await no.note({ note: ' ' }); assert.equal((await no.trades())[0].closeNote, undefined);
  await no.tick(); await no.tick(NOON + 9 * M); assert.equal(no.held, 0); assert.equal(sent(no, 'lockin').length, 1, 'never tried again');

  const late = world(t); late.buy = 'dropped';
  assert.equal((await late.lock()).state, 'soon'); assert.equal(late.row().status, 'held', 'flat, but not closed: it is being bought back'); assert.equal((await late.trades())[0].locking.step, 'buying');
  for (let i = 1; i <= 5; i++) await late.tick(NOON + i * M);
  assert.equal(late.row().status, 'closed'); assert.match(locks(late)[0].why, /within 5 minutes/); assert.equal((await late.trades())[0].pnl, 20);

  for (const [quote, said] of [[89, /reached the stop/], [121, /reached the target/]]) { const p = world(t); p.quote = quote; r = await p.lock(); assert.equal(r.state, 'sold'); assert.match(r.why, said); assert.equal(sent(p, 'lockin').length, 0); }

  const part = world(t); part.buy = 1;
  assert.equal((await part.lock()).state, 'soon'); await part.tick();
  assert.equal(part.held, 1); assert.equal(part.row().qty, 1); assert.equal(locks(part)[0].result, 'part'); assert.equal(locks(part)[0].back, 1); assert.equal(part.exits(), 'stop@90.00', 'the shares held have their stop in the same check');
  assert.equal((await alerts(part)).filter((a) => a.title === 'Helios: AAA only partly bought back').length, 1);
  await part.close({}, NOON + 5 * M); [tr] = await part.trades(); assert.equal(tr.pnl, 20); assert.equal(tr.r, 0.5, 'on the first four shares');
});

test('a crash after any step is picked up by the next check, never a second order', async (t) => {
  // Every call to Alpaca in turn is the last one that got out; then the next checks run.
  for (let stopAt = 1, more = true; more; stopAt++) {
    const w = world(t), real = { ...w.broker }; let n = 0, dead = true;
    for (const k of Object.keys(real)) w.broker[k] = async (...a) => { if (dead && ++n >= stopAt) throw new Error('the worker died'); return real[k](...a); };
    await w.lock(); more = n >= stopAt; dead = false;
    for (let i = 1; i <= 7; i++) await w.tick(NOON + i * M);
    const label = 'died at call ' + stopAt;
    assert.ok(sent(w, 'lockout').length <= 1 && sent(w, 'lockin').length <= 1, label + ': sent once'); assert.equal(under(w), null, label);
    assert.ok(w.held === 4 ? /stop@90/.test(w.exits()) && w.row().status === 'held' : w.held === 0 && w.row().status === 'closed', `${label}: ${w.held} held, ${w.exits()}, ${w.row().status}`);
    const net = fills(w).reduce((s, f) => s + (f.side === 'buy' ? f.qty : -f.qty), 0); assert.equal(net, w.held, label + ': the record matches Alpaca');
    assert.ok(stopAt < 80);
  }
});

test('an exit, a stop, a loss limit, a pause, a halt or the kill switch in between: not bought back', async (t) => {
  for (const [name, make] of [
    ['an exit', async (w) => w.tick(NOON + M, { exits: [{ id: 'T1', book: 'paper', why: 'Signal exit' }] })],
    ['a pause', async (w) => { w.conn.prepare("INSERT INTO bot_settings (at, author, reason, body) VALUES (2,'tony','x',?)").run(JSON.stringify({ mode: 'paper', paused: true })); await w.tick(); }],
    ['a halt', async (w) => { w.conn.prepare("UPDATE bot_state SET halted = 'kill switch' WHERE id = 1").run(); await w.tick(); }],
    ['a loss limit', async (w) => { w.broker.account = async () => ({ equity: '1000', last_equity: '100000', buying_power: '1' }); await w.tick(); }],
  ]) {
    const w = world(t); w.buy = 'dropped'; await w.lock(); w.buy = undefined; await make(w);
    assert.equal(w.held, 0, name); assert.equal(w.row().status, 'closed', name); assert.equal(locks(w)[0].result, 'sold', name); assert.ok(locks(w)[0].why, name); assert.equal((await w.trades())[0].pnl, 20, name);
  }
  const s = world(t); s.stuckCancel = true; await s.lock(); s.stuckCancel = false;
  s.now = NOON + M; s.fill(s.orders.get('sl'), 90); await s.tick();
  assert.equal(s.row().status, 'closed'); assert.match((await s.trades())[0].exitWhy, /^SL hit/); assert.equal(s.sent.length, 0, 'its stop won');
  const refuses = [['paused', { mode: 'paper', paused: true }], ['off', { mode: 'off', paused: false }]];
  for (const [said, set] of refuses) { const w = world(t); w.conn.prepare("INSERT INTO bot_settings (at, author, reason, body) VALUES (2,'tony','x',?)").run(JSON.stringify(set)); const r = await w.lock(); assert.equal(r.status, 409); assert.match(r.error, new RegExp(said)); assert.equal(w.sent.length, 0); }
});

test('a short that cannot be borrowed, a close he asked for, and the last minutes are refused before anything is sent', async (t) => {
  const s = world(t, SHORT); s.asset = { easy_to_borrow: false }; assert.match((await s.lock()).error, /does not lend it/); assert.equal(s.exits(), 'limit@80,stop@110');
  const c = world(t); await c.close({}, EVENING); assert.match((await c.lock({}, EVENING + 1000)).error, /asked to close/);
  const l = world(t); assert.match((await l.lock({}, NOON + 237 * M)).error, /too close/); assert.equal(l.sent.length, 0);
});

test('with the market closed it waits for the open, can be withdrawn, and goes only if still in profit', async (t) => {
  const w = world(t);
  let r = await w.lock({ note: 'Lock it' }, EVENING);
  assert.equal(r.state, 'queued'); assert.equal(w.sent.length, 0); assert.equal(w.exits(), 'limit@120,stop@90'); let [tr] = await w.trades(); assert.deepEqual(tr.locking, { step: 'asked', at: EVENING, qty: 4, note: 'Lock it' });
  assert.equal((await w.levels({ stop: 91 }, EVENING + 500)).ok, true, 'its levels can still move');
  assert.equal((await w.lock({ undo: true }, EVENING + 1000)).state, 'open'); assert.equal((await w.trades())[0].locking, undefined); assert.equal(w.events('hand-lock-%').length, 2);
  const open = NOON + DAY;
  await w.lock({}, EVENING + 2000); await w.tick(open); assert.equal(locks(w)[0].result, 'locked'); assert.equal(w.held, 4); assert.equal(fills(w).length, 3);

  const x = world(t); await x.lock({}, EVENING); x.px = 99; await x.tick(open);
  assert.equal(x.sent.length, 0); assert.equal(under(x), null); assert.equal(x.row().status, 'held'); assert.equal(x.events('lock-not-%').length, 1); assert.equal(x.exits(), 'limit@120,stop@90');
  const y = world(t); await y.lock({}, EVENING); assert.equal((await y.close({}, EVENING + 1000)).state, 'queued'); assert.equal(under(y), null, 'a close takes its place');
});

test('a fill Alpaca reports late still lands on the trade, and nothing is graded until it does', async (t) => {
  const w = world(t), fillsNow = w.broker.fills; w.broker.fills = async () => []; w.buy = 'refuse';
  await w.lock(); let [tr] = await w.trades();
  assert.equal(tr.status, 'closed'); assert.ok(tr.pnl == null, 'no false loss'); w.broker.fills = fillsNow; await w.tick(NOON + 15 * M); [tr] = await w.trades();
  assert.equal(tr.pnl, 20); assert.match(tr.exitWhy, /^Profit locked in by Tony/);
});

test('a split after a lock scales the lock too', async (t) => {
  const w = world(t); await w.lock(); w.split(2, 52.5);
  for (const o of w.orders.values()) if (o.of && o.type === 'limit') o.status = 'canceled';
  for (let i = 0; i < 4; i++) await w.tick(NOON + DAY + i * M);
  const [k] = locks(w); assert.equal(w.row().qty, 8); assert.equal(k.qty, 8); assert.equal(k.sold, 52.5); assert.equal(k.bought, 52.5); assert.equal(k.banked, 20);
});

// The bugs found on the way (docs/TradeHub/lock-profit.md).
test('bug 1: an exit waiting on its stop and the failed partial exits survive an order refresh', async (t) => {
  const w = world(t), h = body(w); Object.assign(h, { exitDue: { at: NOON, why: 'Signal exit' }, scaleTries: 1, legs: [] });
  w.conn.prepare('UPDATE bot_order_intents SET order_body = ?').run(JSON.stringify(h));
  const { syncIntents, liveIntents } = await import('../workers3/quant-bot/lib/orders.js');
  const DB = { prepare: (sql) => { const q = w.conn.prepare(sql), b = (...a) => ({ first: async () => q.get(...a) ?? null, all: async () => ({ results: q.all(...a) }), run: async () => ({ meta: q.run(...a) }), _now: () => q.run(...a) }); return { ...b(), bind: b }; }, batch: async (l) => l.map((x) => x._now()) };
  await syncIntents(DB, w.broker, await liveIntents(DB), await w.broker.positions(), [await w.broker.orderByClient('T1')], NOON);
  assert.equal(body(w).legs.length, 2, 'refreshed'); assert.equal(body(w).exitDue.why, 'Signal exit'); assert.equal(body(w).scaleTries, 1);
});

test('bug 2: an open trade has no close time', async (t) => {
  const w = world(t); assert.equal((await w.trades())[0].closed, null); await w.close(); assert.ok((await w.trades())[0].closed > 0);
});

test('bug 3: the brief and the forecast review leave out a trade whose closing fill is late, and grade a locked one on its first risk', async (t) => {
  const { dayTrades } = await import('../workers3/quant-bot/lib/brief.js'), { forecastRows } = await import('../workers3/quant-bot/lib/learned.js'), { LOCKS_SQL } = await import('../workers3/quant-bot/lib/ledger.js');
  const graded = (w) => forecastRows(w.conn.prepare("SELECT o.client_id, o.style, o.side, o.entry_price, COALESCE(o.stop0, o.stop) AS stop, '{\"pWin\":0.5}' AS expect, " + LOCKS_SQL + ', f.side AS fside, f.qty, f.price, f.ts FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id').all());
  const read = (w) => ({ prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: w.conn.prepare(sql).all(...a) }) }) }) });
  const late = world(t), all = late.broker.fills; late.broker.fills = async () => []; late.buy = 'refuse'; await late.lock();
  assert.equal(late.row().status, 'closed'); assert.deepEqual([await dayTrades(read(late), 0, NOON + DAY), graded(late)], [[], []], 'was the whole position lost');
  late.broker.fills = all; await late.tick(NOON + 15 * M);
  assert.deepEqual((await dayTrades(read(late), 0, NOON + DAY)).map((x) => [x.pnl, x.r]), [[20, 0.5]]); assert.deepEqual(graded(late).map((x) => x.r), [0.5]);
  const w = world(t); await w.lock(); w.px = 110; await w.close({}, NOON + 5 * M); await w.tick(NOON + 6 * M);
  assert.deepEqual((await dayTrades(read(w), 0, NOON + DAY)).map((x) => [x.pnl, x.r]), [[40, 1]], 'its first four shares, not eight'); assert.deepEqual(graded(w).map((x) => x.r), [1]);
});
test('bug 4: a target whose order went with a lost bracket is still taken', async (t) => {
  const w = world(t); for (const id of ['tp', 'sl']) w.orders.get(id).status = 'canceled';
  await w.tick(); assert.equal(w.exits(), 'stop@90.00'); w.px = 121; await w.tick(NOON + 2 * M); await w.tick(NOON + 3 * M);
  assert.equal(w.held, 0); assert.match((await w.trades())[0].exitWhy, /^TP hit/);
});

test('bug 5: a closed trade whose closing fill is late never marks the whole position as lost', async (t) => {
  const w = world(t), all = w.broker.fills; w.broker.fills = async () => []; w.broker.orderWithLegs = async () => null;
  w.now = NOON; w.fill(w.orders.get('tp'), 120); await w.tick(NOON + 15 * M);
  assert.deepEqual(w.conn.prepare('SELECT equity FROM bot_equity').all(), []); w.broker.fills = all;
  await w.tick(NOON + 16 * M); await w.tick(NOON + 30 * M); assert.ok(w.conn.prepare('SELECT equity FROM bot_equity').all().every((x) => x.equity === 80));
});

// Tony's own hand on a Helios position (workers3/quant-bot lib/by-hand.js, 2026-12-28): closing it, and moving its stop and
// target, against the real quant-bot schema in SQLite and a played Alpaca that behaves as the real one was measured: a
// bracket's held stop is missing from the open list, a replace answers a new order id a moment before it settles, and
// shares held by an exit cannot be sold until its cancel lands.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const hand = import('../workers3/quant-bot/lib/by-hand.js'), cycle = import('../workers3/quant-bot/lib/paper-cycle.js'), life = import('../workers3/quant-bot/lib/lifecycle.js');
const NOON = Date.parse('2026-12-28T12:00:00-05:00'), EVENING = Date.parse('2026-12-28T19:00:00-05:00'), DAY = 86_400_000;
const SPEC = JSON.stringify({ id: 's', timeframe: '1d', horizon: 'swing', side: 'long', universe: { symbols: ['AAA'] }, entry: { all: [] }, exit: { any: [{ stop: 1 }] } });

function db(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  conn.prepare("INSERT INTO bot_settings (at, author, reason, body) VALUES (1, 'tony', 'fixture', ?)").run(JSON.stringify({ mode: 'paper', paused: false }));
  const bind = (sql, ...a) => { const q = conn.prepare(sql); return { bind: (...v) => bind(sql, ...v), first: async () => q.get(...a) ?? null, all: async () => ({ results: q.all(...a) }), run: async () => ({ meta: q.run(...a) }), _now: () => (/^\s*select/i.test(sql) ? { results: q.all(...a) } : { meta: q.run(...a) }) }; };
  return { conn, DB: { prepare: bind, batch: async (l) => l.map((s) => s._now()) } };
}

/** One position and its exits at a played Alpaca. kind: 'bracket' (target live, stop held) | 'oto' (a stop alone) | 'bare' (none). */
function world(t, { side = 'long', qty = 4, kind = 'bracket', entry = 100, stop = 90, target = 120, px = 105, groups = true } = {}) {
  const { conn, DB } = db(t), out = side === 'long' ? 'sell' : 'buy', a = { px, held: qty, calls: [], fills: [], settle: 0, n: 0, refuse: null, lose: false, stuckCancel: false };
  const orders = new Map(), add = (o) => { const x = { id: 'o' + (++a.n), symbol: 'AAA', status: 'new', filled_qty: '0', qty: String(qty), side: out, ...o }; orders.set(x.id, x); return x; };
  const group = groups ? { group_id: 'g1' } : {};
  const parent = add({ id: 'entry', client_order_id: 'T1', side: side === 'long' ? 'buy' : 'sell', type: 'limit', status: 'filled', filled_qty: String(qty) });
  const tp = kind === 'bracket' ? add({ id: 'tp', type: 'limit', limit_price: String(target), ...group }) : null;
  const sl = kind !== 'bare' ? add({ id: 'sl', type: 'stop', stop_price: String(stop), status: kind === 'bracket' ? 'held' : 'new', ...group }) : null;
  const legs = () => [...orders.values()].filter((o) => o !== parent && !String(o.client_order_id || '').startsWith('stop-') && o.type !== 'market');
  const live = (o) => ['new', 'held', 'accepted', 'pending_replace', 'pending_cancel', 'partially_filled'].includes(o.status);
  const settle = () => { if (a.settle > 0 && --a.settle > 0) return; for (const o of orders.values()) { if (o.next) { orders.get(o.replaces).status = 'replaced'; o.status = o.next; delete o.next; } if (o.status === 'pending_cancel' && !a.stuckCancel) o.status = 'canceled'; } };
  const err = (m, status) => Object.assign(new Error('Alpaca ' + status + ': ' + m), { status });
  const view = (o) => { const { next, ...x } = o; return { ...x }; };
  a.orders = orders; a.exits = () => [...orders.values()].filter((o) => o !== parent && live(o) && o.status !== 'pending_replace').map((o) => o.type + '@' + (o.stop_price || o.limit_price || 'mkt')).sort().join();
  const pos = () => (a.held ? { symbol: 'AAA', side, qty: String(side === 'long' ? a.held : -a.held), current_price: String(a.px), avg_entry_price: String(entry), qty_available: [...orders.values()].some((o) => o !== parent && live(o)) ? '0' : String(a.held), unrealized_pl: '0', market_value: String(a.held * a.px) } : null);
  a.fill = (o, price) => { o.status = 'filled'; o.filled_qty = o.qty; a.fills.push({ id: 'f' + a.fills.length, order_id: o.id, symbol: 'AAA', side: out, qty: String(a.held), price: String(price), transaction_time: new Date(a.now).toISOString() }); a.held = 0; for (const x of orders.values()) if (x !== o && live(x)) x.status = 'canceled'; };
  a.now = NOON;
  a.broker = {
    account: async () => ({ equity: '100000', last_equity: '100000', buying_power: '200000' }),
    positions: async () => (pos() ? [pos()] : []), position: async () => pos(),
    orders: async () => { a.calls.push('orders'); settle(); return [...orders.values()].filter((o) => o !== parent && live(o) && o.status !== 'held').map(view); },   // the held stop is not in it
    orderWithLegs: async (id) => { settle(); const o = orders.get(id); return o ? { ...view(o), legs: o === parent && !a.hideLegs ? legs().map(view) : [] } : null; },
    orderByClient: async () => ({ ...view(parent), legs: legs().map(view) }),
    fills: async () => a.fills, latestTrades: async () => ({}),
    cancel: async (id) => { a.calls.push('cancel ' + id); const o = orders.get(id); o.status = 'pending_cancel'; if (o.group_id || kind === 'bracket') for (const x of orders.values()) if (x !== parent && x !== o && live(x)) x.status = 'pending_cancel'; if (!a.settle) a.settle = 1; },
    replace: async (id, body) => {
      a.calls.push('replace ' + id + ' ' + JSON.stringify(body));
      if (a.refuse) throw err(a.refuse, 422);
      const o = orders.get(id), n = add({ ...o, id: 'r' + a.n, ...body, replaces: id, status: 'pending_new', next: o.status });
      o.status = 'pending_replace'; a.settle = a.slow || 1;
      if (a.lose) throw err('timeout', 504);
      return view(n);
    },
    submit: async (body) => { a.calls.push('submit ' + body.type + ' ' + (body.stop_price || '')); if (pos().qty_available === '0') throw err('insufficient qty available for order (requested: 4, available: 0)', 403); return view(add({ ...body, status: 'new' })); },
    close: async () => {
      a.calls.push('close');
      if (a.refuseClose) throw err(a.refuseClose, 422);
      if (pos().qty_available === '0') throw err('insufficient qty available for order (requested: 4, available: 0)', 403);
      const o = add({ type: 'market', client_order_id: 'mkt' }); if (!a.noFill) a.fill(o, a.px); return view(o);
    },
  };
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,opened,status,why,spec,broker_id,order_body) VALUES ('T1','AAA','s',1,?,'swing',?,?,?,?,1,?,?,'held','fixture',?,'entry',?)")
    .run(side, qty, entry, stop, kind === 'bracket' ? target : null, NOON - 3 * DAY, NOON - 3 * DAY, SPEC, JSON.stringify({ ...parent, legs: [tp, sl].filter(Boolean).map(view) }));
  conn.prepare("INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES ('in','T1',?,?,?,?)").run(NOON - 3 * DAY, qty, entry, side === 'long' ? 'buy' : 'sell');
  const ask = { id: 'T1', book: 'paper', confirm: true, by: 'tony' }, env = { DB };
  a.row = () => conn.prepare("SELECT * FROM bot_order_intents WHERE client_id = 'T1'").get();
  a.events = (like = '%') => conn.prepare('SELECT * FROM bot_events WHERE event_key LIKE ? ORDER BY id').all(like);
  const run = (fn) => async (more = {}, now = NOON) => { a.now = now; const r = await (await hand)[fn](env, { ...ask, ...more }, { broker: a.broker, now, pause: 0 }); return { status: r.status, ...(await r.json()) }; };
  a.close = run('postCloseTrade'); a.levels = run('postLevels');
  a.tick = async (now = NOON + 60_000, input = {}) => { a.now = now; return (await cycle).paperCycle(env, { now, session: { date: '2026-12-28', open: true, half: false, minutes: 720, openMin: 570, closeMin: 960 }, outcomes: [], exits: [], rows: [], trails: [], scales: [], ...input }, a.broker, () => now); };
  a.trades = async () => (await (await (await life).getTrades({ DB }, new URL('https://x/trades?journal=1'))).json()).trades;
  a.conn = conn;
  return a;
}

test('only Tony, confirmed, on a known trade', async (t) => {
  const w = world(t);
  for (const bad of [{ confirm: false }, { by: 'neo' }, { by: undefined }, { book: 'x' }, { id: 5 }]) assert.equal((await w.close(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await w.close({ id: 'nope' })).status, 404);
  for (const bad of [{}, { stop: 'x' }, { stop: -1 }, { target: 0 }, { stop: 95, by: 'neo' }]) assert.equal((await w.levels(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await w.close({ book: 'live' })).status, 409, 'Live (mock) not set up here');
  assert.deepEqual(w.calls, [], 'Alpaca was never touched');
});

test('a manual close frees the shares, sells, and is recorded as closed by Tony at once', async (t) => {
  for (const o of [{ side: 'long', px: 105, pnl: 20 }, { side: 'short', stop: 110, target: 80, px: 95, pnl: 20 }, { kind: 'oto', px: 95, pnl: -20 }]) {
    const w = world(t, o), r = await w.close();
    assert.equal(r.ok, true); assert.equal(r.state, 'closed'); assert.equal(r.price, o.px); assert.equal(r.qty, 4);
    assert.equal(w.row().status, 'closed'); assert.equal(w.held, 0); assert.equal(w.exits(), '');
    const [tr] = await w.trades();
    assert.equal(tr.closedBy, 'tony'); assert.equal(tr.pnl, o.pnl); assert.equal(tr.exitWhy, `Closed manually by Tony at $${o.px}.00.`);
    await w.tick();
    assert.equal(w.events('fill-%').length, 1, 'one exit line, never two'); assert.equal((await w.trades())[0].pnl, o.pnl);
    assert.equal((await w.close()).status, 409, 'already closed');
  }
});

test('a close Alpaca cannot take yet is finished by the minute check, still as his', async (t) => {
  const w = world(t);
  w.stuckCancel = true;
  let r = await w.close();
  assert.equal(r.state, 'soon'); assert.equal((await w.trades())[0].closeAsked, NOON);
  w.stuckCancel = false;
  await w.tick(); await w.tick(NOON + 120_000);
  assert.equal(w.row().status, 'closed'); assert.equal((await w.trades())[0].closedBy, 'tony');

  const x = world(t);
  x.noFill = true;
  r = await x.close();
  assert.equal(r.state, 'sent'); assert.equal(x.row().status, 'closing'); assert.equal((await x.close()).status, 409);
  await x.tick();
  assert.equal(x.calls.filter((c) => c === 'close').length, 2, 'the first refused, the second taken: the check never sends a third');
  x.fill([...x.orders.values()].find((o) => o.type === 'market'), 104); await x.tick(NOON + 120_000);
  assert.equal((await x.trades())[0].exitWhy, 'Closed manually by Tony at $104.00.');
});

test('with the market closed it waits, keeps its stop, and can be withdrawn', async (t) => {
  const w = world(t);
  let r = await w.close({}, EVENING);
  assert.equal(r.state, 'queued'); assert.equal(w.exits(), 'limit@120,stop@90'); assert.ok(!w.calls.includes('close'));
  r = await w.close({ undo: true }, EVENING);
  assert.equal(r.state, 'open');
  await w.tick(); assert.equal(w.held, 4); assert.equal((await w.trades())[0].closeAsked, undefined);
  await w.close({}, EVENING); await w.tick(); await w.tick(NOON + 120_000);
  assert.equal(w.held, 0); assert.equal((await w.trades())[0].closedBy, 'tony');
});

test('a stop that fills before the queued close is a stop, not his close', async (t) => {
  const w = world(t);
  await w.close({}, EVENING);
  w.now = NOON; w.fill(w.orders.get('sl'), 89); await w.tick();
  const [tr] = await w.trades();
  assert.equal(tr.closedBy, undefined); assert.match(tr.exitWhy, /^SL hit at \$89\.00/);
});

test('nothing is sent when the broker no longer holds it, the bot is off, or a kill is running', async (t) => {
  const w = world(t); w.held = 0;
  assert.match((await w.close()).error, /no longer holds AAA/); assert.match((await w.levels({ stop: 95 })).error, /no longer holds AAA/);
  const k = world(t); k.conn.prepare('UPDATE bot_state SET kill_pending = 1').run();
  assert.match((await k.close()).error, /kill switch/); assert.match((await k.levels({ stop: 95 })).error, /kill switch/);
  const f = world(t); f.conn.prepare("INSERT INTO bot_settings (at, author, reason, body) VALUES (2, 'tony', 'off', ?)").run(JSON.stringify({ mode: 'off' }));
  assert.match((await f.close()).error, /Helios is off/); assert.match((await f.levels({ stop: 95 })).error, /Helios is off/);
  for (const x of [w, k, f]) assert.ok(!x.calls.some((c) => /replace|close|cancel/.test(c)));
});

test('stop and target move at Alpaca, in both directions, and the bot keeps them', async (t) => {
  for (const o of [{ side: 'long', px: 105, stop: 95, target: 130, loose: 80 }, { side: 'short', at: { stop: 110, target: 80 }, px: 95, stop: 105, target: 70, loose: 120 }]) for (const groups of [true, false]) {
    if (!groups) continue;
    const w = world(t, { side: o.side, px: o.px, ...(o.at || {}) });
    let r = await w.levels({ stop: o.stop, target: o.target });
    assert.deepEqual({ ok: r.ok, stop: r.stop, target: r.target, soon: r.soon }, { ok: true, stop: o.stop, target: o.target, soon: undefined });
    assert.equal(w.exits(), [`limit@${o.target}.00`, `stop@${o.stop}.00`].join());
    r = await w.levels({ stop: o.loose });
    assert.equal(r.ok, true); assert.equal(w.row().stop, o.loose); assert.equal(w.row().stop0, o.at ? 110 : 90, 'R stays counted from the first stop');
    const before = w.calls.length;
    await w.tick(); await w.tick(NOON + 120_000);
    assert.ok(!w.calls.slice(before).some((c) => /replace|submit|cancel|close/.test(c)), 'the check leaves a looser stop alone: ' + w.calls.slice(before));
    assert.equal(w.events('pending-stop%').length, 0, 'and never says the position is unprotected');
    const [tr] = await w.trades();
    assert.deepEqual(tr.hand, { stop: o.loose, target: o.target });
    assert.equal(tr.stopMoves.length, 3); assert.match(tr.stopMoves.at(-1).why, /^Stop moved by Tony to \$/);
  }
});

test('a stop set by hand is not trailed or moved to breakeven; one he left alone still is', async (t) => {
  const w = world(t), trail = { trails: [{ id: 'T1', stop: 99, why: 'atr' }] };
  await w.levels({ target: 125 }); await w.tick(NOON + 60_000, trail);
  assert.equal(w.row().stop, 99);
  await w.levels({ stop: 92 }); await w.tick(NOON + 120_000, trail);
  assert.equal(w.row().stop, 92); assert.match(w.exits(), /stop@92/);
});

test('levels on the wrong side of the price are refused in words', async (t) => {
  const w = world(t), s = world(t, { side: 'short', stop: 110, target: 80, px: 95 });
  assert.match((await w.levels({ stop: 105 })).error, /below the price now, \$105\.00/); assert.match((await w.levels({ target: 104 })).error, /above the price now/);
  assert.match((await s.levels({ stop: 94 })).error, /above the price now/); assert.match((await s.levels({ target: 96 })).error, /below the price now/);
  assert.equal(w.exits() + s.exits(), 'limit@120,stop@90limit@80,stop@110');
});

test('a refused, a lost and a slow answer each end in the truth', async (t) => {
  const no = world(t); no.refuse = 'order is not open';
  let r = await no.levels({ stop: 95 });
  assert.equal(r.ok, false); assert.equal(r.stop, 90); assert.match(r.error, /The stop stays at \$90\.00\. Alpaca said: .*order is not open/); assert.equal(no.row().stop, 90); assert.equal(no.events('hand-%').length, 0);
  const lost = world(t); lost.lose = true;
  r = await lost.levels({ stop: 95 });
  assert.equal(r.ok, true, 'the answer was lost, the order moved'); assert.equal(lost.row().stop, 95);
  const slow = world(t); slow.slow = 99;
  r = await slow.levels({ stop: 95 });
  assert.equal(r.ok, true); assert.equal(r.soon, true); assert.match((await slow.levels({ stop: 96 })).error, /still working on the last change/);
});

test('the moved stop is still found when Alpaca shows it nowhere but under its own id', async (t) => {
  const w = world(t);
  await w.levels({ stop: 85 }); w.hideLegs = true;
  for (const o of w.orders.values()) delete o.group_id;
  await w.tick();
  assert.equal(w.events('pending-stop%').length, 0); assert.ok(!w.calls.some((c) => /submit/.test(c)));
});

test('a target where there was none is watched by the bot and closes the trade when reached', async (t) => {
  const w = world(t, { kind: 'oto' });
  const r = await w.levels({ target: 110 });
  assert.equal(r.ok, true); assert.equal(r.target, 110); assert.equal(w.exits(), 'stop@90'); assert.ok(!w.calls.some((c) => /replace/.test(c)));
  await w.tick(); assert.equal(w.held, 4);
  w.px = 110.5; await w.tick(NOON + 120_000); await w.tick(NOON + 180_000);
  assert.equal(w.held, 0); const [tr] = await w.trades();
  assert.match(tr.exitWhy, /^TP hit: the target Tony set, \$110\.00, was reached; closed at \$110\.50/); assert.equal(tr.closedBy, undefined);
});

test('with no stop resting, a new one goes on at once in the session and at the open otherwise', async (t) => {
  const w = world(t, { kind: 'bare' });
  let r = await w.levels({ stop: 88 });
  assert.equal(r.ok, true); assert.equal(r.soon, undefined); assert.equal(w.exits(), 'stop@88.00');
  const e = world(t, { kind: 'bare' });
  r = await e.levels({ stop: 88 }, EVENING);
  assert.equal(r.soon, true); assert.equal(e.exits(), ''); await e.tick(); assert.equal(e.exits(), 'stop@88.00');
});

test('an exit at a level he set says so', async (t) => {
  const w = world(t);
  await w.levels({ stop: 98, target: 130 });
  w.fill([...w.orders.values()].find((o) => o.stop_price === '98.00' && o.status === 'held'), 97.9); await w.tick();
  assert.equal((await w.trades())[0].exitWhy, 'SL hit at $97.90 (stop $98.00, set by Tony).');
});

test('a close after moving the levels still frees the shares', async (t) => {
  const w = world(t);
  await w.levels({ stop: 95, target: 130 });
  assert.equal((await w.close()).state, 'closed'); assert.equal(w.exits(), '');
});

test('his own level moves raise no alert', async () => {
  const { eventItem, liveItem } = await import('../workers3/quant-bot/lib/outbox.js');
  const e = { id: 1, kind: 'stop-move', event_key: 'hand-stop-T1-1', symbol: 'AAA', ts: NOON, why: 'x' };
  assert.equal(eventItem(e), null); assert.equal(liveItem(e), null); assert.ok(eventItem({ ...e, event_key: 'trail-T1' }));
});

// A played Alpaca holding one Helios position, on the real quant-bot schema in SQLite (quant-bot-by-hand.test.js and
// quant-bot-splits.test.js). It behaves as the real one was measured: a bracket's held stop is missing from the open list, a
// replace answers a new order id a moment before it settles, and shares held by an exit cannot be sold until its cancel lands.
'use strict';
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
function world(t, { side = 'long', qty = 4, kind = 'bracket', entry = 100, stop = 90, target = 120, px = 105} = {}) {
  const { conn, DB } = db(t), out = side === 'long' ? 'sell' : 'buy', a = { px, held: qty, calls: [], fills: [], settle: 0, n: 0, refuse: null, lose: false, stuckCancel: false };
  const AT = side === 'long' ? NOON - 3 * DAY : NOON - 3_600_000;   // Helios never carries a short overnight
  const orders = new Map(), add = (o) => { const x = { id: 'o' + (++a.n), symbol: 'AAA', status: 'new', filled_qty: '0', qty: String(qty), side: out, ...o }; orders.set(x.id, x); return x; };
  const group = { group_id: 'g1' };
  const parent = add({ id: 'entry', client_order_id: 'T1', side: side === 'long' ? 'buy' : 'sell', type: 'limit', status: 'filled', filled_qty: String(qty) });
  const tp = kind === 'bracket' ? add({ id: 'tp', type: 'limit', limit_price: String(target), ...group }) : null;
  const sl = kind !== 'bare' ? add({ id: 'sl', type: 'stop', stop_price: String(stop), status: kind === 'bracket' ? 'held' : 'new', ...group }) : null;
  const legs = () => [...orders.values()].filter((o) => o !== parent && !String(o.client_order_id || '').startsWith('stop-') && o.type !== 'market');
  const live = (o) => ['new', 'held', 'accepted', 'pending_replace', 'pending_cancel', 'partially_filled'].includes(o.status);
  const settle = () => { if (a.settle > 0 && --a.settle > 0) return; for (const o of orders.values()) { if (o.next) { orders.get(o.replaces).status = 'replaced'; o.status = o.next; delete o.next; } if (o.status === 'pending_cancel' && !a.stuckCancel) o.status = 'canceled'; } };
  const err = (m, status) => Object.assign(new Error('Alpaca ' + status + ': ' + m), { status });
  const view = (o) => { const { next, ...x } = o; return { ...x }; };
  a.orders = orders; a.exits = () => [...orders.values()].filter((o) => o !== parent && live(o) && o.status !== 'pending_replace').map((o) => o.type + '@' + (o.stop_price || o.limit_price || 'mkt')).sort().join();
  const pos = () => (a.held ? { symbol: 'AAA', side, qty: String(side === 'long' ? a.held : -a.held), current_price: String(a.px), avg_entry_price: String(a.avg ?? entry), ...(a.last ? { lastday_price: String(a.last) } : {}), qty_available: [...orders.values()].some((o) => o !== parent && live(o)) ? '0' : String(a.held), unrealized_pl: '0', market_value: String(a.held * a.px) } : null);
  a.fill = (o, price) => { o.status = 'filled'; o.filled_qty = o.qty; a.fills.push({ id: 'f' + a.fills.length, order_id: o.id, symbol: 'AAA', side: out, qty: String(a.held), price: String(price), transaction_time: new Date(a.now).toISOString() }); a.held = 0; for (const x of orders.values()) if (x !== o && live(x)) x.status = 'canceled'; };
  a.now = NOON;
  /** Alpaca applies an r-for-1 split: its shares and average, and the resting orders the way `orders` says. */
  a.split = (r, px, { stop: moves = true, cancel = false, shares: n = a.held * r } = {}) => {
    a.last = a.px; a.px = px; a.held = n; a.avg = entry / r;
    for (const o of orders.values()) if (o !== parent && live(o)) { if (cancel) o.status = 'canceled'; else if (moves && o.type === 'stop') Object.assign(o, { stop_price: String(Number(o.stop_price) / r), qty: String(n) }); }
  };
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
    .run(side, qty, entry, stop, kind === 'bracket' ? target : null, AT, AT, SPEC, JSON.stringify({ ...parent, legs: [tp, sl].filter(Boolean).map(view) }));
  conn.prepare("INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES ('in','T1',?,?,?,?)").run(AT, qty, entry, side === 'long' ? 'buy' : 'sell');
  const ask = { id: 'T1', book: 'paper', confirm: true, by: 'tony' }, env = { DB };
  a.row = () => conn.prepare("SELECT * FROM bot_order_intents WHERE client_id = 'T1'").get();
  a.events = (like = '%') => conn.prepare('SELECT * FROM bot_events WHERE event_key LIKE ? ORDER BY id').all(like);
  const run = (fn) => async (more = {}, now = NOON) => { a.now = now; const r = await (await hand)[fn](env, { ...ask, ...more }, { broker: a.broker, now, pause: 0 }); return { status: r.status, ...(await r.json()) }; };
  a.close = run('postCloseTrade'); a.levels = run('postLevels'); a.note = run('postNote');
  a.tick = async (now = NOON + 60_000, input = {}) => { a.now = now; return (await cycle).paperCycle(env, { now, session: { date: new Date(now - 5 * 3_600_000).toISOString().slice(0, 10), open: true, half: false, minutes: 720, openMin: 570, closeMin: 960 }, outcomes: [], exits: [], rows: [], trails: [], scales: [], ...input }, a.broker, () => now); };
  a.trades = async () => (await (await (await life).getTrades({ DB }, new URL('https://x/trades?journal=1'))).json()).trades;
  a.conn = conn;
  return a;
}

module.exports = { world, NOON, EVENING, DAY };

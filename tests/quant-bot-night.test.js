// Batch 5 D9 (A1-Priv docs/TradeHub/quant-desk.md): the overnight mental stop (quant-bot lib/night-guard.js), paper's book and Live (mock)'s, against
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
const RUN = 5 * 60_000;

function book(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  conn.prepare("INSERT INTO bot_settings (at, author, reason, body) VALUES (1, 'tony', 'fixture', ?)").run(JSON.stringify({ mode: 'paper', paused: false }));
  const reads = [];
  function bind(sql, ...args) {
    const q = conn.prepare(sql);
    return { bind: (...v) => bind(sql, ...v), first: async () => q.get(...args), all: async () => { reads.push(sql); return { results: q.all(...args) }; }, run: async () => ({ meta: q.run(...args) }),
      _now: () => (/^\s*select/i.test(sql) ? { results: q.all(...args) } : { meta: q.run(...args) }) };
  }
  return { conn, reads, DB: { prepare: bind, batch: async (list) => list.map((s) => s._now()) }, row: (id) => conn.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').get(id),
    events: (like) => conn.prepare('SELECT * FROM bot_events WHERE event_key LIKE ? ORDER BY id').all(like) };
}
function intent(b, id, strategy, symbol, side, stop, { status = 'held', qty = 10, body = null } = {}) {
  b.conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,opened,status,why,spec,broker_id,order_body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, symbol, strategy, 1, side, 'swing', qty, 100, stop, 130, 1, DAY, DAY, status, 'fixture', '{}', 'entry-' + symbol, body && JSON.stringify(body));
}
const approve = (b, id, sessions) => b.conn.prepare('INSERT INTO strategy_approvals (id, sessions, author, at) VALUES (?,?,?,?)').run(id, JSON.stringify(sessions), 'tony', 1);

/** A played Alpaca account: positions, resting orders that hold their shares, cancels, limit and market exits. */
function alpaca(prices, positions) {
  const a = { prices, orders: new Map(), submitted: [], canceled: [], calls: [], fillsList: [], fillNight: 0, reject: null, n: 0 };
  a.pos = new Map(Object.entries(positions).map(([s, q]) => [s, q]));
  const LIVE = ['new', 'accepted', 'held', 'partially_filled'];
  const open = () => [...a.orders.values()].filter((o) => LIVE.includes(o.status));
  const heldFor = (s) => open().filter((o) => o.symbol === s && (a.pos.get(s) > 0 ? o.side === 'sell' : o.side === 'buy')).reduce((m, o) => Math.max(m, o.qty - o.filled_qty), 0);
  const view = (s) => { const q = a.pos.get(s); return q ? { symbol: s, qty: String(q), side: q > 0 ? 'long' : 'short', current_price: String(prices[s] || 100), avg_entry_price: '100', unrealized_pl: '0', qty_available: String(Math.abs(q) - heldFor(s)) } : null; };
  const fill = (o, qty) => { o.filled_qty += qty; o.status = o.filled_qty >= o.qty ? 'filled' : 'partially_filled';
    const left = a.pos.get(o.symbol) + (o.side === 'sell' ? -qty : qty); if (left) a.pos.set(o.symbol, left); else a.pos.delete(o.symbol);
    a.fillsList.push({ id: 'f' + a.fillsList.length, order_id: o.id, symbol: o.symbol, side: o.side, qty: String(qty), price: String(o.limit_price || prices[o.symbol]), transaction_time: new Date(a.now).toISOString() }); };
  a.add = (o) => { const x = { id: 'o' + (++a.n), status: 'new', filled_qty: 0, legs: [], ...o, qty: Number(o.qty) }; a.orders.set(x.id, x); return x; };
  a.fill = fill;
  a.broker = {
    account: async () => ({ equity: '100000', last_equity: '100000', buying_power: '200000' }),
    positions: async () => { a.calls.push('positions'); return [...a.pos.keys()].map(view); },
    position: async (s) => view(s),
    orders: async () => { a.calls.push('orders'); return open().map((o) => ({ ...o })); },
    orderWithLegs: async (id) => (a.orders.has(id) ? { ...a.orders.get(id) } : null),
    orderByClient: async (id) => [...a.orders.values()].find((o) => o.client_order_id === id) || null,
    bars: async (symbols, tf, start, end, feed) => { a.calls.push('bars'); a.barsEnd = end; a.feed = feed; return Object.fromEntries(symbols.map((s) => [s, prices[s] == null ? [] : [[end - 60_000, 1, 1, 1, prices[s], 100]]])); },
    cancel: async (id) => { const o = a.orders.get(id); a.canceled.push(id); if (!a.stuck) o.status = 'canceled'; return []; },
    submit: async (body) => {
      if (a.reject) { const e = new Error(a.reject); e.status = 422; throw e; }
      const free = Math.abs(a.pos.get(body.symbol) || 0) - heldFor(body.symbol);
      if (Number(body.qty) > free) { const e = new Error('insufficient qty available for order'); e.status = 403; throw e; }
      a.submitted.push(body); const o = a.add(body);
      if (a.fillNight) fill(o, Math.min(a.fillNight, o.qty));
      if (a.lose) { a.lose = false; throw new Error('The operation timed out'); }
      return { ...o };
    },
    close: async (s) => { if (heldFor(s)) { const e = new Error('insufficient qty available for order'); e.status = 403; throw e; }
      a.closed = (a.closed || []).concat(s); return { ...a.add({ symbol: s, side: a.pos.get(s) > 0 ? 'sell' : 'buy', type: 'market', qty: Math.abs(a.pos.get(s)), filled_qty: 0 }) }; },
    fills: async () => a.fillsList,
  };
  return a;
}
const stopOn = (a, symbol, qty, stop, side = 'sell') => a.add({ symbol, side, type: 'stop', stop_price: String(stop), qty, client_order_id: 'stop-' + symbol });
const never = () => assert.fail('Alpaca must not be used');

test('only the overnight session and approved strategies; a breach takes the stop off, sends a limit exit, says why', async (t) => {
  const { nightGuard } = await guard, b = book(t), env = { DB: b.DB };
  intent(b, 'c-amd', 'owl', 'AMD', 'long', 95); intent(b, 'c-nvda', 'owl', 'NVDA', 'short', 180); intent(b, 'c-intc', 'day-only', 'INTC', 'long', 50);
  approve(b, 'owl', ['pre', 'overnight']); approve(b, 'day-only', ['pre']);
  const a = alpaca({ AMD: 94.2, NVDA: 175, INTC: 40 }, { AMD: 10, NVDA: -10, INTC: 10 }), stop = stopOn(a, 'AMD', 10, 95), other = stopOn(a, 'INTC', 10, 50);
  assert.equal(await nightGuard(env, DAY, never), null, 'regular hours: nothing');
  assert.deepEqual(await nightGuard(env, NIGHT, () => a.broker), { approved: 1, acted: 1, checked: 2 });
  assert.equal(a.feed, 'sip'); assert.ok(a.barsEnd <= NIGHT - 16 * 60_000, 'free SIP: ends 16 minutes back');
  assert.deepEqual(a.canceled, [stop.id]); assert.equal(other.status, 'new');
  assert.deepEqual(a.submitted, [{ symbol: 'AMD', qty: '10', side: 'sell', type: 'limit', time_in_force: 'day', extended_hours: true, limit_price: '93.73', client_order_id: 'c-amd-night-' + NIGHT / 60_000 }]);
  assert.equal(b.row('c-amd').status, 'closing'); assert.equal(b.row('c-nvda').status, 'held', 'a short under its stop stays');
  const [ev] = b.events('night-stop-%');
  assert.equal(ev.kind, 'exit'); assert.equal(ev.qty, null, 'the fill row carries the shares, so they are not told twice');
  assert.match(ev.why, /the last price \$94\.20 .*16 minutes late.* through the stop \$95\.00.*limit exit for 10 shares went in at \$93\.73/);
  assert.deepEqual(await nightGuard(env, NIGHT + RUN, () => a.broker), { approved: 1, acted: 0, checked: 2 }, 'its resting exit is left alone');
  assert.equal(a.submitted.length, 1);
});

test('nothing approved: one read, no Alpaca; no position, mode off or a kill under way: no order', async (t) => {
  const { nightGuard, breached } = await guard, b = book(t), env = { DB: b.DB };
  intent(b, 'c-amd', 'owl', 'AMD', 'long', 95);
  assert.deepEqual(await nightGuard(env, NIGHT, never), { approved: 0, acted: 0, checked: 0 }); assert.equal(b.reads.length, 1);
  approve(b, 'owl', ['overnight']);
  b.conn.exec('UPDATE bot_state SET kill_pending = 1');
  assert.equal((await nightGuard(env, NIGHT, never)).acted, 0);
  b.conn.exec("UPDATE bot_state SET kill_pending = 0; UPDATE bot_settings SET body = '{\"mode\":\"off\"}'");
  assert.equal((await nightGuard(env, NIGHT, never)).error, undefined);
  assert.equal(breached({ side: 'short', stop: 180 }, 181), true); assert.equal(breached({ side: 'short', stop: 180 }, 179), false);
  assert.equal(breached({ side: 'long', stop: 95 }, NaN), false, 'no price: no action');
});

test('an unfilled entry is never sold; a partly filled one sells only what is held and takes the rest of the entry off', async (t) => {
  const { nightGuard } = await guard, b = book(t), env = { DB: b.DB };
  approve(b, 'owl', ['overnight']);
  intent(b, 'c-amd', 'owl', 'AMD', 'long', 95, { status: 'working' }); intent(b, 'c-mu', 'owl', 'MU', 'long', 95, { status: 'working' });
  const a = alpaca({ AMD: 90, MU: 90 }, { MU: 3 });
  const entryA = a.add({ symbol: 'AMD', side: 'buy', type: 'limit', limit_price: '100', qty: 10, client_order_id: 'c-amd' });
  const entryM = a.add({ symbol: 'MU', side: 'buy', type: 'limit', limit_price: '100', qty: 10, filled_qty: 3, status: 'partially_filled', client_order_id: 'c-mu' });
  assert.deepEqual(await nightGuard(env, NIGHT, () => a.broker), { approved: 1, acted: 1, checked: 1 });
  assert.equal(entryA.status, 'new'); assert.equal(entryM.status, 'canceled');
  assert.deepEqual(a.submitted.map((o) => [o.symbol, o.qty]), [['MU', '3']]);
});

test('the price runs past the exit: it is priced again; a lost answer is found, not sent twice', async (t) => {
  const { nightGuard } = await guard, b = book(t), env = { DB: b.DB };
  approve(b, 'owl', ['overnight']); intent(b, 'c-amd', 'owl', 'AMD', 'long', 95);
  const a = alpaca({ AMD: 94 }, { AMD: 10 }); a.lose = true;
  assert.equal((await nightGuard(env, NIGHT, () => a.broker)).acted, 1);
  assert.equal(b.row('c-amd').close_id, 'o1');
  a.prices.AMD = 90;
  assert.equal((await nightGuard(env, NIGHT + RUN, () => a.broker)).acted, 1);
  assert.deepEqual(a.submitted.map((o) => o.limit_price), ['93.53', '89.55']); assert.equal(a.orders.get('o1').status, 'canceled');
  assert.equal(b.row('c-amd').close_id, 'o2'); assert.equal(b.events('night-stop-%').length, 2);
});

test('one position\'s failure is told and does not stop the others; the next run tries it again', async (t) => {
  const { nightGuard } = await guard, b = book(t), env = { DB: b.DB };
  approve(b, 'owl', ['overnight']); intent(b, 'c-amd', 'owl', 'AMD', 'long', 95); intent(b, 'c-mu', 'owl', 'MU', 'long', 95);
  const a = alpaca({ AMD: 94, MU: 94 }, { AMD: 10, MU: 5 }), submit = a.broker.submit;
  a.broker.submit = async (o) => { if (o.symbol === 'AMD') throw Object.assign(new Error('asset is halted overnight'), { status: 422 }); return submit(o); };
  const r = await nightGuard(env, NIGHT, () => a.broker);
  assert.equal(r.acted, 1); assert.match(r.error, /AMD: asset is halted/);
  assert.equal(b.events('night-error-c-amd-%').length, 1); assert.equal(b.row('c-amd').status, 'held'); assert.equal(b.row('c-mu').status, 'closing');
  a.broker.submit = submit; a.prices.AMD = 96;   // it bounced, but its stop was hit and is off: it still goes
  assert.equal((await nightGuard(env, NIGHT + RUN, () => a.broker)).acted, 1);
  assert.equal(b.row('c-amd').status, 'closing'); assert.match(b.events('night-stop-%').at(-1).why, /back from the stop \$95\.00 it went through earlier tonight/);
});

test('Live (mock): approvals from the main book, its own rows, its own account; off when paper is off', async (t) => {
  const { nightGuard } = await guard, { liveEnv } = await import('../workers3/quant-bot/lib/live.js');
  const main = book(t), side = book(t), env = liveEnv({ DB: main.DB, LIVE_DB: side.DB });
  approve(main, 'owl', ['overnight']);
  intent(main, 'c-amd', 'owl', 'AMD', 'long', 95, { qty: 40 }); intent(side, 'c-amd', 'owl', 'AMD', 'long', 95, { qty: 4 });
  const a = alpaca({ AMD: 94 }, { AMD: 4 }); let settings = null;
  assert.deepEqual(await nightGuard(env, NIGHT, (s) => { settings = s; return a.broker; }), { approved: 1, acted: 1, checked: 1 });
  assert.equal(settings.limits.book, 5000, 'the live book\'s settings pick its account');
  assert.equal(a.submitted[0].qty, '4'); assert.equal(side.row('c-amd').status, 'closing');
  assert.equal(main.row('c-amd').status, 'held', 'paper\'s row is untouched'); assert.equal(main.events('night-%').length, 0); assert.equal(side.events('night-stop-%').length, 1);
  main.conn.exec("UPDATE bot_settings SET body = '{\"mode\":\"off\"}'"); side.conn.exec("UPDATE bot_order_intents SET status = 'held', order_body = NULL");
  assert.equal((await nightGuard(env, NIGHT + RUN, never)).acted, 0);
});

for (const [name, filled] of [['did not fill', 0], ['filled in part', 4]]) test(`the open: a night exit that ${name} is closed at market, the fills keep their reason`, async (t) => {
  const { nightGuard } = await guard, { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const b = book(t), env = { DB: b.DB };
  approve(b, 'owl', ['overnight']); intent(b, 'c-amd', 'owl', 'AMD', 'long', 95);
  const a = alpaca({ AMD: 94 }, { AMD: 10 }); stopOn(a, 'AMD', 10, 95); a.now = NIGHT; a.fillNight = filled;
  await nightGuard(env, NIGHT, () => a.broker);
  const open = Date.parse('2026-12-09T09:31:00-05:00'), tick = (at) => { a.now = at; return paperCycle(env, { now: at, session: { date: '2026-12-09', minutes: 571 + (at - open) / 60_000, openMin: 570, open: true, half: false, closeMin: 960 }, rows: [], outcomes: [], exits: [], dataError: null }, a.broker, () => at); };
  assert.deepEqual(await tick(open), { checked: true });
  assert.deepEqual(a.closed, ['AMD']); const mkt = [...a.orders.values()].find((o) => o.type === 'market');
  assert.equal(mkt.qty, 10 - filled); assert.equal(b.row('c-amd').close_id, mkt.id);
  await tick(open + 60_000);
  assert.deepEqual(a.closed, ['AMD'], 'once: the market close is under way');
  a.fill(mkt, mkt.qty); mkt.status = 'filled';
  await tick(open + 120_000); await tick(open + 180_000);
  assert.equal(b.row('c-amd').status, 'closed');
  const exits = b.events('fill-%').filter((e) => e.kind === 'exit');
  assert.equal(exits.reduce((n, e) => n + e.qty, 0), 10, 'every share sold is in the journal once');
  if (filled) assert.match(exits[0].why, /^SL hit overnight at \$93\.53 \(stop \$95\.00/);
  assert.match(exits.at(-1).why, /The stop was hit overnight and the overnight exit did not fill in full; closing the rest at the open/);
});

test('a night exit that filled whole: the open only closes the row', async (t) => {
  const { nightGuard } = await guard, { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const b = book(t); approve(b, 'owl', ['overnight']); intent(b, 'c-amd', 'owl', 'AMD', 'long', 95);
  const a = alpaca({ AMD: 94 }, { AMD: 10 }); a.now = NIGHT; a.fillNight = 10;
  await nightGuard({ DB: b.DB }, NIGHT, () => a.broker);
  const at = Date.parse('2026-12-09T09:31:00-05:00');
  await paperCycle({ DB: b.DB }, { now: at, session: { date: '2026-12-09', minutes: 571, openMin: 570, open: true, half: false, closeMin: 960 }, rows: [], outcomes: [], exits: [], dataError: null }, a.broker, () => at);
  assert.equal(b.row('c-amd').status, 'closed'); assert.equal(a.closed, undefined); assert.match(b.events('fill-%')[0].why, /^SL hit overnight/);
});

test('the cron itself: paper, then Live (mock), each on its own account; Live (mock) goes on when paper\'s account fails', async (t) => {
  // service.js is Cloudflare's entrypoint: its one platform import is played.
  const stub = 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.env = env; } } export class WorkerEntrypoint {}');
  require('node:module').register('data:text/javascript,' + encodeURIComponent(`export const resolve = (s, c, next) => (s === 'cloudflare:workers' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(s, c));`));
  const { default: service, CortexExecution } = await import('../workers3/quant-bot/service.js');
  const main = book(t), side = book(t), real = globalThis.fetch, seen = [];
  t.after(() => { globalThis.fetch = real; });
  let paperDown = false;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url), key = init.headers?.['APCA-API-KEY-ID'], send = (x, status = 200) => new Response(JSON.stringify(x), { status });
    seen.push([key, init.method, u.pathname]);
    if (paperDown && key === 'paper-k') return send({ message: 'down' }, 500);
    if (u.pathname === '/v2/positions') return send([{ symbol: 'AMD', qty: key === 'live-k' ? '4' : '40', side: 'long' }]);
    if (u.pathname === '/v2/positions/AMD') return send({ symbol: 'AMD', qty: key === 'live-k' ? '4' : '40', side: 'long' });
    if (u.pathname === '/v2/stocks/bars') return send({ bars: { AMD: [{ t: new Date(NIGHT - 20 * 60_000).toISOString(), o: 94, h: 94, l: 94, c: 94, v: 1 }] } });
    if (init.method === 'POST') return send({ id: key + '-order', ...JSON.parse(init.body), status: 'accepted', filled_qty: '0' });
    return send([]);
  };
  const env = { DB: main.DB, LIVE_DB: side.DB, BOT_ALPACA_KEY: 'paper-k', BOT_ALPACA_SECRET: 's', LIVE_ALPACA_KEY: 'live-k', LIVE_ALPACA_SECRET: 's' };
  const books = { account: new CortexExecution({}, env), live: new CortexExecution({}, env) };   // each book's own queue
  env.EXECUTION = { getByName: (name) => books[name] };
  const run = (at) => service.scheduled({ scheduledTime: at }, env, {});
  await run(NIGHT);
  assert.equal(seen.length, 0, 'nothing approved: no request at all'); assert.equal(side.reads.length, 0, 'and Live (mock) is not read');
  approve(main, 'owl', ['overnight']);
  intent(main, 'c-amd', 'owl', 'AMD', 'long', 95, { qty: 40 }); intent(side, 'c-amd', 'owl', 'AMD', 'long', 95, { qty: 4 });
  paperDown = true;
  await run(NIGHT + RUN);
  assert.equal(main.row('c-amd').status, 'held'); assert.equal(side.row('c-amd').close_id, 'live-k-order');
  assert.equal(JSON.parse(side.row('c-amd').order_body).legs[0].qty, '4');
  assert.deepEqual(main.conn.prepare('SELECT k FROM issues WHERE resolved IS NULL').all().map((r) => r.k), ['night-guard'], 'paper\'s failure is an issue, Live (mock) has none');
  paperDown = false;
  await run(NIGHT + 2 * RUN);
  assert.equal(main.row('c-amd').close_id, 'paper-k-order'); assert.equal(main.conn.prepare('SELECT COUNT(*) n FROM issues WHERE resolved IS NULL').get().n, 0, 'and it clears itself');
});

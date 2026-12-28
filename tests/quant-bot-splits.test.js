// A stock split on a position Helios holds (workers3/quant-bot lib/splits.js, 2026-12-28), on a played Alpaca
// (quant-bot-world.js) that does what its documents say: a forward split moves the resting stop and leaves the take profit, a
// reverse one cancels every order.
'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { world, NOON, EVENING, DAY } = require('./quant-bot-world.js');

const splits = import('../workers3/quant-bot/lib/splits.js');
const MIN = 60_000, OPEN_31 = Date.parse('2026-12-28T09:31:00-05:00'), near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-6, `${m || ''} ${a} is not ${b}`);
const list = (w) => w.conn.prepare('SELECT * FROM bot_fills ORDER BY ts, id').all(), state = (w) => w.conn.prepare('SELECT * FROM bot_state WHERE id = 1').get();
const said = (w) => w.events('split-%').map((e) => e.why).join(' | ');
globalThis.fetch = async () => { throw new Error('no network in tests'); };
beforeEach(async () => (await splits).forgetSplits());

test('an 8-for-1: the trade moves to the new shares, one right stop covers them all and the target is watched', async (t) => {
  const w = world(t, { qty: 1, entry: 800, stop: 720, target: 960, px: 840 });
  w.split(8, 105);
  await w.tick(OPEN_31);
  let r = w.row();
  assert.deepEqual([r.qty, r.entry_price, r.stop, r.stop0, r.target], [8, 100, 90, null, 120]);
  assert.equal(w.exits(), 'stop@90.00'); assert.equal([...w.orders.values()].find((o) => String(o.client_order_id).startsWith('stop-')).qty, '8');
  assert.deepEqual(list(w).map((f) => [f.qty, f.price]), [[8, 100]]);
  assert.match(w.events('split-T1%')[0].why, /^Split 8-for-1: 1 share at \$800\.00 became 8 shares at \$100\.00\. Stop \$90\.00, was \$720\.00; target \$120\.00, was \$960\.00\./);
  assert.equal(w.events('split-%').length, 1, said(w));
  // Again and again: nothing more happens.
  const calls = w.calls.filter((c) => c !== 'orders').length;
  for (let i = 1; i < 4; i++) await w.tick(OPEN_31 + i * MIN);
  assert.equal(w.calls.filter((c) => c !== 'orders').length, calls); assert.equal(w.row().entry_price, 100); assert.equal(list(w)[0].qty, 8);
  // The target, on the new shares.
  w.px = 121; await w.tick(OPEN_31 + 5 * MIN); await w.tick(OPEN_31 + 6 * MIN); await w.tick(OPEN_31 + 7 * MIN);
  const [tr] = await w.trades();
  assert.equal(tr.status, 'closed'); near(tr.pnl, 168); near(tr.r, 168 / 80); assert.match(tr.exitWhy, /^TP hit: the target, \$120\.00, was reached/); assert.deepEqual(tr.splits.map((s) => s.ratio), [8]);
});

test('orders Alpaca already moved right are left alone', async (t) => {
  for (const kind of ['bracket', 'oto']) {
    const w = world(t, { qty: 2, entry: 200, stop: 180, target: 240, px: 210, kind });
    w.split(4, 52.5);
    if (kind === 'bracket') Object.assign(w.orders.get('tp'), { limit_price: '60', qty: '8' });
    await w.tick(OPEN_31); await w.tick(OPEN_31 + MIN);
    assert.equal(w.row().stop, 45); assert.equal(w.exits(), kind === 'bracket' ? 'limit@60,stop@45' : 'stop@45');
    assert.ok(!w.calls.some((c) => /cancel|submit|close/.test(c)), w.calls.join());
  }
});

test('a stop Alpaca did not move is replaced, never left above the price', async (t) => {
  const w = world(t, { qty: 2, entry: 200, stop: 180, px: 210, kind: 'oto' });
  w.split(4, 52.5, { stop: false }); w.stuckCancel = true;
  await w.tick(OPEN_31);
  assert.equal(w.row().stop, 45); assert.equal(w.held, 8);
  w.stuckCancel = false;
  await w.tick(OPEN_31 + MIN); await w.tick(OPEN_31 + 2 * MIN);
  assert.equal(w.exits(), 'stop@45.00'); assert.equal(w.held, 8); assert.equal(w.events('fill-%').length, 0);
});

test('a reverse split: every order was canceled, the part of a share left over is paid in cash, the result adds up', async (t) => {
  const w = world(t, { qty: 25, entry: 2, stop: 1.8, target: 3, px: 2.1 });
  w.split(1 / 10, 21, { cancel: true, shares: 2 });
  await w.tick(OPEN_31);
  const r = w.row();
  assert.deepEqual([r.qty, r.entry_price, r.stop, r.target], [2, 20, 18, 30]); assert.equal(w.exits(), 'stop@18.00');
  assert.match(said(w), /^Split 1-for-10/); assert.match(w.events('fill-split-%')[0].why, /paid out 0\.5 shares/);
  await w.tick(OPEN_31 + MIN);
  w.px = 31; await w.tick(OPEN_31 + 2 * MIN); await w.tick(OPEN_31 + 3 * MIN); await w.tick(OPEN_31 + 4 * MIN);
  const [tr] = await w.trades();
  assert.equal(tr.pending, undefined); near(tr.pnl, 2 * 31 + 0.5 * 21 - 50);
});

test('his own stop and target, the part taken at T1, the forecast and the signal price all move with it', async (t) => {
  const w = world(t, { qty: 4, entry: 100, stop: 90, target: 120, kind: 'oto' });
  const h = JSON.parse(w.row().order_body);
  w.conn.prepare('UPDATE bot_order_intents SET stop = 85, stop0 = 90, target = 130, expect = ?, order_body = ?').run(JSON.stringify({ pWin: 0.5, entry: 100, invalid: 90, target: 120 }),
    JSON.stringify({ ...h, hand: { stop: 85, target: 130, watch: true }, bench: { price: 99 }, scaled: { id: 'p', qty: 2, of: 6 } }));
  w.orders.get('sl').stop_price = '85';
  w.split(2, 52);
  await w.tick(OPEN_31);
  const r = w.row(), b = JSON.parse(r.order_body), e = JSON.parse(r.expect);
  assert.deepEqual([r.stop, r.stop0, r.target, b.hand.stop, b.hand.target, b.bench.price, b.scaled.qty, b.scaled.of, e.entry, e.invalid, e.target, e.pWin], [42.5, 45, 65, 42.5, 65, 49.5, 4, 12, 50, 45, 60, 0.5]);
  assert.equal(w.exits(), 'stop@42.5');
  w.px = 65; await w.tick(OPEN_31 + MIN); assert.match(w.row().order_body, /the target Tony set, \$65\.00/);
});

test('what was worked out on the old shares is ignored that day', async (t) => {
  const w = world(t, { qty: 2, entry: 200, stop: 180, px: 210, kind: 'oto' });
  w.split(4, 52.5);
  await w.tick(OPEN_31, { exits: [{ id: 'T1', why: 'Signal exit at $52.50' }] });
  await w.tick(OPEN_31 + MIN, { exits: [{ id: 'T1', why: 'Signal exit at $52.50' }], trails: [{ id: 'T1', stop: 190, why: 'chandelier' }] });
  assert.equal(w.held, 8); assert.equal(w.row().stop, 45);
  await w.tick(OPEN_31 + DAY, { trails: [{ id: 'T1', stop: 190, why: 'chandelier' }] });
  assert.equal(w.row().stop, 45, 'a trail above the price is from old bars');
  await w.tick(OPEN_31 + DAY + MIN, { exits: [{ id: 'T1', why: 'Maximum hold of 5 bars reached' }] }); assert.equal(w.held, 0);
});

test('Alpaca late with the shares: nothing is sold, halted or opened until it has them', async (t) => {
  const w = world(t, { qty: 10, entry: 800, stop: 720, px: 840, kind: 'oto' });
  w.last = 840; w.px = 105;
  w.broker.account = async () => ({ equity: String(100000 - (w.held === 10 ? 7350 : 0)), last_equity: '100000', buying_power: '200000' });
  w.broker.corporateActions = async () => [{ ex: '2026-12-28', ratio: 8 }];
  for (let i = 0; i < 3; i++) await w.tick(OPEN_31 + i * MIN);
  assert.equal(w.held, 10); assert.equal(w.row().entry_price, 800); assert.equal(state(w).halted, null);
  assert.equal(w.events('split-wait%').length, 1); assert.equal(w.events('risk-guard%').length, 0); assert.equal(state(w).last_check, OPEN_31 + 2 * MIN);
  let r = await w.close({}, OPEN_31 + 2 * MIN); assert.equal(r.status, 409); assert.equal(w.exits(), '', 'a stop above the new price is off'); assert.match(r.error, /just split/);
  w.split(8, 105); w.last = 840;
  await w.tick(OPEN_31 + 3 * MIN);
  assert.deepEqual([w.row().qty, w.row().stop], [80, 90]); assert.equal(w.exits(), 'stop@90.00'); assert.equal(state(w).halted, null);
});

test('a crash, a spin-off, a fill not recorded yet and a split before the buy are not splits', async (t) => {
  const crash = world(t, { kind: 'oto', px: 50 }); crash.last = 100; await crash.tick(OPEN_31);
  assert.equal(crash.row().entry_price, 100); assert.equal(crash.held, 4);
  const spin = world(t, { kind: 'oto', px: 95 }); spin.avg = 50; await spin.tick(OPEN_31); assert.equal(spin.row().stop, 90);
  const late = world(t, { kind: 'oto', px: 105 }); late.held = 8; await late.tick(OPEN_31); assert.equal(late.row().qty, 4);
  (await splits).forgetSplits();
  const old = world(t, { kind: 'oto', px: 50 }); old.last = 100; old.broker.corporateActions = async () => [{ ex: '2026-12-22', ratio: 2 }, { ex: '2026-12-30', ratio: 2 }];
  await old.tick(OPEN_31); assert.equal(old.row().entry_price, 100); assert.equal(old.events('split-%').length, 0);
});

test('stopped out at the open before Helios saw the split: the trade still balances', async (t) => {
  const w = world(t, { qty: 1, entry: 800, stop: 720, px: 840, kind: 'oto' });
  w.broker.corporateActions = async () => [{ ex: '2026-12-28', ratio: 8 }];
  w.split(8, 89); w.now = OPEN_31 - 30_000;
  const sl = w.orders.get('sl'); w.fill(sl, 89.5);
  w.broker.orderWithLegs = ((f) => async (id) => { const o = await f(id); return o && { ...o, filled_at: new Date(id === 'entry' ? NOON - 3 * DAY : OPEN_31 - 30_000).toISOString(), filled_avg_price: id === 'entry' ? '800' : '89.5' }; })(w.broker.orderWithLegs);
  await w.tick(OPEN_31); await w.tick(OPEN_31 + 16 * MIN); await w.tick(OPEN_31 + 48 * MIN);
  const [tr] = await w.trades();
  assert.equal(tr.status, 'closed'); assert.equal(tr.pending, undefined, tr.pendingWhy); near(tr.pnl, -84); near(tr.r, -84 / 80); assert.equal(list(w).length, 2);
});

test('before the open: the right stop is in place, and his typed levels are read on the new shares', async (t) => {
  const w = world(t, { qty: 25, entry: 2, stop: 1.8, target: 3, px: 2.1 }), at = Date.parse('2026-12-28T09:22:00-05:00');
  w.split(1 / 5, 10.5, { cancel: true });
  await w.tick(at, { preopen: true, session: { date: '2026-12-28', open: false } });
  assert.equal(w.row().stop, 9); assert.equal(w.exits(), 'stop@9.00');
  const x = world(t, { qty: 1, entry: 800, stop: 720, target: 960, px: 840 });
  x.split(8, 105);
  const r = await x.levels({ stop: 95 }, at);
  assert.equal(r.ok, true, r.error); assert.equal(x.row().stop, 95); assert.equal(x.row().entry_price, 100); assert.equal(x.exits(), 'stop@95.00');
});

test('overnight, the stop is read on the same shares as the price', async (t) => {
  const { settleSplits } = await splits, at = Date.parse('2026-12-27T22:00:00-05:00');
  const w = world(t, { qty: 1, entry: 800, stop: 720, px: 840, kind: 'oto' }), DB = { prepare: (sql) => { const q = w.conn.prepare(sql), b = (...a) => ({ bind: b, all: async () => ({ results: q.all(...a) }), first: async () => q.get(...a) ?? null, run: async () => ({ meta: q.run(...a) }), go: () => (/^\s*select/i.test(sql) ? q.all(...a) : q.run(...a)) }); return b(); }, batch: async (l) => l.map((s) => s.go()) };
  w.last = 840; w.px = 105; w.broker.corporateActions = async () => [{ ex: '2026-12-28', ratio: 8 }];
  assert.deepEqual([...(await settleSplits(DB, w.broker, [w.row()], await w.broker.positions(), at, { refit: false })).waiting], ['T1']);
  w.split(8, 105);
  const row = w.row(); assert.equal((await settleSplits(DB, w.broker, [row], await w.broker.positions(), at, { refit: false })).applied.size, 1);
  assert.equal(row.stop, 90); assert.ok(!w.calls.some((c) => /cancel|submit/.test(c)));
});

test('the calendar: Yahoo and Alpaca are one list, and one of them is enough', async () => {
  const { alpacaBroker } = await import('../workers3/quant-bot/lib/alpaca.js'), { listSplits } = await splits, down = globalThis.fetch;
  const ask = (yahoo, alpaca) => { const say = (b) => async () => { if (!b) throw new Error('down'); return new Response(JSON.stringify(b)); }; globalThis.fetch = say(yahoo); return listSplits(alpacaBroker({ key: 'k', secret: 's', trade: 'https://t' }, say(alpaca)), 'AAA', NOON).finally(() => { globalThis.fetch = down; }); };
  const y = { chart: { result: [{ events: { splits: { 1: { date: Date.parse('2026-12-28T09:30:00-05:00') / 1000, numerator: 8, denominator: 1 } } } }] } }, a = { corporate_actions: { reverse_splits: [{ symbol: 'AAA', ex_date: '2026-12-10', new_rate: 1, old_rate: 10 }] } };
  assert.deepEqual((await ask(y, a)).map((s) => [s.ex, s.ratio]).sort(), [['2026-12-10', 0.1], ['2026-12-28', 8]]);
  assert.equal((await ask(y, null)).length, 1); assert.equal((await ask(null, a)).length, 1); await assert.rejects(ask(null, null));
});

test('a split nobody lists yet is waited for until 10:00, then the drop counts; a failed calendar is asked again at once', async (t) => {
  const big = { qty: 10, entry: 800, stop: 720, px: 840, kind: 'oto' }, acct = (w) => { w.last = 840; w.px = 105; w.broker.account = async () => ({ equity: String(100000 - (w.held === 10 ? 7350 : 0)), last_equity: '100000', buying_power: '200000' }); };
  const w = world(t, big); acct(w); w.broker.corporateActions = async () => [];
  await w.tick(OPEN_31); assert.equal(w.events('risk-guard%').length, 0); assert.equal(w.held, 10);
  w.split(8, 105); w.last = 840; await w.tick(OPEN_31 + 4 * MIN); assert.equal(w.row().stop, 90); assert.equal(w.events('risk-guard%').length, 0);
  (await splits).forgetSplits();
  const x = world(t, big); acct(x); let n = 0; x.broker.corporateActions = async () => { if (!n++) throw new Error('down'); return [{ ex: '2026-12-28', ratio: 8 }]; };
  await x.tick(OPEN_31 - 9 * MIN, { preopen: true }); await x.tick(OPEN_31); assert.equal(n, 2); assert.equal(x.events('risk-guard%').length, 0); assert.equal(x.events('split-wait%').length, 1);
  (await splits).forgetSplits();
  const y = world(t, big); acct(y); await y.tick(OPEN_31 + 40 * MIN); assert.equal(y.events('risk-guard%').length, 1, 'after 10:00 it is a loss');
});

test('new shares with yesterday\'s price: no target, no sale; a spin-off listed as an odd split holds nothing up', async (t) => {
  const w = world(t, { qty: 1, entry: 800, stop: 720, target: 960, px: 840 });
  w.split(8, 840); w.last = 840; await w.tick(OPEN_31); await w.tick(OPEN_31 + MIN);
  assert.equal(w.held, 8); assert.equal(w.row().target, 120); w.px = 105; await w.tick(OPEN_31 + 2 * MIN); assert.equal(w.exits(), 'stop@90.00'); assert.equal(w.held, 8);
  const s = world(t, { kind: 'oto', px: 82, stop: 75 }); s.last = 100; s.broker.corporateActions = async () => [{ ex: '2026-12-28', ratio: 1.323 }];
  await s.tick(OPEN_31); assert.equal(s.events('split-wait%').length, 0); assert.ok(state(s).snapshot); assert.equal(s.exits(), 'stop@75');
});

test('applied the evening before, it is that split and not a second one', async (t) => {
  const w = world(t, { qty: 1, entry: 800, stop: 720, px: 840, kind: 'oto' }), eve = Date.parse('2026-12-28T18:30:00-05:00'), next = OPEN_31 + DAY;
  w.broker.corporateActions = async () => [{ ex: '2026-12-29', ratio: 8 }]; w.split(8, 105); w.last = 105;
  const r = await w.levels({ stop: 95 }, eve); assert.equal(r.ok, true, r.error); assert.equal(w.row().stop, 95);
  const [tr] = await w.trades(); assert.equal(new Date(tr.splits[0].at).toISOString().slice(0, 13) >= '2026-12-29T01', true); assert.equal(JSON.parse(w.row().order_body).splits[0].day, '2026-12-29');
  w.px = 125; await w.tick(next); assert.equal(w.events('split-wait%').length, 0); assert.equal(w.events('split-T1%').length, 1); assert.equal(w.row().entry_price, 100);
  // A holding bought that same day is in the old shares too.
  (await splits).forgetSplits();
  const x = world(t, { qty: 1, entry: 800, stop: 720, px: 840, kind: 'oto' }); x.conn.prepare('UPDATE bot_fills SET ts = ?').run(NOON); x.split(8, 105);
  assert.equal((await x.levels({ stop: 95 }, eve)).ok, true); assert.equal(x.row().stop, 95); assert.equal(x.row().qty, 8);
});

test('a partial\'s target exit read from old bars waits too; a stock dividend gets its stop on every share', async (t) => {
  const w = world(t, { qty: 2, entry: 200, stop: 180, px: 210, kind: 'oto' }); w.split(4, 52.5);
  await w.tick(OPEN_31 - 9 * MIN, { preopen: true });
  for (const d of [0, DAY]) await w.tick(OPEN_31 + d, { exits: [{ id: 'T1', why: 'TP hit on the rest at $60.00' }] });
  assert.equal(w.held, 8); await w.tick(OPEN_31 + 2 * DAY, { exits: [{ id: 'T1', why: 'TP hit on the rest at $60.00' }] }); assert.equal(w.held, 0);
  const d = world(t, { qty: 100, kind: 'oto' }); d.split(1.03, 102, { stop: false, shares: 103 }); await d.tick(OPEN_31); await d.tick(OPEN_31 + MIN);
  assert.equal(d.row().qty, 103); near(list(d)[0].qty * list(d)[0].price, 10000); assert.match(d.exits(), /^stop@87\.38/); assert.equal([...d.orders.values()].at(-1).qty, '103'); assert.match(said(d), /1\.03-for-1/);
});

test('kept bars from before a split are read again, whole', async () => {
  const { loadBars } = await import('../workers3/quant-bot/lib/market.js'), store = new Map(), cache = { match: async (k) => { const v = store.get(k.url || k); return v ? new Response(v) : undefined; }, put: async (k, r) => { store.set(k.url || k, await r.text()); } };
  const D = 86_400_000, day = (n) => Date.parse('2026-12-28T05:00:00Z') + n * D; let f = 1, asked = [];
  const broker = { bars: async (g, tf, a, b) => { asked.push(Math.round((b - a) / D)); return { AAA: Array.from({ length: 60 }, (_, i) => day(i - 55)).filter((x) => x >= a && x < b).map((x) => { const p = (x < day(0) ? 800 : 800 / 8 * (f === 1 ? 8 : 1)) / (x < day(0) ? f : 1); return [x, p, p, p, p, 1]; }) }; } };
  const at = (n) => day(n) + 9.6 * 3_600_000, read = async (n) => (await loadBars(broker, ['AAA'], '1d', at(n), { date: new Date(day(n)).toISOString().slice(0, 10) }, cache)).AAA;
  assert.equal((await read(0)).at(-1)[4], 800); f = 8;
  const bars = await read(1); assert.ok(bars.every((b) => b[4] === 100), JSON.stringify(bars.slice(-3))); assert.equal(asked.length, 3);
  asked = []; await read(1); assert.equal(asked.length, 0); await read(2); assert.equal(asked.length, 1); asked = []; await read(3); assert.equal(asked.length, 1, 'and then as before'); assert.ok(asked[0] < 5);
});

test('before the open, a stop still on the old shares comes off, so it cannot sell at a fraction of their worth', async (t) => {
  const w = world(t, { qty: 10, entry: 800, stop: 720, px: 840, kind: 'oto' });
  w.last = 840; w.px = 105; w.broker.corporateActions = async () => [{ ex: '2026-12-28', ratio: 8 }];
  await w.tick(OPEN_31 - 4 * MIN, { preopen: true, session: { date: '2026-12-28', open: false } });
  assert.deepEqual(w.calls.filter((c) => /^cancel/.test(c)), ['cancel sl']);
  await w.tick(OPEN_31); assert.equal(w.exits(), ''); assert.equal(w.held, 10); assert.ok(!state(w).halted);
  w.split(8, 105); w.last = 840;
  for (let i = 1; i < 4; i++) await w.tick(OPEN_31 + i * MIN);
  assert.equal(w.held, 80); assert.equal(w.row().stop, 90); assert.equal(w.exits(), 'stop@90.00');
});

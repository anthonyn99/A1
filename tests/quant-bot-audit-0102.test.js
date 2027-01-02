// The audit of 2027-01-02 (Anthony: "audit fix anything else with Helios thats wrong"): the order and exit paths when Alpaca
// does not answer, or two things happen in one minute. Each case failed before its fix. Played Alpaca: quant-bot-world.js.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { world, NOON, EVENING } = require('./quant-bot-world.js');
const L = (f) => import('../workers3/quant-bot/' + f);

const M = 60_000, WHY = 'Maximum hold of 15 bars reached', body = (w) => JSON.parse(w.row().order_body);
const fills = (w) => w.conn.prepare('SELECT side, qty FROM bot_fills ORDER BY ts').all().map((x) => x.side + ' ' + x.qty).join();
const ses = (minutes) => ({ session: { date: '2026-12-29', open: true, half: false, minutes, openMin: 570, closeMin: 960 } });
const at = (h, m) => Date.parse(`2026-12-29T${h}:${m}:11-05:00`);
const timeout = () => new Error('The operation was aborted due to timeout');
/** A second position, BBB, beside the world's AAA. */
function second(w) {
  const b = w.broker, p = { symbol: 'BBB', side: 'long', qty: '1', current_price: '52', avg_entry_price: '50', qty_available: '1' }, closed = [];
  w.conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,opened,status,why,spec,broker_id,order_body) VALUES ('T2','BBB','s',1,'long','day',1,50,45,null,1,?,?,'held','x',?,'e2','{}')").run(NOON, NOON, w.row().spec);
  const [all, one, close, legs] = [b.positions, b.position, b.close, b.orderWithLegs];
  b.positions = async () => [...await all(), p]; b.position = async (s) => (s === 'BBB' ? p : one(s));
  b.close = async (s) => { if (s !== 'BBB') return close(s); closed.push(s); return { id: 'c-BBB' }; };
  b.orderWithLegs = async (id) => (id === 'e2' ? null : legs(id));
  return closed;
}

test('a daily exit is looked at for ten minutes, not in one, and only for what is held', async () => {
  const { due, exitDue } = await L('core/live-signal.js'), { entryDue } = await L('lib/shard.js');
  const s = (minutes, date = '2026-12-29') => ({ date, minutes, openMin: 570, closeMin: 960 });
  assert.deepEqual([571, 572, 580, 581].map((m) => [due(s(m), '1d'), exitDue(s(m), '1d')]), [[true, true], [false, true], [false, true], [false, false]]);
  assert.equal(exitDue(s(575), '5m'), due(s(575), '5m'), 'an intraday strategy keeps its own bars');
  assert.equal(exitDue(s(575), '1w'), false, 'a Tuesday is not the week\'s first session'); assert.equal(exitDue(s(575, '2026-12-28'), '1w'), true);
  assert.equal(entryDue(s(575), '1d'), false, 'entries are not looked at twice'); assert.equal(entryDue({ ...s(575), daily: true }, '1d'), true, 'unless the first look failed');
});

test('a daily exit Alpaca failed at 9:31 goes at 9:32', async (t) => {
  const w = world(t), account = w.broker.account;
  w.broker.account = async () => { throw Object.assign(new Error('Alpaca 500: internal server error occurred'), { status: 500 }); };
  assert.equal((await w.tick(at('09', '31'), { ...ses(571), exits: [{ id: 'T1', why: WHY }] })).skipped, 'broker');
  w.broker.account = account;
  await w.tick(at('09', '32'), { ...ses(572), exits: [{ id: 'T1', why: WHY }] });   // the shard still reports it: exitDue
  if (w.held) await w.tick(at('09', '33'), ses(573));
  assert.equal(w.held, 0);
});

test('daily entries lost at 9:31 are looked at again until they went through, each at most once', async (t) => {
  const { dailyMissed } = await L('lib/paper-tick.js'), w = world(t, { kind: 'bare' }), DB = { prepare: (sql) => { const q = w.conn.prepare(sql); return { bind: (...a) => ({ first: async () => q.get(...a) ?? null }) }; } };
  const rows = [{ spec: { timeframe: '1d' } }], s = (m) => ses(m).session;
  assert.equal(await dailyMissed(DB, s(571), rows), false, 'the first look itself');
  assert.equal(await dailyMissed(DB, s(573), rows), true); assert.equal(await dailyMissed(DB, s(581), rows), false);
  assert.equal(await dailyMissed(DB, s(573), [{ spec: { timeframe: '5m' } }]), false);
  const spec = { timeframe: '1d', horizon: 'swing', universe: { symbols: ['CCC'] } }, sent = [];
  const p = { symbol: 'CCC', strategy: 'z', version: 1, side: 'long', style: 'swing', price: 10, stop: 9, target: 13, barTime: 7, why: 'x', maxPositions: 3 };
  w.broker.submit = async (o) => { sent.push(o); return { id: 'n' + sent.length, status: 'new', symbol: o.symbol, side: o.side, type: 'limit', qty: o.qty, client_order_id: o.client_order_id }; };
  w.conn.prepare("INSERT INTO bot_events (event_key,ts,day,kind,why) VALUES ('skip-nc-z-1-DDD-7',1,'2026-12-29','skip','said at 9:31')").run();
  w.conn.prepare("INSERT INTO bot_market_context (id, at, body) VALUES (1, ?, ?)").run(at('09', '00'), JSON.stringify({ earnings: [], through: '2027-02-01' }));
  const go = (m, more = {}) => w.tick(at('09', String(m - 540)), { session: { ...ses(m).session, daily: true, ...more }, rows: [{ id: 'z', version: 1, stage: 'paper', spec }], outcomes: [p, { ...p, symbol: 'DDD' }] });
  await go(573);
  assert.equal(w.conn.prepare('SELECT COUNT(*) AS n FROM bot_session_slots WHERE slot = 0').get().n, 1, 'noted once it went through: ' + JSON.stringify(w.events().map((e) => e.why)));
  assert.ok(!w.events().some((e) => e.symbol === 'DDD'), 'what was skipped at 9:31 is not taken up again');
  assert.equal(await dailyMissed(DB, s(574), rows), false);
});

test('one position Alpaca refuses an order on does not stop the others\' exits, and it is an issue', async (t) => {
  const w = world(t, { kind: 'bare', px: 89 }), closed = second(w);
  w.broker.submit = async () => { throw Object.assign(new Error('Alpaca 422: stop price must be less than current price'), { status: 422 }); };
  const out = await w.tick(NOON + M, { exits: [{ id: 'T2', why: 'End of day' }] });
  assert.deepEqual(closed, ['BBB']);
  assert.match(out.problem, /^AAA: Alpaca 422/); assert.equal(out.checked, true);
  const { jobOf } = await L('lib/issues.js');
  assert.ok(jobOf('positions') && jobOf('lanes'), 'both are jobs the issues history knows');
});

test('a close whose answer was lost is taken on, filled at once or a minute later, and the trade balances', async (t) => {
  for (const later of [false, true]) {
    const w = world(t, { kind: 'bare' }), close = w.broker.close;
    w.noFill = later;
    w.broker.close = async (s) => { await close(s); throw timeout(); };
    await w.tick(NOON, { exits: [{ id: 'T1', why: WHY }] });
    await w.tick(NOON + M);
    if (later) {
      assert.ok(w.row().close_id, 'the working order is this trade\'s now');
      w.now = NOON + M + 20_000; w.fill([...w.orders.values()].find((o) => o.type === 'market'), 105);
    }
    for (let i = 2; i < 40; i++) await w.tick(NOON + i * 15 * M);
    assert.equal(w.row().status, 'closed'); assert.equal(fills(w), 'buy 4,sell 4', later ? 'later' : 'at once');
  }
});

test('a stop whose answer was lost is kept, and its fill is recorded', async (t) => {
  const w = world(t, { kind: 'bare' }), submit = w.broker.submit;
  let lost = true;
  w.broker.submit = async (x) => { const o = await submit(x); if (lost) { lost = false; throw timeout(); } return o; };
  await w.tick(NOON); await w.tick(NOON + M);
  assert.equal(w.exits(), 'stop@90.00', 'one stop, not two');
  w.now = NOON + 2 * M; w.fill([...w.orders.values()].find((o) => String(o.client_order_id).startsWith('stop-')), 90);
  await w.tick(NOON + 3 * M);
  assert.equal(fills(w), 'buy 4,sell 4'); assert.match(w.events('fill-%').at(-1).why, /^SL hit/);
});

test('an exit due while a profit is being locked in wins: the shares are not bought back', async (t) => {
  const w = world(t); await w.lock({}, EVENING); w.sell = 'stuck';
  await w.tick(at('09', '30'), ses(570));
  await w.tick(at('09', '31'), { ...ses(571), exits: [{ id: 'T1', why: WHY }] });
  w.exec([...w.orders.values()].find((x) => String(x.client_order_id).startsWith('lockout')), 4, 105); w.sell = undefined;
  await w.tick(at('09', '32'), ses(572));
  assert.equal(w.held, 0); assert.equal(body(w).locks.at(-1).result, 'sold');
});
test('an exit that ends a lock before anything was sold is sent the next minute', async (t) => {
  const w = world(t); await w.lock({}, EVENING); w.stuckCancel = true;
  await w.tick(at('09', '30'), ses(570)); w.stuckCancel = false;
  await w.tick(at('09', '31'), { ...ses(571), exits: [{ id: 'T1', why: WHY }] });
  await w.tick(at('09', '32'), ses(572)); await w.tick(at('09', '33'), ses(573));
  assert.equal(w.held, 0); assert.equal(w.row().status, 'closed');
});

test('a partial exit that sold slowly still moves the rest to breakeven', async (t) => {
  const w = world(t, { px: 111 }); w.sell = 'stuck';
  await w.tick(NOON, { scales: [{ id: 'T1', atR: 1, part: 0.5, then: 'breakeven', level: 110 }] });
  assert.equal(body(w).scaled.pending, true);
  w.exec([...w.orders.values()].find((x) => String(x.client_order_id).startsWith('part-')), 2, 111);
  for (let i = 1; i < 5; i++) await w.tick(NOON + i * M);
  assert.equal(w.row().stop, 100); assert.equal(body(w).scaled.pending, undefined); assert.equal(w.exits(), 'stop@100.00');
});

test('a dip through a new stop before it was in place does not end the trail', async () => {
  const { trailFor } = await L('core/live-signal.js'), M5 = 5 * M, t0 = Date.parse('2026-12-08T14:30:00Z');
  const bars = Array.from({ length: 30 }, (_, i) => ({ t: t0 + i * M5, o: 100, h: 100.3, l: 99.7, c: 100, v: 1e5 }));
  const add = (o, h, l, c) => bars.push({ t: t0 + bars.length * M5, o, h, l, c, v: 1e5 });
  const opened = bars.at(-1).t + M, spec = { timeframe: '5m', exit: { any: [{ stop: 'atr', value: 1 }], trail: [{ kind: 'breakeven', at: 1 }, { kind: 'lock', at: 1.5, lock: 0.5 }] } };
  const see = (stop) => trailFor({ side: 'long', entry: 100, stop, stop0: 98, opened }, spec, bars, { now: bars.at(-1).t + M5 + 71_000, session: { date: '2026-12-08' } });
  add(100, 102.1, 99.9, 102); assert.equal(see(98).stop, 100);
  add(102, 102.2, 99.95, 101.5);   // through 100 before the move reached Alpaca
  add(101.5, 103.6, 101.4, 103.5);
  assert.deepEqual(see(100), { stop: 101, why: 'lock' }, 'was null for the rest of the trade');
  assert.equal(see(98).stop, 101, 'and a move Alpaca refused is made up for');
});

test('the last price check reads a quote printed seconds into the minute', async (t) => {
  const { paperEntries, checkNote, preOrderCheck } = await L('lib/orders.js');
  const p = { side: 'long', price: 100, stop: 98 }, now = NOON, q = { price: 97.5, at: now + 8000 };
  assert.equal(checkNote(q, now).why, 'future', 'against the cron\'s own minute it read as the future');
  assert.match(preOrderCheck(p, q, now + 8500), /already reached the stop/);
  const src = paperEntries.toString();
  assert.match(src, /quotedAt = Math\.max\(now, clock\(\)\)/); assert.match(src, /preOrderCheck\(p, quotes\[p\.symbol\], quotedAt\)/); assert.match(src, /checkNote\(quotes\[p\.symbol\], quotedAt, readFailed\)/);
});

test('the Scanner\'s feed not answering is said, a quiet minute is not', async () => {
  const { scannerOutcomes } = await L('lib/scanner.js');
  const lanes = [{ id: 'scanner-go-swing', spec: { horizon: 'swing', scanner: { verdicts: ['GO'], horizon: 'swing' } } }], DB = { prepare: () => ({ first: async () => null }) };
  const go = (minutes, r, env = { CORTEX_SECRET: 'x', DB }) => scannerOutcomes(env, lanes, NOON, { open: true, date: '2026-12-28', minutes, openMin: 570 }, { fetchFn: async () => r });
  assert.match((await go(575, Response.json({}, { status: 500 }))).error, /500/);
  assert.equal((await go(575, Response.json({ ok: true, signals: [] }))).read, true);
  assert.deepEqual(await go(576, null), { outcomes: [] }, 'nothing due to read this minute');
  assert.match((await go(575, null, { DB })).error, /CORTEX_SECRET/);
});

test('alerts: a lock that left a position sold is a guard, a guard names its stock, a half day ends at 1 PM', async () => {
  const { eventItem, liveItem, offHours } = await L('lib/outbox.js'), ny = (s) => Date.parse(s + ':00-05:00');
  const lock = eventItem({ id: 1, ts: NOON, kind: 'guard', event_key: 'lock-sold-T1-1', symbol: 'CVX', side: 'long', why: 'x' });
  assert.equal(lock.type, 'guards'); assert.equal(lock.title, 'Helios: CVX sold, not bought back');
  assert.equal(liveItem({ id: 1, ts: NOON, kind: 'guard', event_key: 'lock-sold-T1-1', symbol: 'CVX', side: 'long', why: 'x' }).type, 'guards');
  const g = eventItem({ id: 2, ts: NOON, kind: 'guard', event_key: 'close-error-a-1', symbol: 'NET', why: 'x' });
  assert.equal(g.title, 'Helios: NET guard'); assert.equal(g.symbol, 'NET');
  assert.equal(eventItem({ id: 3, ts: NOON, kind: 'guard', event_key: 'broker-1', why: 'x' }).title, 'Helios: guard');
  assert.equal(offHours(ny('2026-12-24T12:59')), false); assert.equal(offHours(ny('2026-12-24T13:00')), true, 'Christmas Eve closes at 1 PM');
  assert.equal(offHours(ny('2026-12-25T11:00')), true, 'a holiday has no session'); assert.equal(offHours(ny('2026-12-23T15:59')), false);
});

test('an exit Alpaca took is not counted again beside its fill', async (t) => {
  const w = world(t, {}), { getToday } = await L('lib/state.js'), day = new Date(NOON).toISOString().slice(0, 10);
  const add = w.conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, symbol, side, qty, price, why) VALUES (?, ?, ?, 'exit', 'AMD', 'long', 4, ?, 'x')");
  add.run('close-o1', NOON, day, null); add.run('fill-f1', NOON + 1000, day, 101);
  const stmt = (q, a = []) => ({ bind: (...x) => stmt(q, x), first: async () => w.conn.prepare(q).get(...a) ?? null, all: async () => ({ results: w.conn.prepare(q).all(...a) }) }), DB = { prepare: (q) => stmt(q) };
  const j = await (await getToday(new Request('https://x/today'), { DB }, new URL('https://x/today?day=' + day + '&counts=1'), NOON + M)).json();
  assert.equal(j.counts.exit, 1); assert.deepEqual(j.events.filter((e) => e.kind === 'exit').map((e) => e.tag), [null, 'sent']);
});

test('the brief says when it stopped waiting, also on a half day', async () => {
  const { mergeRun } = await L('lib/brief.js');
  assert.match(mergeRun({ day: '2026-12-30', headline: 'h' }, null).commentary, /by 5:15 PM New York time/);
  assert.match(mergeRun({ day: '2026-12-24', headline: 'h' }, null).commentary, /by 2:15 PM New York time/);
});

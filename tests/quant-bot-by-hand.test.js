// Tony's own hand on a Helios position (workers3/quant-bot lib/by-hand.js, 2026-12-28): closing it, and moving its stop and
// target, on a played Alpaca (quant-bot-world.js).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { world, NOON, EVENING, DAY } = require('./quant-bot-world.js');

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

test('his reason goes with the close, survives the fill, can be changed after, and goes when he keeps the trade', async (t) => {
  const w = world(t);
  assert.equal((await w.note({ note: 'x' })).status, 404, 'an untouched trade has no reason');
  assert.equal((await w.note({ note: 'x', by: 'neo' })).status, 400);
  assert.equal((await w.close({ note: '  Earnings tomorrow,\r\n"don\'t" hold it  ' })).state, 'closed');
  let [tr] = await w.trades();
  assert.equal(tr.closeNote, 'Earnings tomorrow,\n"don\'t" hold it'); assert.equal(tr.exitWhy, 'Closed manually by Tony at $105.00.'); assert.ok(tr.hold, 'its time limit goes with it, for the comparison');
  assert.equal((await w.note({ note: 'Too extended' })).note, 'Too extended'); assert.equal((await w.trades())[0].closeNote, 'Too extended');
  assert.equal((await w.note({ note: 'y'.repeat(3000) })).note.length, 1000);
  await w.note({ note: ' ' }); [tr] = await w.trades(); assert.equal(tr.closeNote, undefined); assert.equal(tr.closedBy, 'tony');

  const q = world(t);
  await q.close({ note: 'Trend broke' }, EVENING); [tr] = await q.trades(); assert.equal(tr.closeNote, 'Trend broke'); assert.equal(tr.closeAsked, EVENING);
  await q.close({ undo: true }, EVENING); assert.equal((await q.trades())[0].closeNote, undefined);
  await q.close({ note: 'Trend broke' }, EVENING); await q.tick(); await q.tick(NOON + 120_000);
  assert.equal((await q.trades())[0].closeNote, 'Trend broke', 'kept through the minute checks');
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
  for (const o of [{ side: 'long', px: 105, stop: 95, target: 130, loose: 80 }, { side: 'short', at: { stop: 110, target: 80 }, px: 95, stop: 105, target: 70, loose: 120 }]) {
    const w = world(t, { side: o.side, px: o.px, ...(o.at || {}) });
    let r = await w.levels({ stop: o.stop, target: o.target });
    assert.deepEqual({ ok: r.ok, stop: r.stop, target: r.target, soon: r.soon }, { ok: true, stop: o.stop, target: o.target, soon: undefined });
    assert.equal(w.exits(), [`limit@${o.target}.00`, `stop@${o.stop}.00`].join());
    r = await w.levels({ stop: o.loose }, NOON + 1000);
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
  const w = world(t, { kind: 'oto' }), trail = { trails: [{ id: 'T1', stop: 99, why: 'atr' }] };
  await w.tick(NOON + 60_000, trail);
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

test('Helios trails the stop of a trade that has a target: the held stop is found, moved, and still counted as its protection', async (t) => {
  for (const o of [{ side: 'long', to: [101.234, 103], px: 110, want: [101.23, 103] }, { side: 'short', stop: 110, target: 80, px: 95, to: [99, 97], want: [99, 97] }, { kind: 'oto', px: 110, to: [101, 103], want: [101, 103] }]) {
    const w = world(t, o), trail = (stop) => ({ trails: [{ id: 'T1', stop, why: 'chandelier' }] }), M = 60_000;
    await w.tick(NOON + M, trail(o.to[0]));
    assert.equal(w.row().stop, o.want[0]); assert.match(w.exits(), new RegExp('stop@' + o.want[0]));
    if (w.kind !== 'oto' && o.kind !== 'oto') assert.match(w.exits(), /limit@/, 'the target stays');
    for (let i = 2; i < 5; i++) await w.tick(NOON + i * M);
    await w.tick(NOON + 5 * M, trail(o.to[1])); await w.tick(NOON + 6 * M, trail(o.to[1])); await w.tick(NOON + 7 * M);
    assert.equal(w.row().stop, o.want[1]); assert.equal(w.exits().match(/stop@/g).length, 1, 'one stop, never two');
    assert.equal(w.events().filter((e) => e.kind === 'guard').length, 0, 'never read as unprotected'); assert.equal(w.calls.filter((c) => /^(submit|cancel|close)/.test(c)).length, 0);
    assert.equal(w.events('trail-T1%').length, 2);
    // Tony may still move it, and then it is his.
    const mine = o.side === 'short' ? 96 : 104; assert.equal((await w.levels({ stop: mine }, NOON + 8 * M)).ok, true);
    await w.tick(NOON + 9 * M, trail(o.side === 'short' ? 95.5 : 106)); assert.equal(w.row().stop, mine);
  }
});

test('a trail Alpaca refuses, or answers and loses, leaves the stop where it says it is', async (t) => {
  const no = world(t, { px: 110 }); no.refuse = 'order is not replaceable';
  await no.tick(NOON + 60_000, { trails: [{ id: 'T1', stop: 101, why: 'breakeven' }] });
  assert.equal(no.row().stop, 90); assert.equal(no.exits(), 'limit@120,stop@90'); assert.match(no.events('trail-error%')[0].why, /not replaceable; it stays at \$90\.00/);
  const lost = world(t, { px: 110, kind: 'oto' }); lost.lose = true;
  await lost.tick(NOON + 60_000, { trails: [{ id: 'T1', stop: 101, why: 'breakeven' }] });
  assert.equal(lost.row().stop, 101); await lost.tick(NOON + 120_000); assert.match(lost.exits(), /^stop@101/);
});

test('a move Alpaca turns down after taking it is put again, and in the end the trade shows the stop really held', async (t) => {
  const M = 60_000, turnDown = (w) => { for (const o of w.orders.values()) if (o.next) { o.status = 'rejected'; delete o.next; w.orders.get(o.replaces).status = 'new'; } };
  const once = world(t, { kind: 'oto' }); once.slow = 1000;
  assert.equal((await once.levels({ stop: 95 })).ok, true); turnDown(once); once.slow = 1; once.settle = 0;
  for (let i = 1; i < 4; i++) await once.tick(NOON + i * M);
  assert.match(once.exits(), /^stop@95/); assert.equal(once.row().stop, 95); assert.equal(JSON.parse(once.row().order_body).confirm, undefined);
  const never = world(t, { kind: 'oto' }); never.slow = 1000;
  await never.levels({ stop: 95 }); turnDown(never);
  for (let i = 1; i < 8; i++) { await never.tick(NOON + i * M); turnDown(never); }
  assert.match(never.exits(), /^stop@90/); assert.equal(never.row().stop, 90); assert.equal(never.held, 4);
  assert.match(never.events('move-refused%')[0].why, /did not keep the stop at \$95\.00; it is at \$90\.00/);
  const n = never.calls.length; await never.tick(NOON + 9 * M); assert.equal(never.calls.slice(n).filter((c) => /^replace/.test(c)).length, 0);
});

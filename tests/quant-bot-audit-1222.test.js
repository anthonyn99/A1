// Helios audit, 2026-12-22: the regression tests for the order path, the ledger and the reports (workers3/quant-bot).
// Each test names its finding. Synthetic data on in-memory SQLite D1 stand-ins and recording broker stubs only: no network,
// no account, no key. (The Scout's research checks, findings 11 to 13, live in the private repo with the research tools.)
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const W = path.join(__dirname, '..', 'workers3/quant-bot');
const load = (f) => import(pathToFileURL(path.join(W, f)).href);
const NOW = Date.parse('2026-12-22T15:07:00Z');
const SESSION = { date: '2026-12-22', minutes: 607, open: true, openMin: 570, half: false, closeMin: 960 };

function d1(t, { caps = null } = {}) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  for (const f of fs.readdirSync(path.join(W, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(W, 'migrations', f), 'utf8'));
  function bind(sql, ...args) {
    const q = conn.prepare(sql);
    return { bind: (...v) => bind(sql, ...v), first: async () => q.get(...args), all: async () => ({ results: q.all(...args) }),
      run: async () => ({ meta: q.run(...args) }), _now: () => (q.columns().length ? { results: q.all(...args) } : { meta: q.run(...args) }) };
  }
  const DB = { prepare: bind, ...(caps ? { limitCap: caps } : {}),
    batch: async (list) => { conn.exec('BEGIN'); try { const r = list.map((s) => s._now()); conn.exec('COMMIT'); return r; } catch (e) { conn.exec('ROLLBACK'); throw e; } } };
  return { conn, DB };
}

/** A Live (mock) book at $5,000 whose week opened at $5,000, with one strategy enrolled at full size. */
async function liveBook(t, { equity, lastEquity = equity + 20 }) {
  const { LIVE_CAPS } = await load('lib/live.js');
  const { conn, DB } = d1(t, { caps: LIVE_CAPS });
  conn.prepare("INSERT INTO bot_settings VALUES (1, ?, 'tony', 'test', ?)").run(NOW, JSON.stringify({ mode: 'paper', paused: false, limits: LIVE_CAPS }));
  conn.prepare('INSERT INTO bot_market_context VALUES (1, ?, ?)').run(NOW, JSON.stringify({ TEST: { asOf: NOW, next: null } }));
  conn.prepare('UPDATE bot_state SET last_check = ?, snapshot = ?').run(NOW - 60000, JSON.stringify({ startingEquity: 100000, equity: 5000, peak: 5000, book: 5000, date: SESSION.date }));
  conn.prepare("INSERT INTO live_week VALUES ('2026-12-21', 5000, ?, NULL)").run(NOW - 86400000);
  conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,stepped,updated) VALUES ('a',1,'live',1,?,'tony',?,?)").run(NOW - 1, NOW - 1, NOW - 1);
  const sent = [];
  // The book's equity is 5000 + (account - 100000): account equity 100000 - 5000 + equity.
  const broker = { account: async () => ({ equity: 95000 + equity, last_equity: 95000 + lastEquity, buying_power: 10000 }),
    positions: async () => [], orders: async () => [], fills: async () => [], submit: async (o) => { sent.push(o); return { id: 'abc', status: 'accepted' }; } };
  return { conn, DB, broker, sent };
}
const signal = { strategy: 'a', version: 1, side: 'long', style: 'day', symbol: 'TEST', price: 100, stop: 99, target: 102, barTime: NOW - 60000, step: 1, why: 'synthetic', maxPositions: 4 };
const input = (outcomes = [signal]) => ({ session: SESSION, now: NOW, exits: [], rows: [{ id: 'a', version: 1, stage: 'active', spec: {} }], outcomes });

// ---- Finding 2: the weekly limit ----

for (const [equity, blocked] of [[4800.01, false], [4800, true], [4790, true]]) {
  test(`finding 2: a week at $${(equity - 5000).toFixed(2)} ${blocked ? 'admits no order and latches once' : 'still trades'}`, async (t) => {
    const { paperCycle } = await load('lib/paper-cycle.js');
    const { conn, DB, broker, sent } = await liveBook(t, { equity });
    const out = await paperCycle({ DB }, input(), broker, () => NOW);
    assert.equal(sent.length, blocked ? 0 : 1, JSON.stringify(out));
    const hit = conn.prepare("SELECT hit FROM live_week WHERE week = '2026-12-21'").get().hit;
    assert.equal(hit != null, blocked);
    assert.equal(conn.prepare("SELECT COUNT(*) n FROM live_enroll WHERE status = 'demoted'").get().n, blocked ? 1 : 0);
    if (blocked) {
      // A second queued cycle, then a recovery to $4,900: still no order, no second demotion, no repeat alert.
      await paperCycle({ DB }, input([{ ...signal, barTime: NOW - 30000 }]), { ...broker, account: async () => ({ equity: 99900, last_equity: 99920, buying_power: 10000 }) }, () => NOW);
      assert.equal(sent.length, 0);
      assert.equal(conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE event_key LIKE 'live-weekly-%'").get().n, 1);
    }
  });
}

test('finding 2: the latch is checked inside the reservation, so a demotion or a breach landing mid-cycle stops the order', async (t) => {
  const { submitEntry } = await load('lib/orders.js');
  const { conn, DB, broker, sent } = await liveBook(t, { equity: 5000 });
  conn.exec("UPDATE live_week SET hit = 1");
  const r = await submitEntry(DB, broker, signal, { spec: {} }, 1, NOW);
  assert.equal(r.ok, false); assert.equal(sent.length, 0);
  conn.exec("UPDATE live_week SET hit = NULL; UPDATE live_enroll SET status = 'demoted'");
  assert.equal((await submitEntry(DB, broker, signal, { spec: {} }, 1, NOW)).ok, false, 'demoted after the roster read');
  conn.exec("UPDATE live_enroll SET status = 'live', step = 0.5");
  assert.equal((await submitEntry(DB, broker, signal, { spec: {} }, 1, NOW)).ok, false, 'a candidate sized for another step');
  assert.equal(sent.length, 0);
});

test('finding 2: a failed data shard still marks the book before it returns', async (t) => {
  const { paperCycle } = await load('lib/paper-cycle.js');
  const { conn, DB, broker, sent } = await liveBook(t, { equity: 4790, lastEquity: 4890 });   // -$100 today: the 2% daily limit
  const out = await paperCycle({ DB }, { ...input(), dataError: 'shard 2 failed' }, broker, () => NOW);
  assert.equal(out.skipped, 'stale-data'); assert.equal(sent.length, 0);
  assert.ok(conn.prepare("SELECT hit FROM live_week").get().hit != null, 'the weekly breach is latched anyway');
  const snap = JSON.parse(conn.prepare('SELECT snapshot FROM bot_state').get().snapshot);
  assert.equal(snap.pauseDay, SESSION.date, 'the daily-loss mark persisted (it returned before markRisk until 2026-12-22)');
  assert.equal(snap.equity, 4790);
});

test('finding 2: an unreadable week record refuses Go live (mock)', async (t) => {
  const { postEnroll } = await load('lib/live-routes.js');
  const side = d1(t);
  const broken = { prepare: (sql) => (/live_week/.test(sql) ? { bind: () => ({ first: async () => { throw new Error('D1 down'); } }) } : side.DB.prepare(sql)), batch: side.DB.batch };
  const res = await postEnroll({ DB: side.DB, LIVE_DB: broken, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' }, { strategy: 'a', version: 1, confirm: true, by: 'tony' }, { strategies: [] });
  assert.equal(res.status, 503); assert.match((await res.json()).error, /weekly loss record could not be read/);
});

// ---- Findings 1 and 8: the ledger ----

function intent(conn, { id = 'x', side = 'long', status = 'closed', strategy = 'a', requested = NOW - 3600e3 } = {}) {
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,stop0,bar_time,requested,opened,status,why,spec) VALUES (?,'TEST',?,1,?,'day',10,100,?,?,?,?,?,?,'test','{}')")
    .run(id, strategy, side, side === 'long' ? 99 : 101, side === 'long' ? 99 : 101, requested - 60000, requested, requested + 1000, status);
}
const fill = (conn, id, cid, qty, price, side, ts = NOW) => conn.prepare('INSERT INTO bot_fills VALUES (?,?,?,?,?,?)').run(id, cid, ts, qty, price, side);

test('finding 1: a broker-flat trade is graded only once its fills balance, exactly once, on both books\' readers', async (t) => {
  const { tradesOf, getTrades } = await load('lib/lifecycle.js');
  const review = await load('lib/live-review.js');
  const { conn, DB } = d1(t);
  intent(conn);
  fill(conn, 'in', 'x', 10, 100, 'buy', NOW - 3000e3);
  const empty = async () => ({ paper: await tradesOf(DB, 'a', 1), mock: (await review.tradesOf(DB, 'a', 1, 0)).get('x') });
  let r = await empty();
  assert.deepEqual(r.paper, [], 'an opening fill alone is not a -$1,000 loss');
  assert.equal(r.mock.r, null); assert.equal(r.mock.pending, true);
  fill(conn, 'out1', 'x', 4, 101, 'sell', NOW - 2000e3);   // the exit arrives split, out of order, a day late
  assert.deepEqual((await tradesOf(DB, 'a', 1)), [], '4 of 10 closed: still pending');
  fill(conn, 'out2', 'x', 6, 101, 'sell', NOW - 2500e3);
  r = await empty();
  assert.deepEqual(r.paper.map((x) => [x.pnl, x.r]), [[10, 1]], '+$10 and +1 R, once');
  assert.equal(r.mock.r, 1);
  fill(conn, 'dup', 'x', 6, 101, 'sell', NOW - 2400e3);   // a duplicated fill
  assert.deepEqual(await tradesOf(DB, 'a', 1), [], 'over-closed: quarantined');
  const j = await (await getTrades({ DB }, new URL('https://x/trades?journal=1'))).json();
  assert.equal(j.trades[0].pending, true); assert.equal(j.trades[0].pnl, null); assert.match(j.trades[0].pendingWhy, /more shares closed than opened/);
});

test('finding 1: the short mirror (an absent cover is never a +$1,000 gain)', async (t) => {
  const { tradesOf } = await load('lib/lifecycle.js');
  const { conn, DB } = d1(t);
  intent(conn, { side: 'short' });
  fill(conn, 'in', 'x', 10, 100, 'sell');
  assert.deepEqual(await tradesOf(DB, 'a', 1), []);
  fill(conn, 'out', 'x', 10, 99, 'buy', NOW + 60000);
  assert.deepEqual((await tradesOf(DB, 'a', 1)).map((x) => [x.pnl, x.r]), [[10, 1]]);
});

test('finding 1: the daily review makes no stage, size or conviction change for a version with a trade still waiting on fills', async (t) => {
  const { review } = await load('lib/lifecycle.js');
  const { conn, DB } = d1(t);
  const { DEFAULTS } = await load('lib/state.js');
  conn.prepare("INSERT INTO bot_settings VALUES (1, ?, 'tony', 'test', ?)").run(NOW, JSON.stringify({ ...DEFAULTS, mode: 'paper' }));
  conn.prepare("INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES ('a', 1, 'h', 'A', 'paper', ?, '{}', '[]', NULL, ?, ?)").run(JSON.stringify({ id: 'a', horizon: 'day', side: 'long', timeframe: '5m', universe: { symbols: ['TEST'] } }), NOW - 10 * 86400e3, NOW - 10 * 86400e3);
  conn.prepare("INSERT INTO strategy_life (id, version, stage, since, trial_from, conviction, size_x, updated) VALUES ('a', 1, 'paper', ?, 0, 0.4, 1, ?)").run(NOW - 10 * 86400e3, NOW);
  intent(conn); fill(conn, 'in', 'x', 10, 100, 'buy');
  const close = Date.parse('2026-12-22T21:10:00Z');
  const out = await review({ DB }, close, { force: true });
  const row = (out.strategies || out || []).find?.((s) => s.id === 'a') || JSON.parse(conn.prepare('SELECT body FROM bot_reviews').get()?.body || '{}').strategies?.find((s) => s.id === 'a');
  assert.equal(row.held, 'accounting'); assert.equal(row.stage, 'paper');
  const life = conn.prepare("SELECT conviction, size_x FROM strategy_life WHERE id = 'a'").get();
  assert.deepEqual([life.conviction, life.size_x], [0.4, 1]);
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE event_key LIKE 'ledger-hold-%'").get().why, /still waits on its closing fills/);
});

test('finding 8: the fill read pages on, and the repair queue backs off and raises a stuck trade once', async (t) => {
  const { syncIntents, repairFills, REPAIR_ESCALATE, FILL_PAGES } = await load('lib/orders.js');
  const { conn, DB } = d1(t);
  intent(conn, { status: 'held' });
  conn.exec("UPDATE bot_order_intents SET broker_id = 'b1'");
  let asked = null;
  const many = Array.from({ length: 101 }, (_, i) => ({ id: 'f' + i, symbol: 'TEST', order_id: 'b1', qty: '0.1', price: '100', side: 'buy', transaction_time: new Date(NOW).toISOString() }));
  await syncIntents(DB, { fillsAll: async (after, pages) => { asked = pages; return { fills: many, complete: true }; }, orderByClient: async () => null }, (await DB.prepare('SELECT * FROM bot_order_intents').all()).results, [{ symbol: 'TEST' }], [], NOW + 60000);
  assert.equal(asked, FILL_PAGES);
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM bot_fills').get().n, 101, '101 same-minute fills, each once');
  // Two closed trades Alpaca cannot explain take turns and back off; after REPAIR_ESCALATE tries each is raised once.
  conn.exec('DELETE FROM bot_fills; DELETE FROM bot_order_intents');
  intent(conn, { id: 'y1' }); intent(conn, { id: 'y2' }); intent(conn, { id: 'y3', requested: NOW - 12 * 86400e3 });   // a 12-day holding
  let reads = 0;
  const broker = { orderWithLegs: async () => { reads++; return null; } };
  let at = NOW;
  for (let i = 0; i < 40; i++) { await repairFills(DB, broker, at); at += 6 * 3600e3; }
  const q = JSON.parse(conn.prepare("SELECT v FROM bot_meta WHERE k = 'ledger:repair'").get().v);
  assert.deepEqual(Object.keys(q).sort(), ['y1', 'y2', 'y3'], 'every gap is queued, the 12-day one too');
  assert.equal(conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE event_key LIKE 'ledger-stuck-%'").get().n, 3);
  assert.ok(Object.values(q).every((x) => x.tries >= REPAIR_ESCALATE));
  assert.ok(reads < 40 * 2, 'backoff: fewer broker reads than two a call');
});

// ---- Finding 3: protection ----

test('finding 3: a foreign stop, a looser price, done_for_day and an unfilled partial sale are never proof of coverage', async (t) => {
  const { activeProtection, cancelsSettled, scaleOutIntent } = await load('lib/orders.js');
  const row = { client_id: 'x', symbol: 'TEST', side: 'long', entry_price: 100, stop: 99, status: 'held' };
  const pos = { qty: 10, side: 'long', qty_available: 5 };
  assert.equal(activeProtection(row, [{ symbol: 'TEST', id: 'other', type: 'stop', side: 'sell', status: 'new', qty: 10, stop_price: 5 }], pos), false);
  assert.equal(activeProtection(row, [{ symbol: 'TEST', id: 'mine', client_order_id: 'stop-x-1', type: 'stop', side: 'sell', status: 'new', qty: 10, stop_price: 98 }], pos), false, 'its own, but looser than $99');
  assert.equal(activeProtection(row, [{ symbol: 'TEST', id: 'mine', client_order_id: 'stop-x-1', type: 'stop', side: 'sell', status: 'new', qty: 10, stop_price: 99 }], pos), true);
  assert.equal(await cancelsSettled({ orderWithLegs: async () => ({ status: 'done_for_day' }) }, [{ id: 'x' }], 1), false);
  const { conn, DB } = d1(t);
  intent(conn, { status: 'held' });
  await scaleOutIntent(DB, { submit: async () => ({ id: 'p', status: 'accepted', filled_qty: 0 }), orderWithLegs: async () => ({ id: 'p', status: 'accepted', filled_qty: '0' }), position: async () => pos, orders: async () => [] },
    { ...row, stop0: 99 }, { part: 0.5, atR: 1 }, NOW, [], pos);
  const saved = conn.prepare("SELECT stop, order_body FROM bot_order_intents WHERE client_id = 'x'").get();
  assert.equal(JSON.parse(saved.order_body).scaled.qty, 0); assert.equal(saved.stop, 99);
});

test('finding 3: an exit Alpaca refuses holds new entries that cycle', async (t) => {
  const { paperCycle } = await load('lib/paper-cycle.js');
  const { conn, DB, sent } = await liveBook(t, { equity: 5000 });
  intent(conn, { id: 'h', status: 'held', strategy: 'b' });
  const pos = { symbol: 'TEST', qty: '10', side: 'long', current_price: '100', avg_entry_price: '100' };
  const broker = { account: async () => ({ equity: 100000, last_equity: 100000, buying_power: 10000 }), positions: async () => [pos], orders: async () => [], fills: async () => [],
    close: async () => { const e = new Error('Alpaca is down'); e.status = 500; throw e; }, submit: async (o) => { sent.push(o); return { id: 'z', status: 'accepted' }; } };
  await paperCycle({ DB }, { ...input([{ ...signal, symbol: 'OTHER' }]), exits: [{ id: 'h', why: 'Exit rule' }] }, broker, () => NOW);
  assert.equal(sent.length, 0);
  assert.ok(conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE event_key LIKE 'close-error-%'").get().n === 1);
});

// ---- Finding 4: the kill switch ----

test('finding 4: a kill still pending is rechecked; flat clears pending only; a left position is re-closed at most once in 5 minutes', async (t) => {
  const { recheckKill, RECLOSE_MS } = await load('lib/kill.js');
  const { conn, DB } = d1(t);
  conn.exec("UPDATE bot_state SET halted = 'Tony pressed the kill switch', kill_pending = 1");
  intent(conn, { status: 'held' });
  const closes = [];
  let left = [{ symbol: 'TEST', qty: '10', side: 'long' }], open = [];
  const broker = { positions: async () => left, orders: async () => open, close: async (s) => { closes.push(s); return { id: 'c-' + closes.length }; } };
  let r = await recheckKill({ DB }, broker, NOW);
  assert.equal(r.pending, true); assert.deepEqual(closes, ['TEST']);
  assert.equal(conn.prepare("SELECT close_id FROM bot_order_intents WHERE client_id = 'x'").get().close_id, 'c-1', 'the closing order is on the trade');
  await recheckKill({ DB }, broker, NOW + 60000);
  assert.deepEqual(closes, ['TEST'], 'no competing close inside 5 minutes');
  open = [{ id: 'c-1', symbol: 'TEST', type: 'market', status: 'new' }];
  await recheckKill({ DB }, broker, NOW + RECLOSE_MS + 1);
  assert.deepEqual(closes, ['TEST'], 'a close still working is left to fill');
  left = []; open = [];
  r = await recheckKill({ DB }, broker, NOW + 2 * RECLOSE_MS);
  assert.equal(r.pending, false);
  const st = conn.prepare('SELECT halted, kill_pending FROM bot_state').get();
  assert.deepEqual([st.halted, st.kill_pending], ['Tony pressed the kill switch', 0], 'never resumes by itself');
});

test('finding 4: both books are latched before either broker is waited on', async (t) => {
  const { killBoth } = await load('worker.js');
  const main = d1(t), side = d1(t), order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = { cancelAll: async () => { order.push('paper cancel'); await gate; return []; }, closeAll: async () => [], positions: async () => [], orders: async () => [] };
  const fast = { cancelAll: async () => { order.push('live cancel ' + side.conn.prepare('SELECT kill_pending FROM bot_state').get().kill_pending); return []; }, closeAll: async () => [], positions: async () => [], orders: async () => [] };
  const p = killBoth({ DB: main.DB, LIVE_DB: side.DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' }, { confirm: true }, { broker: slow, live: { broker: fast } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order.sort(), ['live cancel 1', 'paper cancel'], 'live latched and flattening while paper is still waiting on its broker');
  assert.equal(side.conn.prepare('SELECT halted FROM bot_state').get().halted, 'Tony pressed the kill switch');
  release();
  const body = await (await p).json();
  assert.equal(body.ok, true); assert.equal(body.live.ok, true);
});

// ---- Finding 5: both books' rows ----

test('finding 5: an exit worked out on one book\'s row never acts on the other\'s', async (t) => {
  const { paperCycle } = await load('lib/paper-cycle.js');
  const { conn, DB } = await liveBook(t, { equity: 5000 });
  intent(conn, { id: 'h', status: 'held', strategy: 'b' });
  const closes = [];
  const broker = { account: async () => ({ equity: 100000, last_equity: 100000, buying_power: 10000 }), positions: async () => [{ symbol: 'TEST', qty: '1', side: 'long', current_price: '100' }],
    orders: async () => [], fills: async () => [], close: async (s) => { closes.push(s); return { id: 'c' }; }, position: async () => null };
  await paperCycle({ DB }, { ...input([]), book: 'live', exits: [{ id: 'h', book: 'paper', why: 'paper\'s trail state' }] }, broker, () => NOW);
  assert.deepEqual(closes, []);
  await paperCycle({ DB }, { ...input([]), book: 'live', exits: [{ id: 'h', book: 'live', why: 'its own' }] }, broker, () => NOW);
  assert.deepEqual(closes, ['TEST']);
});

// ---- Findings 6, 7, 9, 10 ----

test('finding 6: Helios\'s Pause reaches the Live (mock) share as stated skips', async () => {
  const { liveInput } = await load('lib/live.js');
  const share = liveInput({ rows: [], outcomes: [signal] }, [{ strategy: 'a', version: 1, step: 0.5 }], undefined, { paused: true });
  assert.match(share.outcomes[0].skip, /paused/);
});

test('finding 7: a beat after a failed read or POST does not keep the cron off Day and Scalp entries', async (t) => {
  const { liveFresh } = await load('lib/live-intent.js');
  const { postBeat } = await load('lib/hosts.js');
  const { DB } = d1(t);
  await postBeat({ DB }, { host: 'live', jobs: ['live-desk'], desk: { ok: true } }, NOW);
  assert.equal(await liveFresh({ DB }, NOW + 1000), true);
  await postBeat({ DB }, { host: 'live', jobs: ['live-desk'], desk: { ok: false, intentFailed: true } }, NOW + 60000);
  assert.equal(await liveFresh({ DB }, NOW + 61000), false);
  await postBeat({ DB }, { host: 'live', jobs: ['live-desk'] }, NOW + 120000);
  assert.equal(await liveFresh({ DB }, NOW + 121000), true, 'an older Live Desk without the field still counts');
});

test('finding 9: a reading from the future is not a reading', async () => {
  const { preOrderCheck, checkNote } = await load('lib/orders.js');
  const p = { side: 'long', price: 100, stop: 99 };
  assert.equal(preOrderCheck(p, { price: 98, at: NOW + 60000 }, NOW), null, 'not used to judge the order');
  assert.equal(checkNote({ price: 98, at: NOW + 60000 }, NOW).why, 'future');
  assert.match(preOrderCheck(p, { price: 98, at: NOW - 1000 }, NOW), /already reached the stop/);
});

test('finding 9: the overnight guard says when a position is watched without a usable bar', async (t) => {
  const { nightGuard } = await load('lib/night-guard.js');
  const { conn, DB } = d1(t);
  const { DEFAULTS } = await load('lib/state.js');
  conn.prepare("INSERT INTO bot_settings VALUES (1, ?, 'tony', 'test', ?)").run(NOW, JSON.stringify({ ...DEFAULTS, mode: 'paper' }));
  conn.prepare("INSERT INTO strategy_approvals (id, sessions, author, at) VALUES ('a', '[\"overnight\"]', 'tony', 1)").run();
  intent(conn, { status: 'held' });
  const night = Date.parse('2026-12-23T06:00:00Z');   // 1:00 AM New York
  const broker = { positions: async () => [{ symbol: 'TEST', side: 'long', qty: '10' }], bars: async () => ({ TEST: [] }), orders: async () => [] };
  const out = await nightGuard({ DB }, night, () => broker);
  assert.ok(out && out.approved === 1 && out.checked === 1, JSON.stringify(out));
  assert.equal(out.blind, 1);
  assert.match(conn.prepare("SELECT why FROM bot_events WHERE event_key LIKE 'night-blind-%'").get().why, /no price came back/);
});

test('finding 10: every Live (mock) broker operation goes to the paper host', async () => {
  const { liveBroker } = await load('lib/live.js');
  const { ALPACA_PAPER } = await load('lib/alpaca.js');
  const hosts = new Set();
  const b = liveBroker({ LIVE_DB: {}, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's', LIVE_REAL: 'yes' }, { real: { confirm: 'trade real money' } },
    async (u) => { hosts.add(new URL(u).origin); return new Response('[]', { status: 200 }); });
  await b.positions(); await b.orders(); await b.closeAll(); await b.cancelAll();
  assert.deepEqual([...hosts], [new URL(ALPACA_PAPER).origin]);
});

// ---- Findings 14 to 19 ----

test('finding 14: 3 shared losses beside 97 explained omissions do not step the ramp up', async () => {
  const review = await load('lib/live-review.js');
  const map = new Map(Array.from({ length: 100 }, (_, i) => [i, { closed: true, r: -1, day: '2026-12-1' + (i % 3) }]));
  const twin = review.twinOf(map, new Map([...map].slice(0, 3)), new Set([...map.keys()].slice(3)));
  assert.equal(twin.coverage, 0.03);
  assert.equal(review.decide({ strategy: 't', version: 1, step: 0.25, enrolled: NOW - 8 * 86400e3 }, twin, twin, NOW).decision, 'hold');
});

test('finding 15: the active enrollments are read whole, and one status names what blocks trading', async (t) => {
  const { getLiveBook, liveStatus } = await load('lib/live-routes.js');
  const main = d1(t), side = d1(t);
  side.conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,updated) VALUES ('old',1,'live',0.25,1,'tony',1)").run();
  for (let i = 0; i < 41; i++) side.conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,updated) VALUES (?,1,'demoted',0.25,1,'tony',?)").run('d' + i, 100 + i);
  const body = await (await getLiveBook({ DB: main.DB, LIVE_DB: side.DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' }, { strategies: [], now: NOW })).json();
  assert.ok(body.enrolled.some((r) => r.strategy === 'old' && r.status === 'live'), 'the older active row is not pushed out by 41 demotions');
  assert.equal(body.status.blocking, 'Live (mock) is off', 'no settings row yet: off');
  const s = liveStatus({ configured: true, settings: { mode: 'paper', paused: false }, state: { halted: 'Tony pressed the kill switch', killPending: true }, week: null, enrolledLive: 1, now: NOW });
  assert.match(s.blocking, /kill switch has not finished/); assert.equal(s.canTrade, false);
});

test('finding 16: a Scanner lane carries the review\'s half size', async () => {
  const { laneCandidate } = await load('lib/scanner.js');
  const { checkCandidate } = await load('lib/evaluate.js');
  const { LIVE_CAPS } = await load('lib/live.js');
  const lane = { id: 'scanner-test', stage: 'active', version: 1, sizeX: 0.5, spec: { horizon: 'swing', maxPositions: 4 } };
  const sig = laneCandidate(lane, { entry: 100, stop: 99, targets: [102], symbol: 'TEST', dir: 'long', at: NOW });
  const full = laneCandidate({ ...lane, sizeX: 1 }, { entry: 100, stop: 99, targets: [102], symbol: 'TEST', dir: 'long', at: NOW });
  const qty = (p) => checkCandidate(p, { positions: [], dayPnl: 0 }, LIVE_CAPS, { session: SESSION }).qty;
  assert.equal(qty(sig), Math.max(1, Math.floor(qty(full) * 0.5)));
});

test('finding 18: a 429 keeps the alert for the next allowed tick, delivered once', async (t) => {
  const { flushOutbox } = await load('lib/outbox.js');
  const { conn, DB } = d1(t);
  await flushOutbox({ DB }, NOW);
  conn.prepare("INSERT INTO bot_events(event_key,ts,day,kind,why) VALUES('g',?,'2026-12-22','guard','synthetic')").run(NOW);
  assert.equal((await flushOutbox({ DB, CORTEX_SECRET: 'fake' }, NOW + 1000, { fetchFn: async () => new Response('{}', { status: 429 }) })).error, 'quant-api 429');
  let n = 0;
  const ok = async () => { n++; return new Response('{"ok":true,"fired":["g"]}', { status: 200 }); };
  await flushOutbox({ DB, CORTEX_SECRET: 'fake' }, NOW + 120000, { fetchFn: ok });
  await flushOutbox({ DB, CORTEX_SECRET: 'fake' }, NOW + 180000, { fetchFn: ok });
  assert.equal(n, 1);
});

test('finding 19: ties earn nothing; a real lean still earns', async (t) => {
  const { recordOf } = await load('lib/forecasts.js');
  const { isTradingDay } = await load('core/holidays.js');
  const { conn, DB } = d1(t);
  const ins = conn.prepare("INSERT INTO market_forecasts(id,day,kind,key,sym,bucket,f1,b1,a1,at) VALUES(?,?,'days',?,'SPY',?,?,0.001,?,?)");
  for (let i = 0, off = 0; i < 60; i++) {
    let day; do { day = new Date(NOW - off++ * 86400000).toISOString().slice(0, 10); } while (!isTradingDay(day));
    ins.run(day + ':days:sp100', day, 'sp100', 'sp100', 0.001, i % 2 ? 0.002 : 0.004, NOW);        // identical to the baseline
    ins.run(day + ':days:lean', day, 'lean', 'lean', 0.0015 + 1e-7, i % 2 ? 0.002 : 0.004, NOW);   // a real lean, the right way
    ins.run(day + ':days:near', day, 'near', 'near', 0.001 + 2e-7, i % 2 ? 0.002 : 0.004, NOW);    // a tie after rounding
  }
  const rec = (await recordOf(DB)).days;
  assert.deepEqual([rec.sp100[1].weight, rec.sp100[1].ties, rec.sp100[1].edge], [0, 60, 0]);
  assert.equal(rec.near[1].weight, 0);
  assert.ok(rec.lean[1].edge > 0 && rec.lean[1].ties === 0);
});

test('ramp follow-up: a strategy keeping up with paper but losing on its step does not step up', async () => {
  const { decide, REVIEW } = await load('lib/live-review.js');
  assert.equal(REVIEW.stepMinR, 0);
  const row = { strategy: 's', version: 1, step: 0.25, enrolled: NOW - 10 * 86400000, stepped: NOW - 10 * 86400000 };
  const twin = { paper: 6, live: 6, missed: 0, pairs: 6, drift: 0, pending: 0 };
  const step = { ...twin, sessions: 3, liveR: 0.4 };
  assert.equal(decide(row, twin, step, NOW).decision, 'step');
  assert.notEqual(decide(row, twin, { ...step, liveR: -0.3 }, NOW).decision, 'step');
});

test('finding 17: the decision price rides on the order, and readiness measures fills against it, not the limit', async (t) => {
  const { submitEntry, benchOf } = await load('lib/orders.js');
  const { slipOf } = await load('lib/lifecycle.js');
  assert.equal(benchOf({ price: 100 }, NOW), null, 'an older candidate without signal stores no benchmark');
  const { conn, DB, broker } = await liveBook(t, { equity: 5000 });
  const r = await submitEntry(DB, broker, { ...signal, price: 100.2, signal: 100 }, { spec: {} }, 1, NOW);
  assert.equal(r.ok, true);
  const body = JSON.parse(conn.prepare('SELECT order_body FROM bot_order_intents').get().order_body);
  assert.deepEqual(body.bench, { price: 100, src: 'signal close', at: NOW });
  // A long filled at 100.15 under a 100.20 limit: improvement against the limit, a 15-cent shortfall against the decision.
  const s = slipOf({ fills: 6, slipSum: -0.05 * 6, benched: 5, benchSum: 0.15 * 5 }, 0.02);
  assert.equal(s.fills, 5); assert.ok(Math.abs(s.avg - 0.15) < 1e-9); assert.ok(s.vsLimit < 0); assert.equal(s.unknown, 1);
  const legacy = slipOf({ fills: 8, slipSum: -0.4, benched: 0, benchSum: 0 }, 0.02);
  assert.equal(legacy.fills, 0, 'fills without a decision price prove nothing: "not enough fills yet"'); assert.equal(legacy.unknown, 8);
});

// ---- 2026-12-22 follow-up (Tony: "Helios can trade under 1 share"): fractional shares. Core side: A1-Priv
// tests/cortex-fractional.test.js. ----

const wide = { ...signal, price: 1000, stop: 900, target: 1100 };   // one share risks $100: more than this book allows a trade
const fracBroker = (broker, fractionable = true) => ({ ...broker, asset: async () => ({ fractionable, tradable: true, shortable: true, easy_to_borrow: true }) });

test('fractional: a Day long that whole shares cannot size goes out as a fraction, a plain DAY limit with no bracket', async (t) => {
  const { paperCycle } = await load('lib/paper-cycle.js');
  const { DB, broker, sent } = await liveBook(t, { equity: 5000 });
  await paperCycle({ DB }, input([wide]), fracBroker(broker), () => NOW);
  assert.equal(sent.length, 1);
  const q = Number(sent[0].qty);
  assert.ok(q > 0 && q < 1, sent[0].qty);
  assert.equal(sent[0].time_in_force, 'day'); assert.equal(sent[0].order_class, undefined); assert.equal(sent[0].stop_loss, undefined);
  assert.ok(q * 1000 >= 1, 'at least $1');
});

test('fractional: not fractionable, a short, or a swing keeps the old whole-share refusal', async (t) => {
  const { paperCycle } = await load('lib/paper-cycle.js');
  for (const [p, fractionable] of [[wide, false], [{ ...wide, side: 'short', stop: 1100, target: 900 }, true], [{ ...wide, style: 'swing' }, true]]) {
    const { DB, broker, sent } = await liveBook(t, { equity: 5000 });
    await paperCycle({ DB }, input([p]), fracBroker(broker, fractionable), () => NOW);
    assert.equal(sent.length, 0, JSON.stringify([p.side, p.style, fractionable, sent[0]]));
  }
});

test('fractional: a Live (mock) step under one share takes the fraction instead of rounding up to one share', async (t) => {
  const { paperCycle } = await load('lib/paper-cycle.js');
  const one = { ...signal, price: 200, stop: 195, target: 210, step: 0.25 };   // 2 whole shares; a quarter of them is half a share
  for (const fractionable of [true, false]) {
    const { conn, DB, broker, sent } = await liveBook(t, { equity: 5000 });
    conn.exec('UPDATE live_enroll SET step = 0.25');
    await paperCycle({ DB }, input([one]), fracBroker(broker, fractionable), () => NOW);
    assert.equal(sent.length, 1, fractionable + ' ' + JSON.stringify(conn.prepare("SELECT why FROM bot_events WHERE kind = 'skip'").all()));
    if (fractionable) { assert.ok(Number(sent[0].qty) < 1, sent[0].qty); assert.equal(sent[0].time_in_force, 'day'); }
    else assert.equal(sent[0].qty, '1', 'not fractionable: one whole share, as before');
  }
});

test('fractional: the stop that protects a fraction is a DAY stop (Alpaca takes no GTC fraction)', async (t) => {
  const { restoreProtection } = await load('lib/orders.js');
  const { conn, DB } = d1(t);
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES ('nc-a-1-X-1','X','a',1,'long','day',0.125,1000,900,NULL,1,?,'held','synthetic','{}')").run(NOW);
  const row = conn.prepare('SELECT * FROM bot_order_intents').get(), sent = [];
  const broker = { position: async () => ({ symbol: 'X', qty: '0.125', qty_available: '0.125', side: 'long' }), submit: async (o) => { sent.push(o); return { id: 's1', status: 'accepted' }; } };
  assert.equal(await restoreProtection(DB, broker, row, NOW, { qty: '0.125', side: 'long' }, []), true);
  assert.equal(sent[0].type, 'stop'); assert.equal(sent[0].qty, '0.125'); assert.equal(sent[0].time_in_force, 'day');
});

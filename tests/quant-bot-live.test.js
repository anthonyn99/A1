// Batch 13 L1: Helios Live (mock)'s book (workers3/quant-bot/lib/live.js) against SQLite D1 stand-ins: the host gates,
// the roster, the live share of a tick, and the real paperCycle on the live book (its own D1, the main book's calendar,
// sized by its ramp step). A1-Priv docs/TradeHub/helios-live.md.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const live = import('../workers3/quant-bot/lib/live.js');
const DIR = path.join(__dirname, '..', 'workers3/quant-bot/migrations');

function d1(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  for (const f of fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
  function bind(sql, ...args) {
    const q = conn.prepare(sql);
    return { bind: (...v) => bind(sql, ...v), first: async () => q.get(...args), all: async () => ({ results: q.all(...args) }),
      run: async () => ({ meta: q.run(...args) }), _now: () => (/^\s*select/i.test(sql) ? { results: q.all(...args) } : { meta: q.run(...args) }) };
  }
  return { conn, DB: { prepare: bind, batch: async (list) => { conn.exec('BEGIN'); try { const r = list.map((s) => s._now()); conn.exec('COMMIT'); return r; } catch (e) { conn.exec('ROLLBACK'); throw e; } } } };
}

test('audit 2026-12-22 finding 10: Live (mock) is pinned to the paper host for every operation; no real-money branch', async () => {
  const L = await live;
  const { ALPACA_PAPER } = await import('../workers3/quant-bot/lib/alpaca.js');
  assert.equal(L.liveHost(), ALPACA_PAPER);
  assert.equal(L.liveHost({ LIVE_REAL: 'yes' }, { real: { confirm: 'trade real money' } }), ALPACA_PAPER, 'nothing reaches a real host');
  assert.equal(L.ALPACA_REAL, undefined); assert.equal(L.REAL_PHRASE, undefined);
  // Every broker operation, with or without settings, goes to the paper host (a recording stub).
  const seen = [], fetchFn = async (url) => { seen.push(new URL(url).origin); return new Response(JSON.stringify([]), { status: 200 }); };
  const env = { LIVE_DB: {}, LIVE_ALPACA_KEY: 'live-k', LIVE_ALPACA_SECRET: 's', LIVE_REAL: 'yes', BOT_ALPACA_KEY: 'bot-k' };
  for (const b of [L.liveBroker(env, null, fetchFn), L.liveBroker(env, { real: { confirm: 'trade real money' } }, fetchFn)]) {
    await b.positions(); await b.orders(); await b.cancelAll(); await b.closeAll(); await b.fills(0);
  }
  assert.ok(seen.length >= 10 && seen.every((o) => o === new URL(ALPACA_PAPER).origin), seen.join(' '));
  assert.throws(() => L.liveBroker({ ...env, LIVE_ALPACA_KEY: 'bot-k' }), /paper book's own/, 'the same keys as paper are refused');
});

test('the live broker uses the live keys on the paper host, never the bot\'s keys', async () => {
  const { liveBroker, liveConfigured } = await live;
  assert.throws(() => liveBroker({ LIVE_DB: {}, BOT_ALPACA_KEY: 'b', BOT_ALPACA_SECRET: 'b' }), /Live \(mock\) Alpaca account is not configured/);
  assert.equal(liveConfigured({ LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' }), false, 'no live D1, no live book');
  const seen = [];
  const fetchFn = async (url, init) => { seen.push([url, init.headers['APCA-API-KEY-ID']]); return new Response(JSON.stringify({ equity: '5000' }), { status: 200 }); };
  const b = liveBroker({ LIVE_DB: {}, LIVE_ALPACA_KEY: 'live-k', LIVE_ALPACA_SECRET: 'live-s', BOT_ALPACA_KEY: 'bot-k', BOT_ALPACA_SECRET: 'x' }, null, fetchFn);
  await b.account();
  assert.deepEqual(seen, [['https://paper-api.alpaca.markets/v2/account', 'live-k']]);
});

test('paper\'s broker is unchanged by the split (same host, same keys)', async () => {
  const { paperBroker } = await import('../workers3/quant-bot/lib/alpaca.js');
  const seen = [];
  const b = paperBroker({ BOT_ALPACA_KEY: 'bot-k', BOT_ALPACA_SECRET: 'bot-s' }, async (url, init) => { seen.push([url, init.headers['APCA-API-KEY-ID'], init.method]); return new Response('[]', { status: 200 }); });
  await b.positions(); await b.cancel('abc');
  assert.deepEqual(seen, [['https://paper-api.alpaca.markets/v2/positions', 'bot-k', 'GET'], ['https://paper-api.alpaca.markets/v2/orders/abc', 'bot-k', 'DELETE']]);
  assert.throws(() => paperBroker({}), /dedicated Alpaca paper account is not configured/);
});

test('the live share of a tick: only enrolled versions, each with its step; exits pass whole', async () => {
  const { liveInput, liveOn, unionHeld } = await live;
  const rows = [{ id: 'swing-a', spec: { horizon: 'swing' } }, { id: 'day-b', spec: { horizon: 'day' } }, { id: 'swing-c', spec: { horizon: 'swing' } }];
  const input = { now: 1, rows, exits: [{ id: 'nc-x', why: 'stop' }], trails: [{ id: 'nc-y' }], scales: [],
    outcomes: [
      { strategy: 'swing-a', version: 2, symbol: 'AMD' },              // enrolled, step 0.25
      { strategy: 'swing-a', version: 1, symbol: 'AMD' },              // an older version: not enrolled
      { strategy: 'day-b', version: 1, symbol: 'TSLA' },               // enrolled, a Day strategy
      { strategy: 'swing-c', version: 1, symbol: 'NVDA' },             // not enrolled
      { strategy: 'swing-a', version: 2, symbol: 'MU', skip: 'no' },   // a skip is paper's to journal
    ] };
  const out = liveInput(input, [{ strategy: 'swing-a', version: 2, step: 0.25 }, { strategy: 'day-b', version: 1, step: 1 }]);
  assert.deepEqual(out.outcomes, [{ strategy: 'swing-a', version: 2, symbol: 'AMD', step: 0.25 }, { strategy: 'day-b', version: 1, symbol: 'TSLA', step: 1 }]);
  assert.equal(out.exits, input.exits); assert.equal(out.trails, input.trails);
  assert.deepEqual(input.outcomes.length, 5, 'the paper input is not changed');
  assert.equal(liveInput(input, [{ strategy: 'day-b', version: 1, step: 1 }], ['swing']).outcomes.length, 0, 'a desk left out by setting');
  assert.equal(liveOn(null), false); assert.equal(liveOn({ enrolled: [], intents: [] }), false);
  assert.equal(liveOn({ enrolled: [{}], intents: [] }), true); assert.equal(liveOn({ enrolled: [], intents: [{}] }), true, 'a held position keeps it running');
  // Audit 2026-12-22 finding 5: both rows of a pair stay, each tagged with its book (it was paper's row for both).
  assert.deepEqual(unionHeld([{ client_id: 'a' }], [{ client_id: 'a' }, { client_id: 'z' }]).map((r) => r.client_id + ':' + r.book), ['a:paper', 'a:live', 'z:live']);
  const row = { client_id: 'x', symbol: 'TEST', side: 'long', entry_price: 100, stop: 99 };
  assert.equal(unionHeld([{ ...row, status: 'working' }], [{ ...row, stop: 100, status: 'held' }]).filter((r) => r.status === 'held').length, 1, 'a mock fill survives a working paper twin');
});

test('the roster is one D1 batch of enrolled strategies and open live rows; none without the live book', async (t) => {
  const { liveRoster } = await live;
  const { DB, conn } = d1(t);
  assert.equal(await liveRoster({ DB }), null);
  conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,updated) VALUES ('s',1,'live',0.25,1,'tony',1), ('d',1,'demoted',0.5,1,'tony',1)").run();
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,bar_time,requested,status,why,spec) VALUES ('nc-1','AMD','s',1,'long','swing',1,20,18,1,1,'held','w','{}'), ('nc-2','MU','s',1,'long','swing',1,20,18,1,1,'done','w','{}')").run();
  const r = await liveRoster({ LIVE_DB: DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' });
  assert.deepEqual(r.enrolled.map((x) => [x.strategy, x.step]), [['s', 0.25]]);
  assert.deepEqual(r.intents.map((x) => x.client_id), ['nc-1']);
});

async function books(t) {
  const main = d1(t), side = d1(t);
  const { DEFAULTS } = await import('../workers3/quant-bot/lib/state.js');
  const { putMarketContext } = await import('../workers3/quant-bot/lib/context.js');
  const at = Date.parse('2026-12-07T14:35:00Z');
  main.conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (1, ?, ?, ?, ?)').run(at, 'tony', 'paper', JSON.stringify({ ...DEFAULTS, mode: 'paper' }));
  side.conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (1, ?, ?, ?, ?)').run(at, 'tony', 'Live (mock)',
    JSON.stringify({ ...DEFAULTS, mode: 'paper', limits: { ...DEFAULTS.limits, book: 5000, maxDeployed: 5000 } }));
  await putMarketContext({ DB: main.DB }, { earnings: { AMD: { next: null, asOf: at } } }, at);   // the calendar lives in the main book only
  return { main, side, at };
}
/** Audit 2026-12-22 (findings 2 and 6): a Live (mock) order is reserved only while its strategy is enrolled at that step. */
function enroll(side, strategy, step, version = 1) {
  side.conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,updated) VALUES (?,?,'live',?,1,'tony',1) ON CONFLICT (strategy, version) DO UPDATE SET status = 'live', step = excluded.step").run(strategy, version, step);
}
const account = async () => ({ equity: '5000', last_equity: '5000', buying_power: '20000' });

test('paperCycle on the live book: its own D1, the main book\'s calendar, a quarter of the size; paper untouched', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { main, side, at } = await books(t);
  const env = liveEnv({ DB: main.DB, LIVE_DB: side.DB });
  assert.equal(env.DB.limitCap.book, 5000, 'the live book is read under its caps'); assert.equal(env.CONTEXT_DB, main.DB);
  const submitted = [];
  const broker = { account, positions: async () => [], orders: async () => [], fills: async () => [],
    submit: async (body) => { submitted.push(body); return { id: 'o1', status: 'new', filled_qty: '0' }; } };
  const p = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 20, stop: 18, target: 24, style: 'swing', side: 'long', barTime: at - 60000, why: 'fixture', maxPositions: 6 };
  const base = { now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-swing', version: 1, stage: 'active', spec: { id: 'amd-swing', horizon: 'swing' } }], exits: [], dataError: null };
  enroll(side, 'amd-swing', 1);
  const done = await paperCycle(env, { ...base, outcomes: [{ ...p, step: 1 }] }, broker, () => at);
  assert.equal(done.checked, true); assert.equal(done.week.hit, false, 'the weekly limit is checked in the cycle (finding 2)');
  const full = Number(submitted[0].qty);
  assert.ok(full >= 4, 'a full-size entry on the $5,000 book (' + full + ' shares)');
  assert.equal(side.conn.prepare('SELECT COUNT(*) n FROM bot_order_intents').get().n, 1, 'the order is in the live book');
  assert.equal(main.conn.prepare('SELECT COUNT(*) n FROM bot_order_intents').get().n, 0, 'and not in paper\'s');
  // A second signal at a quarter step: the same limits, a quarter of the shares (rounded down).
  const q = { ...p, symbol: 'AMD', barTime: at - 30000, step: 0.25 };
  side.conn.exec('DELETE FROM bot_order_intents');
  submitted.length = 0;
  await paperCycle(env, { ...base, outcomes: [q] }, broker, () => at);
  assert.equal(submitted.length, 0, 'enrolled at 100%: a stale 25% candidate is refused at reservation');
  enroll(side, 'amd-swing', 0.25);
  await paperCycle(env, { ...base, outcomes: [q] }, broker, () => at);
  assert.equal(Number(submitted[0].qty), Math.floor(full * 0.25));
  assert.equal(submitted[0].client_order_id, 'nc-amd-swing-1-AMD-' + q.barTime, 'the same id paper would give it');
});

test('a step that rounds to no shares buys one; a share past the position cap is still skipped', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { main, side, at } = await books(t);
  const sent = [], broker = { account, positions: async () => [], orders: async () => [], fills: async () => [], submit: async (b) => { sent.push(b); return { id: 'o1', status: 'new', filled_qty: '0' }; } };
  const p = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 400, stop: 390, target: 420, style: 'swing', side: 'long', barTime: at - 60000, why: 'fixture', maxPositions: 6, step: 0.25 };
  enroll(side, 'amd-swing', 0.25);
  const run = (o) => paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), { now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-swing', version: 1, stage: 'active', spec: { id: 'amd-swing', horizon: 'swing' } }], outcomes: [o], exits: [], dataError: null }, broker, () => at);
  await run(p);
  assert.deepEqual(sent.map((b) => b.qty), ['1'], 'a quarter of its shares is under one: it buys one');
  side.conn.exec('DELETE FROM bot_order_intents');
  await run({ ...p, price: 1100, stop: 1090, target: 1120, barTime: at - 30000 });
  assert.equal(sent.length, 1, 'one share that does not fit the caps is never bought');
  assert.match(side.conn.prepare("SELECT why FROM bot_events WHERE kind = 'skip'").get().why, /under one share/);
});

test('without its own settings row the live book does nothing (Helios off by default)', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const main = d1(t), side = d1(t);
  const r = await paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), { now: 1, session: {}, outcomes: [], exits: [], rows: [] }, { account: () => assert.fail('no broker call') });
  assert.deepEqual(r, { skipped: 'mode-or-kill' });
});

test('the issues history names the Live (mock) tick', async () => {
  const { jobOf } = await import('../workers3/quant-bot/lib/issues.js');
  assert.equal(jobOf('live').label, 'Live (mock) tick');
});

// ---- L2: the hard caps, the weekly loss, the kill switch ----

test('the live book never reads limits looser than LIVE_CAPS; paper\'s are unchanged', async (t) => {
  const { cappedDb, LIVE_CAPS } = await live;
  const { readSettings, DEFAULTS } = await import('../workers3/quant-bot/lib/state.js');
  const { LIMITS } = await import('../workers3/quant-bot/core/risk-book.js');
  const { DB, conn } = d1(t);
  const loose = { ...LIMITS, book: 50000, maxDeployed: 40000, riskMaxPct: 1.25, maxPosition: 20000, maxPositions: 12, dailyLossPct: 10,
    shortsAllowed: true, maxShortExposure: 5000, stopRequired: false, styleShare: { day: 0.5, swing: 1, invest: 1, scalp: 1 } };
  conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (1, 1, ?, ?, ?)').run('hand', 'a loose row', JSON.stringify({ ...DEFAULTS, mode: 'paper', limits: loose }));
  const L = (await readSettings(cappedDb(DB))).settings.limits;
  for (const k of ['book', 'maxDeployed', 'riskMaxPct', 'maxPosition', 'maxPositions', 'dailyLossPct', 'maxShortExposure']) assert.equal(L[k], LIVE_CAPS[k], k);
  assert.equal(L.shortsAllowed, true); assert.equal(L.stopRequired, true);
  assert.deepEqual(L.styleShare, { day: 0.5, swing: 1, invest: 1, scalp: 1 }, 'a tighter stored share stays');
  assert.deepEqual(LIVE_CAPS.styleShare, { day: 1, swing: 1, invest: 1, scalp: 1 });
  assert.deepEqual((await import('../workers3/quant-bot/core/risk-book.js')).checkLimits(LIVE_CAPS), [], 'the ceilings hold together');
  assert.equal((await readSettings(DB)).settings.limits.maxDeployed, 40000, 'a book without a ceiling reads what it stored');
  // A tighter row stays tighter.
  conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (2, 2, ?, ?, ?)').run('tony', 'tighter', JSON.stringify({ ...DEFAULTS, mode: 'paper', limits: { ...LIVE_CAPS, maxPositions: 2, riskMaxPct: 0.3 } }));
  const T = (await readSettings(cappedDb(DB))).settings.limits;
  assert.equal(T.maxPositions, 2); assert.equal(T.riskMaxPct, 0.3);
  assert.equal((await readSettings(cappedDb(d1(t).DB))).settings.limits.book, 5000, 'no row: the caps, mode off');
});

test('a Swing short never opens in the live book (a short is a day trade only)', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { main, side, at } = await books(t);
  const broker = { account, positions: async () => [], orders: async () => [], fills: async () => [], asset: async () => ({ shortable: true, easy_to_borrow: true, tradable: true }), submit: async () => assert.fail('no short') };
  const p = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 20, stop: 22, target: 16, style: 'swing', side: 'short', barTime: at - 60000, why: 'fixture', maxPositions: 6 };
  await paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), { now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-swing', version: 1, stage: 'active', spec: { id: 'amd-swing', horizon: 'swing' } }], outcomes: [p], exits: [], dataError: null }, broker, () => at);
  assert.equal(side.conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE kind = 'skip'").get().n, 1);
  assert.match(side.conn.prepare("SELECT why FROM bot_events WHERE kind = 'skip'").get().why, /a short is a day trade only/);
});

test('Day, Scalp and Invest entries open in the live book at their step; a Day short too, as a sell', async (t) => {
  const { liveEnv, liveInput } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  for (const [style, dir] of [['day', 'long'], ['day', 'short'], ['scalp', 'long'], ['invest', 'long']]) {
    const { main, side, at } = await books(t), sent = [], short = dir === 'short';
    enroll(side, 'amd-x', 0.25);
    const broker = { account, positions: async () => [], orders: async () => [], fills: async () => [], asset: async () => ({ shortable: true, easy_to_borrow: true, tradable: true }),
      orderByClient: async () => null, submit: async (b) => { sent.push(b); return { id: 'x', status: 'accepted', qty: b.qty, filled_qty: '0', ...b }; } };
    const spec = { id: 'amd-x', horizon: style === 'scalp' ? 'day' : style, ...(style === 'scalp' ? { style } : {}) };
    const p = { strategy: 'amd-x', symbol: 'AMD', version: 1, price: 20, stop: short ? 20.5 : 19.5, target: short ? 19 : 21, side: dir, style, barTime: at - 60000, why: 'fixture', maxPositions: 6 };
    const input = liveInput({ now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
      rows: [{ id: 'amd-x', version: 1, stage: 'active', spec }], outcomes: [p], exits: [], dataError: null }, [{ strategy: 'amd-x', version: 1, step: 0.25 }]);
    await paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), input, broker, () => at);
    const why = side.conn.prepare("SELECT why FROM bot_events WHERE kind = 'skip'").get()?.why;
    assert.equal(sent.length, 1, style + ' ' + dir + ': ' + why);
    assert.equal(sent[0].side, short ? 'sell' : 'buy');
    assert.ok(Number(sent[0].qty) >= 1 && Number(sent[0].qty) * 20 <= 250, 'a quarter of the $1,000 position cap at most: ' + sent[0].qty);
  }
});

test('the week starts on Monday (New York)', async () => {
  const { weekOf } = await import('../workers3/quant-bot/lib/live-guard.js');
  assert.equal(weekOf(Date.parse('2026-12-14T15:00:00Z')), '2026-12-14');
  assert.equal(weekOf(Date.parse('2026-12-18T20:59:00Z')), '2026-12-14');
  assert.equal(weekOf(Date.parse('2026-12-14T04:00:00Z')), '2026-12-07', 'Sunday night in New York is still last week');
});

test('a week\'s loss past 4% of the book demotes every Live (mock) strategy, once; a small loss does nothing', async (t) => {
  const { weeklyGuard } = await import('../workers3/quant-bot/lib/live-guard.js');
  const { DB, conn } = d1(t);
  const mon = Date.parse('2026-12-14T14:31:00Z'), wed = Date.parse('2026-12-16T15:00:00Z');
  const snap = (equity) => conn.prepare('UPDATE bot_state SET snapshot = ? WHERE id = 1').run(JSON.stringify({ equity }));
  conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,updated) VALUES ('a',1,'live',0.25,1,'tony',1), ('b',2,'live',0.5,1,'tony',1)").run();
  assert.equal(await weeklyGuard(DB, mon), null, 'nothing marked yet');
  snap(5000); assert.deepEqual(await weeklyGuard(DB, mon), { week: '2026-12-14', pnl: 0, hit: false, since: mon });
  snap(4810); assert.equal((await weeklyGuard(DB, wed)).hit, false, '-$190 is inside the $200 limit');
  snap(4795); const r = await weeklyGuard(DB, wed);
  assert.equal(r.demoted, true); assert.match(r.why, /^Live \(mock\): this week's loss \(\$205\.00\) passed the weekly limit \(\$200\.00/);
  assert.deepEqual(conn.prepare('SELECT status FROM live_enroll').all().map((x) => x.status), ['demoted', 'demoted']);
  assert.equal(conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE kind = 'guard'").get().n, 1);
  conn.prepare("UPDATE live_enroll SET status = 'live' WHERE strategy = 'a'").run();   // Tony sends one back the same week
  assert.equal((await weeklyGuard(DB, wed + 60000)).demoted, undefined, 'the limit acts once a week');
  assert.equal(conn.prepare("SELECT status FROM live_enroll WHERE strategy = 'a'").get().status, 'live');
  snap(4700); assert.equal((await weeklyGuard(DB, Date.parse('2026-12-21T14:31:00Z'))).pnl, 0, 'a new week starts from where it stands');
});

function flatBroker(calls) {
  return { cancelAll: async () => { calls.push('cancelAll'); return []; }, closeAll: async () => { calls.push('closeAll'); return [{ symbol: 'AMD', status: 200 }]; },
    positions: async () => [], orders: async () => [] };
}

test('the live kill switch asks for a confirm, halts the live book only, and flattens the live account', async (t) => {
  const { killLive } = await import('../workers3/quant-bot/lib/live-guard.js');
  const main = d1(t), side = d1(t), calls = [];
  const env = { DB: main.DB, LIVE_DB: side.DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' };
  assert.equal((await killLive(env, {})).status, 400);
  assert.equal((await killLive({ DB: main.DB }, { confirm: true })).status, 409);
  const res = await killLive(env, { confirm: true }, { broker: flatBroker(calls) });
  const body = await res.json();
  assert.equal(res.status, 200); assert.equal(body.ok, true); assert.deepEqual(calls, ['cancelAll', 'closeAll']);
  const s = side.conn.prepare('SELECT halted, kill_pending FROM bot_state').get();
  assert.equal(s.halted, 'Tony pressed the kill switch'); assert.equal(s.kill_pending, 0, 'flat, so the latch clears');
  assert.equal(main.conn.prepare('SELECT halted FROM bot_state').get().halted, null, 'paper keeps trading');
});

test('Helios\'s kill switch stops both books when Live (mock) is set up', async (t) => {
  const { killBoth } = await import('../workers3/quant-bot/worker.js');
  const main = d1(t), side = d1(t), paperCalls = [], liveCalls = [];
  const env = { DB: main.DB, LIVE_DB: side.DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' };
  const res = await killBoth(env, { confirm: true }, { broker: flatBroker(paperCalls), live: { broker: flatBroker(liveCalls) } });
  const body = await res.json();
  assert.equal(res.status, 200); assert.equal(body.ok, true); assert.equal(body.live.ok, true);
  assert.deepEqual([paperCalls.length, liveCalls.length], [2, 2]);
  for (const b of [main, side]) assert.equal(b.conn.prepare('SELECT halted FROM bot_state').get().halted, 'Tony pressed the kill switch');
  const only = await killBoth({ DB: d1(t).DB }, { confirm: true }, { broker: flatBroker([]) });
  assert.equal((await only.json()).live, undefined, 'no live book: paper\'s answer alone');
});

// ---- L3: Go live (mock), back to paper, resume ----

const routes = import('../workers3/quant-bot/lib/live-routes.js');
const READY = { ready: true, score: 100 };
const S = (o = {}) => ({ id: 'trend-ma-pullback', version: 1, name: 'Trend pullback', stage: 'active', style: 'swing', readiness: READY, ...o });

test('any desk may go to Live (mock) once active and ready; a Scanner lane on its paper trial alone', async () => {
  const { notReady } = await routes;
  assert.equal(notReady(S()), null);
  assert.match(notReady(S({ stage: 'paper' })), /is on paper: only an active strategy can go to Live \(mock\)/);
  for (const style of ['day', 'swing', 'invest', 'scalp']) assert.equal(notReady(S({ style })), null, style);
  assert.match(notReady(S({ style: 'day' }), ['swing']), /is a day strategy: Live \(mock\) takes swing only/);
  assert.equal(notReady(S({ id: 'scanner-go-day', source: 'scanner', style: 'day', readiness: null })), null, 'a Scanner lane that passed its trial');
  assert.match(notReady(S({ id: 'scanner-go-day', source: 'scanner', stage: 'paper', readiness: null })), /is on paper/);
  assert.match(notReady(S({ readiness: { ready: false, score: 80 } })), /has not passed its readiness checklist/);
  assert.match(notReady(S({ readiness: null })), /readiness/);
  assert.equal(notReady(null), 'There is no such strategy');
});

function liveEnvOf(t) {
  const main = d1(t), side = d1(t);
  return { main, side, env: { DB: main.DB, LIVE_DB: side.DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' } };
}
const body = (o = {}) => ({ strategy: 'trend-ma-pullback', version: 1, confirm: true, by: 'tony', ...o });
const read = async (r) => ({ status: r.status, ...(await r.json()) });

test('Go live (mock): Tony only, confirmed, set up, ready; starts at a quarter; writes the book\'s settings once', async (t) => {
  const { postEnroll } = await routes;
  const { readSettings } = await import('../workers3/quant-bot/lib/state.js');
  const { main, side, env } = liveEnvOf(t);
  const strategies = [S(), S({ id: 'rsi-day', style: 'day', readiness: { ready: false, score: 60 } })];
  assert.equal((await read(await postEnroll(env, body({ confirm: false }), { strategies }))).status, 400);
  assert.equal((await read(await postEnroll(env, body({ by: 'iris' }), { strategies }))).status, 403);
  assert.equal((await read(await postEnroll(env, body({ by: undefined }), { strategies }))).status, 403);
  assert.equal((await read(await postEnroll({ DB: main.DB }, body(), { strategies }))).status, 409);
  assert.match((await read(await postEnroll(env, body({ strategy: 'rsi-day' }), { strategies }))).error, /has not passed its readiness checklist/, 'any desk, but never before its checklist');
  assert.match((await read(await postEnroll(env, body({ version: 2 }), { strategies }))).error, /no such strategy/);
  const ok = await read(await postEnroll(env, body(), { strategies, now: 1000 }));
  assert.equal(ok.status, 200); assert.equal(ok.step, 0.25);
  assert.equal(ok.said, 'Tony sent Trend pullback v1 to Live (mock) at a quarter of its size');
  assert.deepEqual(side.conn.prepare('SELECT strategy, status, step, author FROM live_enroll').all().map((r) => ({ ...r })), [{ strategy: 'trend-ma-pullback', status: 'live', step: 0.25, author: 'tony' }]);
  const set = (await readSettings(side.DB)).settings;
  assert.equal(set.mode, 'paper'); assert.equal(set.limits.book, 5000); assert.equal(set.limits.shortsAllowed, true);
  assert.match((await read(await postEnroll(env, body(), { strategies }))).error, /already on Live \(mock\)/);
  assert.equal(side.conn.prepare('SELECT COUNT(*) n FROM bot_settings').get().n, 1, 'the settings row is written once');
  assert.equal(main.conn.prepare('SELECT COUNT(*) n FROM bot_settings').get().n, 0, 'paper\'s settings untouched');
  assert.equal(side.conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE kind = 'stage'").get().n, 1);
});

test('back to paper and Go live again; a stopped book refuses Go live until resumed, and resumes only when flat', async (t) => {
  const { postEnroll, postDemote, postResume } = await routes;
  const { side, env } = liveEnvOf(t);
  const strategies = [S()];
  await postEnroll(env, body(), { strategies, now: 1 });
  assert.equal((await read(await postDemote(env, { ...body(), confirm: false }))).status, 400);
  const d = await read(await postDemote(env, body(), { now: 2 }));
  assert.equal(d.status, 200); assert.match(d.said, /back to paper; its open Live \(mock\) positions keep their stops and exits/);
  assert.equal((await read(await postDemote(env, body()))).status, 404, 'not on Live (mock) any more');
  side.conn.prepare("UPDATE live_enroll SET step = 1").run();
  assert.equal((await read(await postEnroll(env, body(), { strategies, now: 3 }))).step, 0.25, 'back on Live (mock): from a quarter again');
  side.conn.exec("UPDATE bot_state SET halted = 'Tony pressed the kill switch', kill_pending = 1");
  assert.match((await read(await postEnroll(env, body({ strategy: 'x-y' }), { strategies }))).error, /stopped by its kill switch/);
  assert.match((await read(await postResume(env, { confirm: true }))).error, /has not finished closing/);
  side.conn.exec('UPDATE bot_state SET kill_pending = 0');
  assert.equal((await read(await postResume(env, { confirm: true }))).status, 200);
  assert.equal(side.conn.prepare('SELECT halted FROM bot_state').get().halted, null);
  assert.equal((await read(await postResume(env, { confirm: true }))).status, 409, 'not stopped');
});

test('GET /live: not set up shows the caps and the Ready list; set up adds the book, the week and the journal', async (t) => {
  const { getLiveBook, postEnroll } = await routes;
  const { main, side, env } = liveEnvOf(t);
  const strategies = [S(), S({ id: 'rs-momentum-swing', name: 'RS momentum' }), S({ id: 'p', stage: 'paper' })];
  const off = await read(await getLiveBook({ DB: main.DB }, { strategies }));
  assert.equal(off.configured, false); assert.equal(off.label, 'Live (mock)'); assert.equal(off.caps.book, 5000);
  assert.deepEqual(off.ready.map((s) => s.id), ['trend-ma-pullback', 'rs-momentum-swing']);
  await postEnroll(env, body(), { strategies, now: Date.parse('2026-12-14T15:00:00Z') });
  const on = await read(await getLiveBook(env, { strategies, now: Date.parse('2026-12-14T15:00:00Z') }));
  assert.equal(on.configured, true); assert.equal(on.host, 'paper'); assert.equal(on.mode, 'paper');
  assert.deepEqual(on.ready.map((s) => s.id), ['rs-momentum-swing'], 'an enrolled strategy leaves the Ready list');
  assert.deepEqual(on.enrolled.map((r) => [r.strategy, r.status, r.step]), [['trend-ma-pullback', 'live', 0.25]]);
  assert.equal(on.events[0].kind, 'stage'); assert.equal(on.week, null);
  assert.equal(on.review, null, 'no review yet');
  side.conn.prepare('INSERT INTO live_review (day, at, body) VALUES (?, ?, ?)').run('2026-12-14', 9, JSON.stringify({ strategies: [{ strategy: 'trend-ma-pullback', drift: 0.1 }] }));
  const rv = (await read(await getLiveBook(env, { strategies }))).review;
  assert.equal(rv.day, '2026-12-14'); assert.equal(rv.strategies[0].drift, 0.1);
});

test('GET /live reads the Ready list from the real lifecycle (an empty book today: nothing ready)', async (t) => {
  const { getLiveBook } = await routes;
  const { main } = liveEnvOf(t);
  const r = await read(await getLiveBook({ DB: main.DB }));
  assert.equal(r.ok, true); assert.ok(Array.isArray(r.ready));
  // A Scanner lane that passed its trial shows up from the real lifecycle row.
  main.conn.prepare("UPDATE strategies SET stage = 'active' WHERE id = 'scanner-go-day'").run();
  const g = await read(await getLiveBook({ DB: main.DB }));
  assert.deepEqual(g.ready.map((s) => [s.id, s.style, s.score]), [['scanner-go-day', 'day', null]]);
});

// ---- L4 + L5: the ramp, drift and the auto-demote; the alerts ----

const review = import('../workers3/quant-bot/lib/live-review.js');
const DAYMS = 86_400_000;
/** One closed (or held) long trade in a book: entry 100, stop 98 (1 R = $2 a share), out at 100 + 2R. */
function trade(conn, id, { requested, r = null, qty = 2, status = 'closed', strategy = 'trend-ma-pullback', version = 1 }) {
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,stop0,bar_time,requested,opened,status,why,spec) VALUES (?,?,?,?,'long','swing',?,100,98,98,?,?,?,?,'w','{}')")
    .run(id, 'AMD', strategy, version, qty, requested - 60000, requested, requested + 1000, status);
  conn.prepare("INSERT INTO bot_fills (id, client_id, ts, qty, price, side) VALUES (?, ?, ?, ?, 100, 'buy')").run(id + '-in', id, requested + 1000, qty);
  if (r != null) conn.prepare("INSERT INTO bot_fills (id, client_id, ts, qty, price, side) VALUES (?, ?, ?, ?, ?, 'sell')").run(id + '-out', id, requested + 2 * DAYMS, qty, 100 + 2 * r);
}

test('the decision: demote on missed entries or drift, step up after a week of keeping up, never past 100%', async () => {
  const { decide, REVIEW } = await review;
  const row = { strategy: 's', version: 1, step: 0.25, enrolled: 0, stepped: 0 };
  const ok = { paper: 6, live: 6, missed: 0, pairs: 5, drift: 0.05, sessions: 3, pending: 0 };
  assert.equal(decide(row, { ...ok, missed: 1 }, ok, DAYMS).decision, 'hold', '1 of 6 missed is inside 30%');
  const m = decide(row, { ...ok, paper: 6, missed: 2 }, ok, DAYMS);
  assert.ok(2 / 6 > REVIEW.missedMax);
  assert.equal(m.decision, 'demote'); assert.equal(m.why, 'Live (mock): s v1 missed 2 of the 6 entries paper took, so it went back to paper');
  assert.equal(decide(row, { ...ok, paper: 3, missed: 2 }, ok, DAYMS).decision, 'hold', 'not judged under 4 paper entries');
  const d = decide(row, { ...ok, drift: -0.4 }, ok, DAYMS);
  assert.equal(d.decision, 'demote'); assert.match(d.why, /made 0\.40 R a trade less than its paper twin over 5 trades/);
  assert.equal(decide(row, { ...ok, pairs: 4, drift: -0.9 }, ok, DAYMS).decision, 'hold', 'drift needs 5 shared trades');
  assert.equal(decide(row, ok, ok, 6 * DAYMS).decision, 'hold', 'not before a week');
  const s = decide(row, ok, ok, 7 * DAYMS);
  assert.equal(s.decision, 'step'); assert.equal(s.step, 0.5); assert.match(s.why, /trades 50% of its size now \(from 25%\)/);
  assert.equal(decide({ ...row, step: 0.5 }, ok, ok, 7 * DAYMS).step, 1);
  assert.equal(decide({ ...row, step: 1 }, ok, ok, 70 * DAYMS).decision, 'hold', 'nothing past 100%');
  assert.equal(decide(row, ok, { ...ok, pairs: 2 }, 7 * DAYMS).decision, 'hold', '3 shared trades on the step');
  assert.equal(decide(row, ok, { ...ok, drift: -0.2 }, 7 * DAYMS).decision, 'hold', 'within a tenth of an R');
  // Audit 2026-12-22 finding 14: tracking alone is not evidence. Shared trades from one or two sessions, or a twin that took a
  // small share of paper's entries (here 3 of 100, the other 97 explained), never steps up; nor does a pending trade (finding 1).
  assert.equal(decide(row, ok, { ...ok, sessions: 2 }, 7 * DAYMS).decision, 'hold', 'shared trades on 3 different days');
  assert.equal(decide(row, ok, { ...ok, paper: 100, live: 3, pairs: 3, drift: 0 }, 7 * DAYMS).decision, 'hold', '3 of 100 is not coverage');
  const p = decide(row, { ...ok, pending: 1 }, ok, 7 * DAYMS);
  assert.equal(p.decision, 'hold'); assert.match(p.why, /still waiting on fills/);
});

test('the twin: an entry live skipped for a stated reason is not missed', async () => {
  const { twinOf } = await review;
  const P = new Map([['a', { closed: true, r: 1 }], ['b', { closed: true, r: -1 }], ['c', { closed: false, r: null }]]);
  const L = new Map([['a', { closed: true, r: 0.8 }]]);
  const L2 = new Map([['a', { closed: true, r: 0.8, day: '2026-12-01' }]]);
  assert.deepEqual({ ...twinOf(P, L2, new Set(['b'])), missedIds: undefined }, { paper: 3, live: 1, missed: 1, missedIds: undefined, pairs: 1, pending: 0, sessions: 1, explained: 1, coverage: 0.33, drift: -0.2, liveR: 0.8, paperR: 1 });
  assert.equal(twinOf(P, new Map([['a', { closed: false, r: null, pending: true }]])).pending, 1, 'a trade waiting on fills is counted, never paired');
});

test('the daily review steps a strategy that kept up, once a day, and journals it in the live book', async (t) => {
  const { liveReviewTick } = await review;
  const { main, side, env } = liveEnvOf(t);
  const t0 = Date.parse('2026-12-01T15:00:00Z');
  side.conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,stepped,updated) VALUES ('trend-ma-pullback',1,'live',0.25,?,'tony',?,?)").run(t0, t0, t0);
  // One trade a day (audit 2026-12-22 finding 14: shared trades on 3 different days before a step).
  for (let i = 0; i < 4; i++) { trade(main.conn, 'nc-' + i, { requested: t0 + i * DAYMS, r: 1 }); trade(side.conn, 'nc-' + i, { requested: t0 + i * DAYMS + 5000, r: 0.95, qty: 1 }); }
  const before = Date.parse('2026-12-09T20:00:00Z'), after = Date.parse('2026-12-09T21:15:00Z');   // 3:00 PM and 4:15 PM New York
  assert.equal(await liveReviewTick(env, before), undefined, 'not before 4:10 PM');
  assert.equal(await liveReviewTick({ DB: main.DB, LIVE_DB: side.DB }, after), undefined, 'not set up: nothing read');
  assert.equal(await liveReviewTick(env, after), null);
  const row = side.conn.prepare('SELECT step, stepped FROM live_enroll').get();
  assert.equal(row.step, 0.5); assert.equal(row.stepped, after);
  const body = JSON.parse(side.conn.prepare('SELECT body FROM live_review').get().body).strategies[0];
  assert.deepEqual([body.paper, body.live, body.missed, body.pairs, body.drift, body.decision], [4, 4, 0, 4, -0.05, 'step']);
  assert.equal(await liveReviewTick(env, after + 60000), undefined, 'once a day');
  assert.equal(side.conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE event_key LIKE 'live-step-%'").get().n, 1);
  assert.equal(main.conn.prepare('SELECT COUNT(*) n FROM bot_events').get().n, 0, 'paper\'s journal untouched');
});

test('the daily review demotes a strategy that drifts from its paper twin, and one that misses entries', async (t) => {
  const { liveReviewTick } = await review;
  const { main, side, env } = liveEnvOf(t);
  const t0 = Date.parse('2026-12-01T15:00:00Z');
  side.conn.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,stepped,updated) VALUES ('trend-ma-pullback',1,'live',0.25,?,'tony',?,?), ('rs-momentum-swing',1,'live',0.25,?,'tony',?,?)").run(t0, t0, t0, t0, t0, t0);
  for (let i = 0; i < 5; i++) { trade(main.conn, 'nc-d' + i, { requested: t0 + i * 3600e3, r: 1 }); trade(side.conn, 'nc-d' + i, { requested: t0 + i * 3600e3, r: 0.5 }); }
  for (let i = 0; i < 4; i++) trade(main.conn, 'nc-m' + i, { requested: t0 + i * 3600e3, r: 1, strategy: 'rs-momentum-swing' });
  trade(side.conn, 'nc-m0', { requested: t0, r: 1, strategy: 'rs-momentum-swing' });
  side.conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, strategy, version, why) VALUES ('skip-nc-m1', ?, '2026-12-01', 'skip', 'rs-momentum-swing', 1, 'over the $1000 per-position cap')").run(t0 + 3600e3);
  assert.equal(await liveReviewTick(env, Date.parse('2026-12-03T21:15:00Z')), null);
  const st = Object.fromEntries(side.conn.prepare('SELECT strategy, status, why FROM live_enroll').all().map((r) => [r.strategy, r]));
  assert.equal(st['trend-ma-pullback'].status, 'demoted'); assert.match(st['trend-ma-pullback'].why, /0\.50 R a trade less than its paper twin over 5 trades/);
  assert.equal(st['rs-momentum-swing'].status, 'demoted', '2 of 4 missed (the third was skipped for a stated cap, so explained)');
  assert.match(st['rs-momentum-swing'].why, /missed 2 of the 4 entries paper took/);
  assert.equal(side.conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE event_key LIKE 'live-auto-%'").get().n, 2);
});

test('the alerts: Live (mock) journal rows reach quant-api under their own keys, with their own cursor', async (t) => {
  const { liveItem, flushOutbox } = await import('../workers3/quant-bot/lib/outbox.js');
  assert.deepEqual(liveItem({ id: 7, event_key: 'live-auto-s-1-5', kind: 'stage', strategy: 's', ts: 5, why: 'drift' }),
    { key: 'live:7', type: 'guards', ts: 5, title: 'Helios Live (mock): s back to paper (drift)', body: 'drift', route: 'cortex:live' });
  assert.equal(liveItem({ id: 8, event_key: 'live-step-s-1-5', kind: 'stage', strategy: 's', ts: 5, why: 'w' }).title, 'Helios Live (mock): s size stepped up');
  assert.equal(liveItem({ id: 9, event_key: 'live-enroll-s-1-5', kind: 'stage', strategy: 's', ts: 5, why: 'w' }).type, 'changes');
  assert.equal(liveItem({ id: 10, event_key: 'kill-x', kind: 'guard', ts: 5, why: 'w' }).title, 'Helios Live (mock): kill switch pressed');
  const buy = liveItem({ id: 11, event_key: 'entry-x', kind: 'entry', side: 'long', qty: 2, symbol: 'AMD', price: 101.5, ts: Date.parse('2026-12-14T15:00:00Z'), why: 'w' });
  assert.equal(buy.title, 'Helios Live (mock): Buy 2 AMD at 101.50'); assert.equal(buy.key, 'live:11'); assert.equal(buy.route, 'cortex:live');
  assert.equal(liveItem({ id: 12, event_key: 'skip-x', kind: 'skip', ts: 5, why: 'w' }), null);

  const { main, side } = liveEnvOf(t);
  const sent = [];
  const env = { DB: main.DB, LIVE_DB: side.DB, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's', CORTEX_SECRET: 'x', QUANT_API_URL: 'https://q.example' };
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body).items); return new Response(JSON.stringify({ fired: [] }), { status: 200 }); };
  const at = Date.parse('2026-12-14T15:00:00Z');
  assert.deepEqual(await flushOutbox(env, at, { fetchFn }), { learned: true });   // paper's cursor learns
  await flushOutbox(env, at + 1, { fetchFn });                                    // the live cursor learns
  side.conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, strategy, why) VALUES ('live-enroll-s-1-9', ?, '2026-12-14', 'stage', 's', 'Tony sent s v1 to Live (mock)')").run(at);
  const r = await flushOutbox(env, at + 2, { fetchFn });
  assert.equal(r.items, 1); assert.equal(sent.at(-1)[0].title, 'Helios Live (mock): s went to Live (mock)');
  assert.deepEqual(await flushOutbox(env, at + 3, { fetchFn }), { sent: 0, items: 0 }, 'nothing new: no request');
  assert.equal(sent.length, 1);
});

// Audit 2026-12-14 (Claude): gaps found after Batch 13.
test('audit: the live broker refuses keys whose account number does not start with PA', async () => {
  const { liveBroker } = await live;
  const env = { LIVE_DB: {}, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' };
  const answer = (n) => async () => new Response(JSON.stringify({ equity: '5000', account_number: n }), { status: 200 });
  assert.equal((await liveBroker(env, null, answer('PA3XYZ')).account()).account_number, 'PA3XYZ');
  await assert.rejects(liveBroker(env, null, answer('3XYZ12')).account(), /not for a paper account/);
});

test('audit: no Go live (mock) in a week the weekly loss limit already hit', async (t) => {
  const { postEnroll } = await routes;
  const { weekOf } = await import('../workers3/quant-bot/lib/live-guard.js');
  const { side, env } = liveEnvOf(t);
  const now = Date.UTC(2026, 11, 16, 15);
  side.conn.prepare('INSERT INTO live_week (week, equity, at, hit) VALUES (?, 5000, ?, ?)').run(weekOf(now), now - 1, now - 1);
  const r = await read(await postEnroll(env, body(), { strategies: [S()], now }));
  assert.equal(r.status, 409); assert.match(r.error, /weekly limit/);
  assert.equal(side.conn.prepare('SELECT COUNT(*) n FROM live_enroll').get().n, 0);
});

test('audit: an entry the live book holds back for a book-wide reason is a stated skip, not a miss', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { main, side, at } = await books(t);
  const broker = { account, positions: async () => [], orders: async () => [], fills: async () => [], submit: async () => assert.fail('nothing to send') };
  const p = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 20, stop: 18, target: 24, style: 'swing', side: 'long', barTime: at - 60000, why: 'fixture', maxPositions: 6, step: 0.25 };
  const input = { now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-swing', version: 1, stage: 'active', spec: { id: 'amd-swing', horizon: 'swing' } }], outcomes: [p], exits: [], dataError: null };
  await paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), input, broker, () => at + 2 * 60000);   // the minute has passed
  assert.deepEqual(side.conn.prepare("SELECT event_key, why FROM bot_events WHERE kind = 'skip'").all().map((r) => ({ ...r })),
    [{ event_key: 'skip-nc-amd-swing-1-AMD-' + p.barTime, why: 'The minute had passed before Live (mock) could place it' }]);
  // Paper's own outcomes carry no step: paper writes nothing for the same late minute.
  await paperCycle({ DB: main.DB }, { ...input, outcomes: [{ ...p, step: undefined }] }, broker, () => at + 2 * 60000).catch(() => null);
  assert.equal(main.conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE kind = 'skip'").get().n, 0);
});

test('audit: Helios\'s kill switch still stops Live (mock) when paper\'s kill throws', async (t) => {
  const { killBoth } = await import('../workers3/quant-bot/worker.js');
  const { side, env } = liveEnvOf(t);
  const out = await killBoth({ ...env, DB: { prepare: () => { throw new Error('paper D1 down'); }, batch: async () => { throw new Error('paper D1 down'); } } },
    { confirm: true }, { live: { broker: { cancelAll: async () => ({}), positions: async () => [], orders: async () => [], closeAll: async () => [], account } } }).catch((e) => e);
  assert.ok(!(out instanceof Error), 'killBoth answers: ' + (out && out.message));
  assert.ok(side.conn.prepare('SELECT halted FROM bot_state WHERE id = 1').get().halted, 'the live book is halted');
});

test('GET /live/trades and /live/today: the live book alone, in the paper journal\'s shape; empty until it is set up', async (t) => {
  const { getLiveTrades, getLiveToday } = await routes;
  const { main, side, env } = liveEnvOf(t);
  const at = Date.parse('2026-12-14T15:00:00Z'), url = (p) => new URL('https://x' + p);
  trade(main.conn, 'paper-only', { requested: at, r: 1 });
  trade(side.conn, 'live-a', { requested: at, r: 2 });
  trade(side.conn, 'live-b', { requested: at + 60000, status: 'held' });
  const r = await read(await getLiveTrades(env, url('/live/trades?days=365&journal=1')));
  assert.deepEqual(r.trades.map((x) => [x.id, x.status]).sort(), [['live-a', 'closed'], ['live-b', 'held']], 'never a paper trade');
  assert.ok(r.trades.every((x) => x.fills.length && x.target === null)); assert.ok(Array.isArray(r.status.positions));
  side.conn.prepare("INSERT INTO bot_events (event_key, day, ts, kind, symbol, why) VALUES ('e1','2026-12-14',?,'entry','AMD','in')").run(at);
  const req = (tag) => new Request('https://x/live/today', { headers: tag ? { 'if-none-match': tag } : {} });
  const day = await getLiveToday(req(), env, url('/live/today?day=2026-12-14'));
  assert.deepEqual((await day.clone().json()).events.map((e) => e.sym), ['AMD']);
  assert.equal((await getLiveToday(req(day.headers.get('etag')), env, url('/live/today?day=2026-12-14'))).status, 304);
  assert.deepEqual((await read(await getLiveTrades({ DB: main.DB }, url('/live/trades')))).trades, []);
  assert.deepEqual((await read(await getLiveToday(req(), { DB: main.DB }, url('/live/today')))).events, []);
});

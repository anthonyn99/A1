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

test('the real-money host needs BOTH LIVE_REAL=yes and the typed confirmation; nothing else reaches it', async () => {
  const { liveHost, ALPACA_REAL, REAL_PHRASE } = await live;
  const { ALPACA_PAPER } = await import('../workers3/quant-bot/lib/alpaca.js');
  assert.equal(liveHost({}), ALPACA_PAPER);
  assert.equal(liveHost({ LIVE_REAL: 'yes' }, {}), ALPACA_PAPER);
  assert.equal(liveHost({ LIVE_REAL: 'yes' }, { real: { confirm: 'trade real' } }), ALPACA_PAPER);
  assert.equal(liveHost({ LIVE_REAL: 'true' }, { real: { confirm: REAL_PHRASE } }), ALPACA_PAPER);
  assert.equal(liveHost({}, { real: { confirm: REAL_PHRASE } }), ALPACA_PAPER);
  assert.equal(liveHost({ LIVE_REAL: 'yes' }, { real: { confirm: REAL_PHRASE } }), ALPACA_REAL);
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

test('the live share of a tick: only enrolled Swing versions, each with its step; exits pass whole', async () => {
  const { liveInput, liveOn, unionHeld } = await live;
  const rows = [{ id: 'swing-a', spec: { horizon: 'swing' } }, { id: 'day-b', spec: { horizon: 'day' } }, { id: 'swing-c', spec: { horizon: 'swing' } }];
  const input = { now: 1, rows, exits: [{ id: 'nc-x', why: 'stop' }], trails: [{ id: 'nc-y' }], scales: [],
    outcomes: [
      { strategy: 'swing-a', version: 2, symbol: 'AMD' },              // enrolled, step 0.25
      { strategy: 'swing-a', version: 1, symbol: 'AMD' },              // an older version: not enrolled
      { strategy: 'day-b', version: 1, symbol: 'TSLA' },               // enrolled but Day: Swing only
      { strategy: 'swing-c', version: 1, symbol: 'NVDA' },             // not enrolled
      { strategy: 'swing-a', version: 2, symbol: 'MU', skip: 'no' },   // a skip is paper's to journal
    ] };
  const out = liveInput(input, [{ strategy: 'swing-a', version: 2, step: 0.25 }, { strategy: 'day-b', version: 1, step: 1 }]);
  assert.deepEqual(out.outcomes, [{ strategy: 'swing-a', version: 2, symbol: 'AMD', step: 0.25 }]);
  assert.equal(out.exits, input.exits); assert.equal(out.trails, input.trails);
  assert.deepEqual(input.outcomes.length, 5, 'the paper input is not changed');
  assert.equal(liveInput(input, [{ strategy: 'day-b', version: 1, step: 1 }], ['swing', 'day']).outcomes[0].symbol, 'TSLA', 'another desk only by setting');
  assert.equal(liveOn(null), false); assert.equal(liveOn({ enrolled: [], intents: [] }), false);
  assert.equal(liveOn({ enrolled: [{}], intents: [] }), true); assert.equal(liveOn({ enrolled: [], intents: [{}] }), true, 'a held position keeps it running');
  assert.deepEqual(unionHeld([{ client_id: 'a', b: 'paper' }], [{ client_id: 'a', b: 'live' }, { client_id: 'z' }]).map((r) => r.client_id + (r.b || '')), ['apaper', 'z']);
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
  assert.deepEqual(await paperCycle(env, { ...base, outcomes: [{ ...p, step: 1 }] }, broker, () => at), { checked: true });
  const full = Number(submitted[0].qty);
  assert.ok(full >= 4, 'a full-size entry on the $5,000 book (' + full + ' shares)');
  assert.equal(side.conn.prepare('SELECT COUNT(*) n FROM bot_order_intents').get().n, 1, 'the order is in the live book');
  assert.equal(main.conn.prepare('SELECT COUNT(*) n FROM bot_order_intents').get().n, 0, 'and not in paper\'s');
  // A second signal at a quarter step: the same limits, a quarter of the shares (rounded down).
  const q = { ...p, symbol: 'AMD', barTime: at - 30000, step: 0.25 };
  side.conn.exec('DELETE FROM bot_order_intents');
  submitted.length = 0;
  await paperCycle(env, { ...base, outcomes: [q] }, broker, () => at);
  assert.equal(Number(submitted[0].qty), Math.floor(full * 0.25));
  assert.equal(submitted[0].client_order_id, 'nc-amd-swing-1-AMD-' + q.barTime, 'the same id paper would give it');
});

test('a step that rounds to no shares is journaled as a skip in the live book, nothing sent', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { main, side, at } = await books(t);
  const broker = { account, positions: async () => [], orders: async () => [], fills: async () => [], submit: async () => assert.fail('nothing to send') };
  const p = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 100, stop: 95, target: 110, style: 'swing', side: 'long', barTime: at - 60000, why: 'fixture', maxPositions: 6, step: 0.25 };
  await paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), { now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-swing', version: 1, stage: 'active', spec: { id: 'amd-swing', horizon: 'swing' } }], outcomes: [p], exits: [], dataError: null }, broker, () => at);
  const why = side.conn.prepare("SELECT why FROM bot_events WHERE kind = 'skip'").all().map((r) => r.why);
  assert.deepEqual(why, ['At its Live (mock) step the size rounds down to no shares']);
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
  assert.equal(L.shortsAllowed, false); assert.equal(L.stopRequired, true);
  assert.deepEqual(L.styleShare, { day: 0, swing: 1, invest: 0, scalp: 0 });
  assert.equal((await readSettings(DB)).settings.limits.maxDeployed, 40000, 'a book without a ceiling reads what it stored');
  // A tighter row stays tighter.
  conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (2, 2, ?, ?, ?)').run('tony', 'tighter', JSON.stringify({ ...DEFAULTS, mode: 'paper', limits: { ...LIVE_CAPS, maxPositions: 2, riskMaxPct: 0.3 } }));
  const T = (await readSettings(cappedDb(DB))).settings.limits;
  assert.equal(T.maxPositions, 2); assert.equal(T.riskMaxPct, 0.3);
  assert.equal((await readSettings(cappedDb(d1(t).DB))).settings.limits.book, 5000, 'no row: the caps, mode off');
});

test('a short never opens in the live book (no shorts under its caps)', async (t) => {
  const { liveEnv } = await live;
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { main, side, at } = await books(t);
  const broker = { account, positions: async () => [], orders: async () => [], fills: async () => [], asset: async () => ({ shortable: true, easy_to_borrow: true, tradable: true }), submit: async () => assert.fail('no short') };
  const p = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 20, stop: 22, target: 16, style: 'swing', side: 'short', barTime: at - 60000, why: 'fixture', maxPositions: 6 };
  await paperCycle(liveEnv({ DB: main.DB, LIVE_DB: side.DB }), { now: at, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-swing', version: 1, stage: 'active', spec: { id: 'amd-swing', horizon: 'swing' } }], outcomes: [p], exits: [], dataError: null }, broker, () => at);
  assert.equal(side.conn.prepare("SELECT COUNT(*) n FROM bot_events WHERE kind = 'skip'").get().n, 1);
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
  snap(5000); assert.deepEqual(await weeklyGuard(DB, mon), { week: '2026-12-14', pnl: 0, hit: false });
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

test('only an active Swing strategy whose readiness passes may go to Live (mock), in words', async () => {
  const { notReady } = await routes;
  assert.equal(notReady(S()), null);
  assert.match(notReady(S({ stage: 'paper' })), /is on paper: only an active strategy can go to Live \(mock\)/);
  assert.match(notReady(S({ style: 'day' })), /is a day strategy: Live \(mock\) takes swing only/);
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
  const strategies = [S(), S({ id: 'rsi-day', style: 'day' })];
  assert.equal((await read(await postEnroll(env, body({ confirm: false }), { strategies }))).status, 400);
  assert.equal((await read(await postEnroll(env, body({ by: 'iris' }), { strategies }))).status, 403);
  assert.equal((await read(await postEnroll(env, body({ by: undefined }), { strategies }))).status, 403);
  assert.equal((await read(await postEnroll({ DB: main.DB }, body(), { strategies }))).status, 409);
  assert.match((await read(await postEnroll(env, body({ strategy: 'rsi-day' }), { strategies }))).error, /day strategy/);
  assert.match((await read(await postEnroll(env, body({ version: 2 }), { strategies }))).error, /no such strategy/);
  const ok = await read(await postEnroll(env, body(), { strategies, now: 1000 }));
  assert.equal(ok.status, 200); assert.equal(ok.step, 0.25);
  assert.equal(ok.said, 'Tony sent Trend pullback v1 to Live (mock) at a quarter of its size');
  assert.deepEqual(side.conn.prepare('SELECT strategy, status, step, author FROM live_enroll').all().map((r) => ({ ...r })), [{ strategy: 'trend-ma-pullback', status: 'live', step: 0.25, author: 'tony' }]);
  const set = (await readSettings(side.DB)).settings;
  assert.equal(set.mode, 'paper'); assert.equal(set.limits.book, 5000); assert.equal(set.limits.shortsAllowed, false);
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
});

test('GET /live reads the Ready list from the real lifecycle (an empty book today: nothing ready)', async (t) => {
  const { getLiveBook } = await routes;
  const { main } = liveEnvOf(t);
  const r = await read(await getLiveBook({ DB: main.DB }));
  assert.equal(r.ok, true); assert.ok(Array.isArray(r.ready));
  assert.ok(r.ready.every((s) => s.style === 'swing'), 'only Swing could be listed');
});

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
  assert.equal(env.DB, side.DB); assert.equal(env.CONTEXT_DB, main.DB);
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

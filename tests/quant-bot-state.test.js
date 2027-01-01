// Helios N4 authenticated control and journal routes against a SQLite D1 stand-in.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const worker = import('../workers3/quant-bot/worker.js');
const state = import('../workers3/quant-bot/lib/state.js');
const key = 'orca_sk_fixture_n4_state';
const now = Date.parse('2026-11-27T17:00:00Z');

async function fixture(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of ['0001_lab.sql', '0002_bot_state.sql', '0002_bot_state.sql', '0003_market_context.sql', '0004_kill_latch.sql', '0005_order_intents.sql', '0006_lifecycle.sql', '0007_session_slots.sql', '0016_trail.sql', '0027_forecast.sql']) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  function bind(sql, ...args) {
    const query = conn.prepare(sql);
    return {
      bind: (...values) => bind(sql, ...values),
      first: async () => query.get(...args),
      all: async () => ({ results: query.all(...args) }),
      run: async () => ({ meta: query.run(...args) }),
    };
  }
  const DB = {
    prepare: bind,
    batch: async (statements) => {
      conn.exec('BEGIN');
      try {
        const pending = statements.map((statement) => statement.run());
        const result = await Promise.all(pending);
        conn.exec('COMMIT');
        return result;
      } catch (e) {
        conn.exec('ROLLBACK');
        throw e;
      }
    },
  };
  const { default: app, sha256Hex } = await worker;
  const env = { DB, ALLOWED_KEYS: await sha256Hex(key) };
  const request = (p, { secret = key, method = 'GET', body, headers = {} } = {}) =>
    app.fetch(new Request('https://example.com' + p, { method, headers: { ...headers, authorization: 'Bearer ' + secret }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { conn, DB, request };
}

test('requires Tony’s key on worker routes and defaults to off (no shadow mode since 2026-12-03)', async (t) => {
  const { request } = await fixture(t);
  for (const p of ['/settings', '/state', '/today?day=2026-11-27', '/brief/2026-11-27']) {
    assert.equal((await request(p, { secret: 'no' })).status, 401);
  }
  const settings = await (await request('/settings')).json();
  assert.equal(settings.version, 0);
  assert.equal(settings.settings.mode, 'off');
  assert.equal(settings.settings.limits.maxDeployed, 3000);
  assert.equal((await (await request('/state')).json()).shadowSessions, undefined);
  assert.equal((await (await request('/brief/2026-11-27')).json()).brief, null);
});

test('Trading reads the dedicated paper account with nested orders, and caches only after authorization', async (t) => {
  const { DB, conn } = await fixture(t);
  const { default: app, sha256Hex } = await worker;
  const { mock } = t;
  const entries = new Map(), expiry = [];
  mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(new URL(url).origin, 'https://paper-api.alpaca.markets');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.headers['APCA-API-KEY-ID'], 'paper-fixture');
    const bodies = {
      '/v2/account': { equity: '100045', last_equity: '100015', cash: '99500', buying_power: '90000' },
      '/v2/positions': [{ symbol: 'NVDA', side: 'long', qty: '4', avg_entry_price: '130', current_price: '135', market_value: '540', unrealized_pl: '20', unrealized_plpc: '0.038', unrealized_intraday_pl: '10' }],
      '/v2/orders?status=open&nested=true&limit=500': [{ id: 'group', symbol: 'NVDA', side: 'buy', status: 'filled', legs: [{ id: 'stop', type: 'stop', stop_price: '120', side: 'sell', status: 'new' }] },
        { id: 'entry', symbol: 'AMD', side: 'buy', type: 'limit', limit_price: '100', qty: '6', filled_qty: '0', status: 'new' }],
    };
    const route = new URL(url);
    assert.ok(Object.hasOwn(bodies, route.pathname + route.search));
    return Response.json(bodies[route.pathname + route.search]);
  });
  const priorCache = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  t.after(() => { if (priorCache) Object.defineProperty(globalThis, 'caches', priorCache); else delete globalThis.caches; });
  globalThis.caches = { default: {
    async match(req) { return entries.get(req.url)?.clone(); },
    async put(req, res) { expiry.push(res.headers.get('cache-control')); entries.set(req.url, res.clone()); },
  } };
  conn.prepare('UPDATE bot_state SET snapshot = ? WHERE id = 1').run(JSON.stringify({ startingEquity: 100000 }));
  const changes = () => conn.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  const env = { DB, ALLOWED_KEYS: await sha256Hex(key), PROBE_KEY: 'probe', BOT_ALPACA_KEY: 'paper-fixture', BOT_ALPACA_SECRET: 'secret-fixture' };
  const read = (secret) => app.fetch(new Request('https://quant-bot.test/account', { headers: secret ? { authorization: 'Bearer ' + secret } : {} }), env);
  assert.equal((await read()).status, 401);
  assert.equal((await read('probe')).status, 401);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  const response = await read(key), body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(body.book, { capital: 5000, bp_cap: 3000 });
  assert.deepEqual(body.account, { equity: 5045, cash: 4500, buying_power: 1860, day_pnl: 30, deployed: 1140, booked: true, broker_equity: 100045 });
  assert.deepEqual(body.positions, [{ symbol: 'NVDA', side: 'long', qty: 4, avg: 130, price: 135, value: 540, pnl: 20, pnlPct: 0.038, dayPnl: 10 }]);
  assert.equal(body.orders[0].legs[0].id, 'stop');
  assert.equal((await read()).status, 401);
  assert.deepEqual(await (await read(key)).json(), body);
  assert.equal(globalThis.fetch.mock.callCount(), 3);
  assert.deepEqual(expiry, ['public, max-age=20']);
  assert.equal(changes(), before);
});

test('audits each valid settings version and rejects a stale update or unsafe limit', async (t) => {
  const { DB, request } = await fixture(t);
  const { putSettings } = await state;
  const update = (version, settings, author = 'tony') => ({ version, settings, author, reason: 'Fixture update' });
  assert.equal((await putSettings({ DB }, update(0, { limits: { maxDeployed: 2500 } }), now)).status, 200);
  assert.equal((await putSettings({ DB }, update(0, { paused: true }), now)).status, 409);
  assert.equal((await putSettings({ DB }, update(1, { limits: { maxDeployed: 2800 } }, 'claude'), now)).status, 403);
  // Tony 2026-11-26: the plan's numbers are defaults, not a ceiling; only incoherent limits are refused.
  assert.equal((await putSettings({ DB }, update(1, { limits: { maxDeployed: 6000 } }), now)).status, 400);   // over the $5,000 book
  assert.equal((await putSettings({ DB }, update(1, { limits: { styleShare: { day: -0.2 } } }), now)).status, 400);
  assert.equal((await putSettings({ DB }, update(1, { strategist: { premarket: 'claude_code/haiku' } }), now)).status, 200);
  const read = await (await request('/settings?history=1')).json();
  assert.deepEqual(read.history.map((saved) => saved.version), [2, 1]);
  assert.equal(read.settings.limits.maxDeployed, 2500);
  assert.equal(read.settings.strategist.premarket, 'claude_code/haiku');
  // Tony 2026-12-05: the Claude Free fallback's pickers. A settings row from before them reads the defaults.
  assert.equal(read.settings.strategist.free_premarket, 'sonnet');
  assert.equal(read.settings.strategist.free_postclose, 'sonnet');
  assert.equal((await putSettings({ DB }, update(2, { strategist: { free_postclose: 'haiku' } }), now)).status, 200);
  assert.equal((await putSettings({ DB }, update(3, { strategist: { free_premarket: 'claude_code/opus' } }), now)).status, 400);
  assert.equal((await putSettings({ DB }, update(3, { strategist: { free_premarket: 'gpt' } }), now)).status, 400);
  const after = (await (await request('/settings')).json()).settings.strategist;
  assert.deepEqual([after.premarket, after.free_premarket, after.free_postclose], ['claude_code/haiku', 'sonnet', 'haiku']);
  assert.equal((await (await request('/today?day=2026-11-27')).json()).events.length, 3);   // three saves
});

test('paper needs only Tony’s explicit approval (no shadow sessions since 2026-12-03); shadow mode is refused', async (t) => {
  const { DB, request } = await fixture(t);
  const { putSettings } = await state;
  const body = { version: 0, author: 'tony', reason: 'Fixture confirmation', settings: { mode: 'paper' }, confirmPaper: true };
  assert.equal((await putSettings({ DB }, { ...body, settings: { mode: 'shadow' } }, now)).status, 400);
  assert.equal((await putSettings({ DB }, { ...body, confirmPaper: false }, now)).status, 409);
  assert.equal((await putSettings({ DB }, { ...body, author: 'claude' }, now)).status, 403);
  assert.equal((await putSettings({ DB }, body, now)).status, 200);
  assert.equal((await (await request('/state')).json()).mode, 'paper');
});

test('journal deduplicates events, filters by time and honors ETags', async (t) => {
  const { DB, request } = await fixture(t);
  const { logEvent } = await state;
  const entry = { kind: 'shadow', key: 'fixture-1', ts: now, symbol: 'NVDA', strategy: 'fixture', version: 1, why: 'The rule fired.' };
  await logEvent(DB, entry);
  await logEvent(DB, entry);
  const url = '/today?day=2026-11-27&since=' + now;
  const first = await request(url);
  const tag = first.headers.get('etag');
  assert.deepEqual((await first.json()).events.map((e) => e.sym), ['NVDA']);
  assert.equal((await request(url, { headers: { 'If-None-Match': tag } })).status, 304);
  assert.equal((await request(url, { headers: { 'If-None-Match': 'W/' + tag } })).status, 304);   // weak: what a browser gets back once Cloudflare compressed it
  await logEvent(DB, { ...entry, key: 'older', ts: now - 60000, symbol: 'AMD' });
  assert.equal((await request(url, { headers: { 'If-None-Match': tag } })).status, 304);
  await logEvent(DB, { ...entry, key: 'newer', ts: now + 60000, symbol: 'AMD' });
  const next = await request(url, { headers: { 'If-None-Match': tag } });
  assert.equal(next.status, 200);
  assert.deepEqual((await next.json()).events.map((e) => e.sym), ['AMD', 'NVDA']);
});

test('N9: /today keeps only the asked kinds, counts the whole day and tags bookkeeping rows', async (t) => {
  const { DB, request } = await fixture(t);
  const now = Date.parse('2026-11-27T15:00:00Z');
  const { logEvent } = await state;
  for (let i = 0; i < 3; i++) await logEvent(DB, { kind: 'shadow', key: 'sh-' + i, ts: now + i, symbol: 'AMD', strategy: 's', version: 1, why: 'would short' });
  await logEvent(DB, { kind: 'entry', key: 'fill-1', ts: now - 5, symbol: 'NVDA', strategy: 's', version: 1, why: 'ORB' });
  await logEvent(DB, { kind: 'stage', key: 'conviction-s-1-2026-11-27', ts: now + 9, strategy: 's', version: 1, why: 'conviction 0.4' });
  await logEvent(DB, { kind: 'stage', key: 'stage-s-1-shadowpass-2026-11-27', ts: now + 10, strategy: 's', version: 1, why: 'passed' });
  const r = await (await request('/today?day=2026-11-27&kinds=entry,stage&counts=1')).json();
  assert.deepEqual(r.events.map((e) => [e.kind, e.tag]), [['stage', null], ['stage', 'conviction'], ['entry', null]]);
  assert.deepEqual(r.counts, { shadow: 3, entry: 1, stage: 2 });
  assert.equal((await request('/today?day=2026-11-27&kinds=entry,bogus')).status, 400);
  const plain = await (await request('/today?day=2026-11-27')).json();
  assert.equal(plain.events.length, 6); assert.equal(plain.counts, undefined);
});


test('a stop wider than the risk budget is journaled as under one share, with the numbers', async () => {
  const { checkCandidate } = await import('../workers3/quant-bot/lib/evaluate.js');
  const session = { minutes: 600, half: false };
  const r = checkCandidate({ symbol: 'AMZN', strategy: 's', side: 'long', style: 'swing', maxPositions: 6, price: 258.13, stop: 240, conviction: 0 },
    { book: 5000, positions: [], pending: [], dayPnl: 0, equity: 5000, peak: 5000 }, undefined, { session });
  assert.equal(r.ok, false);
  assert.equal(r.qty, 0);
  assert.equal(r.why, 'under one share: the stop is $18.13 away and 0.25% of the $5000 book risks $12.50');
});


test('kill latches before contacting Alpaca and reports every surviving order and position', async (t) => {
  const { DB, request } = await fixture(t);
  const { killBot } = await import('../workers3/quant-bot/lib/kill.js');
  const { putSettings, readBotState } = await state;
  assert.equal((await request('/bot/kill', { method: 'POST', body: { confirm: true }, secret: 'no' })).status, 401);
  assert.equal((await request('/bot/kill', { method: 'POST', body: {} })).status, 400);
  const calls = [];
  let retry = false;
  const broker = {
    cancelAll: async () => {
      calls.push('cancel');
      assert.equal((await readBotState(DB)).killPending, true);
      return [{ status: 200, id: 'canceled' }];
    },
    closeAll: async () => {
      calls.push('close');
      return retry ? [{ status: 200, symbol: 'AMD' }] : [{ status: 500, symbol: 'AMD' }];
    },
    positions: async () => retry ? [] : [{ symbol: 'AMD', qty: '2', side: 'long' }],
    orders: async () => retry ? [] : [{ id: 'still-open', symbol: 'AMD', status: 'accepted' }],
  };
  const failed = await killBot({ DB }, { confirm: true }, { now, broker });
  assert.equal(failed.status, 502);
  const partial = await failed.json();
  assert.deepEqual(calls, ['cancel', 'close']);
  assert.equal(partial.halted, true);
  assert.deepEqual(partial.positions, [{ symbol: 'AMD', qty: '2', side: 'long' }]);
  assert.equal(partial.orders[0].id, 'still-open');
  assert.match(partial.problems[0], /Closing AMD returned 500/);
  const resume = { version: 0, author: 'tony', reason: 'Fixture resume', settings: {}, resume: true };
  assert.equal((await putSettings({ DB }, resume, now)).status, 409);
  retry = true;
  const recovered = await killBot({ DB }, { confirm: true }, { now: now + 60000, broker });
  assert.equal(recovered.status, 200);
  assert.equal((await readBotState(DB)).killPending, false);
  assert.match((await readBotState(DB)).halted, /kill switch/);
  assert.equal((await putSettings({ DB }, resume, now + 120000)).status, 200);
  assert.equal((await readBotState(DB)).halted, null);
});

async function enableFixturePaper(conn, at) {
  const { DEFAULTS } = await state;
  conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (1, ?, ?, ?, ?)').run(at, 'tony', 'Fixture paper mode', JSON.stringify({ ...DEFAULTS, mode: 'paper' }));
}

test('a filled Alpaca bracket with a held stop clears the guard and admits a fresh paper entry', async (t) => {
  const { DB, conn } = await fixture(t);
  const { submitEntry, clientId } = await import('../workers3/quant-bot/lib/orders.js');
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { putMarketContext } = await import('../workers3/quant-bot/lib/context.js');
  const moment = Date.parse('2026-12-07T14:35:00Z');
  const held = { strategy: 'snow-swing', version: 1, symbol: 'SNOW', price: 295, stop: 258, target: 362,
    barTime: moment - 300000, why: 'Bracket fixture', style: 'swing', side: 'long' };
  const closing = { symbol: 'SNOW', side: 'sell', qty: '1', filled_qty: '0', group_id: 'snow-bracket' };
  const target = { ...closing, id: 'target', type: 'limit', status: 'new' };
  const stop = { ...closing, id: 'stop', type: 'stop', status: 'held', stop_price: '258' };
  const parent = { id: 'parent', client_order_id: clientId(held), status: 'filled', qty: '1', filled_qty: '1', legs: [target, stop] };
  await enableFixturePaper(conn, moment);
  await submitEntry(DB, { submit: async () => parent }, held, { spec: { id: held.strategy, horizon: 'swing' } }, 1, moment - 60000);
  await putMarketContext({ DB }, { earnings: { AMD: { next: null, asOf: moment } } }, moment);
  conn.exec('UPDATE bot_state SET errors = 3 WHERE id = 1');
  const position = { symbol: 'SNOW', side: 'long', qty: '1', qty_available: '0', current_price: '295' };
  const submitted = [];
  let readParent = 0;
  const broker = {
    account: async () => ({ equity: '100000', last_equity: '100000', buying_power: '100000' }),
    positions: async () => [position],
    orders: async () => [target], // Alpaca may omit the held leg in the open list
    fills: async () => [],
    orderWithLegs: async (id) => { assert.equal(id, 'parent'); readParent++; return parent; },
    submit: async (body) => { submitted.push(body); return { id: 'new-entry', status: 'new', filled_qty: '0' }; },
  };
  const next = { strategy: 'amd-swing', symbol: 'AMD', version: 1, price: 20, stop: 18, target: 24,
    style: 'swing', side: 'long', barTime: moment - 60000, why: 'Fresh entry fixture', maxPositions: 6 };
  const inputs = { now: moment, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: next.strategy, version: 1, stage: 'paper', spec: { id: next.strategy, horizon: 'swing' } }],
    outcomes: [next], exits: [], dataError: null };
  assert.deepEqual(await paperCycle({ DB }, inputs, broker, () => moment), { checked: true });
  assert.equal(readParent, 1);
  assert.equal((await (await state).readBotState(DB)).errors, 0);
  assert.deepEqual(submitted.map(o => [o.symbol, o.position_intent]), [['AMD', 'buy_to_open']]);

  const { activeProtection, restoreProtection } = await import('../workers3/quant-bot/lib/orders.js');
  const row = conn.prepare('SELECT * FROM bot_order_intents WHERE symbol = ?').get('SNOW');
  assert.equal(activeProtection(row, [target, stop], position), true);
  assert.equal(activeProtection(row, [stop], position), false);
  assert.equal(activeProtection(row, [target, { ...stop, group_id: 'another-bracket' }], position), false);
  assert.equal(activeProtection(row, [target, stop], { ...position, qty: '2' }), false);
  assert.equal(activeProtection(row, [{ ...parent, status: 'partially_filled', qty: '2' }], position), false);
  // Audit 2026-12-22 finding 3: a stop proves coverage only when it is this trade's own and at least as tight as its plan.
  assert.equal(activeProtection(row, [target, { ...stop, stop_price: '5' }], position), false, 'a $5 stop under a $258 plan');
  assert.equal(activeProtection(row, [{ ...stop, id: 'foreign', group_id: null, status: 'new' }], position), false, 'an unrelated sell stop');
  assert.equal(activeProtection(row, [{ ...stop, status: 'new', group_id: null }], position), true, 'its own working stop at the plan');
  assert.equal(activeProtection(row, [{ ...stop, status: 'pending_replace', group_id: null }], position), false, 'a pending replace is not final coverage');
  assert.equal(activeProtection(row, [{ id: 'mkt', symbol: 'SNOW', side: 'sell', type: 'market', status: 'new', qty: '1', filled_qty: '0' }], position), false, 'a market sell that is not its own exit');
  assert.equal(await restoreProtection(DB, {
    orderWithLegs: async () => ({ ...parent, legs: [target] }),
    position: async () => position,
    submit: async () => assert.fail('Alpaca still has the shares reserved'),
  }, row, moment, position, [target]), false);
  assert.equal(await restoreProtection(DB, {
    orderWithLegs: async () => ({ ...parent, legs: [] }),
    position: async () => ({ ...position, qty_available: '1' }),
    submit: async () => {
      throw Object.assign(new Error('Alpaca 403: insufficient qty available for order'), { status: 403 });
    },
  }, row, moment, position, []), false);
});

test('a partly filled bracket entry gets its stop in the same check, not the next minute (TSLA 2026-12-14)', async (t) => {
  const { DB, conn } = await fixture(t);
  const { submitEntry, clientId, restoreProtection } = await import('../workers3/quant-bot/lib/orders.js');
  const moment = Date.parse('2026-12-14T16:19:13Z');
  const plan = { strategy: 'scanner-watch-day', version: 1, symbol: 'TSLA', price: 365.37, stop: 366.37, target: 363.86,
    barTime: moment - 300000, why: 'Partial fixture', style: 'day', side: 'short' };
  const closing = { symbol: 'TSLA', side: 'buy', qty: '3', filled_qty: '0', group_id: 'tsla-bracket' };
  const legsOf = (status) => [{ ...closing, id: 'tp', type: 'limit', status }, { ...closing, id: 'sl', type: 'stop', status }];
  const parent = { id: 'parent', client_order_id: clientId(plan), symbol: 'TSLA', side: 'sell', status: 'partially_filled', qty: '3', filled_qty: '1', legs: legsOf('held') };
  await enableFixturePaper(conn, moment);
  await submitEntry(DB, { submit: async () => parent }, plan, { spec: { id: plan.strategy, horizon: 'day' } }, 3, moment - 60000);
  const row = conn.prepare('SELECT * FROM bot_order_intents WHERE symbol = ?').get('TSLA');
  const position = { symbol: 'TSLA', side: 'short', qty: '-1', qty_available: '-1' };
  const venue = (back) => {
    const calls = { cancel: [], submit: [] };
    return { calls, cancel: async (id) => { calls.cancel.push(id); }, orderWithLegs: async () => back,
      position: async () => position, submit: async (body) => { calls.submit.push(body); return { id: 'new-stop', status: 'new' }; } };
  };
  // The cancel has not landed yet: wait for the next check, place nothing.
  const slow = venue({ ...parent, status: 'pending_cancel' });
  assert.equal(await restoreProtection(DB, slow, row, moment, position, [parent]), false);
  assert.deepEqual([slow.calls.cancel, slow.calls.submit.length], [['parent'], 0]);
  // An unfilled entry is only canceled, as before: nothing is held, so no stop and no read-back.
  const none = venue(null);
  assert.equal(await restoreProtection(DB, none, row, moment, position, [{ ...parent, filled_qty: '0' }]), false);
  assert.equal(none.calls.submit.length, 0);
  // The cancel landed: the stop goes on the 1 share now, and the event says why.
  const fast = venue({ ...parent, status: 'canceled', legs: legsOf('canceled') });
  assert.equal(await restoreProtection(DB, fast, row, moment, position, [parent]), true);
  assert.deepEqual(fast.calls.submit.map((b) => [b.qty, b.side, b.type, b.stop_price]), [['1', 'buy', 'stop', '366.37']]);
  const ev = conn.prepare("SELECT event_key, why FROM bot_events WHERE kind = 'stop-move' AND symbol = 'TSLA'").get();
  assert.equal(ev.event_key, 'partial-new-stop');
  assert.match(ev.why, /filled 1 of 3 shares.*stop at \$366\.37 now protects the 1 share held/);
});

test('paper submissions use a stable id, reserve the symbol once and stop on the durable latch', async (t) => {
  const { DB, conn } = await fixture(t);
  const { submitEntry, clientId, liveIntents } = await import('../workers3/quant-bot/lib/orders.js');
  const calls = [];
  const venue = {
    submit: async (order) => { calls.push(order); return { id: 'accepted', status: 'new', filled_qty: '0', legs: [] }; },
  };
  const plan = { strategy: 'amd-day', version: 1, symbol: 'AMD', price: 101, stop: 99, target: 105,
    barTime: now - 360000, why: 'Fixture entry condition', thesis: 'Fixture', style: 'day', side: 'long' };
  const row = { spec: { id: plan.strategy } };
  assert.equal((await submitEntry(DB, venue, plan, row, 3, now)).ok, false);
  assert.equal(calls.length, 0);
  await enableFixturePaper(conn, now);
  const first = await submitEntry(DB, venue, plan, row, 3, now);
  assert.deepEqual(first, { ok: true, why: null, id: clientId(plan) });
  assert.equal((await submitEntry(DB, venue, plan, row, 3, now)).ok, false);
  assert.equal((await submitEntry(DB, venue, { ...plan, strategy: 'another-day' }, row, 3, now)).ok, false);
  assert.equal((await liveIntents(DB)).length, 1);
  assert.deepEqual(calls[0], { symbol: 'AMD', qty: '3', side: 'buy', position_intent: 'buy_to_open',
    type: 'limit', time_in_force: 'gtc', client_order_id: clientId(plan), limit_price: '101.00',
    order_class: 'bracket', stop_loss: { stop_price: '99.00' }, take_profit: { limit_price: '105.00' } });
  conn.exec("UPDATE bot_state SET halted = 'stopped' WHERE id = 1");
  assert.equal((await submitEntry(DB, venue, { ...plan, symbol: 'NVDA' }, row, 3, now)).ok, false);
  assert.equal(calls.length, 1);
});

test('reconciles a transport-uncertain entry and records one fill on repeat polling', async (t) => {
  const { DB, conn, request } = await fixture(t);
  await enableFixturePaper(conn, now);
  const { submitEntry, syncIntents, liveIntents } = await import('../workers3/quant-bot/lib/orders.js');
  const plan = { strategy: 'amd-day', version: 1, symbol: 'AMD', price: 101, stop: 99, target: null,
    barTime: now - 300000, why: 'Fixture entry', thesis: 'Fixture', style: 'day', side: 'long' };
  let transportReady = false;
  const venue = {
    submit: async () => { throw new Error('The response was lost'); },
    orderByClient: async () => transportReady ? { id: 'entry', status: 'filled', filled_qty: '1', filled_at: new Date(now).toISOString(), legs: [{ id: 'stop-id' }] } : null,
    fills: async () => [{ id: 'fill-id', symbol: 'AMD', side: 'buy', qty: '1', price: '101', order_id: 'entry', transaction_time: new Date(now).toISOString() }],
  };
  assert.equal((await submitEntry(DB, venue, plan, { spec: { id: 'amd-day' } }, 1, now)).uncertain, true);
  assert.equal((await liveIntents(DB))[0].status, 'reserved');
  transportReady = true;
  await syncIntents(DB, venue, await liveIntents(DB), [{ symbol: 'AMD' }], [], now + 30000);
  await syncIntents(DB, venue, await liveIntents(DB), [{ symbol: 'AMD' }], [], now + 60000);
  assert.equal((await liveIntents(DB))[0].status, 'held');
  const { events } = await (await request('/today?day=2026-11-27')).json();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'entry');
  assert.equal(events[0].price, 101);
});

test('2026-12-14: a short records its opening sell_short fill and its cover, so the trade counts', async (t) => {
  const { DB, conn, request } = await fixture(t);
  await enableFixturePaper(conn, now);
  const { submitEntry, syncIntents, liveIntents } = await import('../workers3/quant-bot/lib/orders.js');
  const plan = { strategy: 'amd-short', version: 1, symbol: 'AMD', price: 101, stop: 104, target: null,
    barTime: now - 300000, why: 'Fixture short', thesis: 'Fixture', style: 'day', side: 'short' };
  const fills = [{ id: 'open-fill', symbol: 'AMD', side: 'sell_short', qty: '3', price: '101', order_id: 'entry', transaction_time: new Date(now).toISOString() }];
  const venue = {
    submit: async () => ({ id: 'entry', status: 'filled', filled_qty: '3', filled_at: new Date(now).toISOString(), legs: [{ id: 'stop-id' }] }),
    orderByClient: async () => null,
    fills: async () => fills,
  };
  await submitEntry(DB, venue, plan, { spec: { id: 'amd-short', side: 'short' } }, 3, now);
  await syncIntents(DB, venue, await liveIntents(DB), [{ symbol: 'AMD' }], [], now + 30000);
  fills.push({ id: 'cover-fill', symbol: 'AMD', side: 'buy', qty: '3', price: '100', order_id: 'stop-id', transaction_time: new Date(now + 600000).toISOString() });
  await syncIntents(DB, venue, await liveIntents(DB), [], [], now + 660000);
  const rows = conn.prepare('SELECT id, side, qty, price FROM bot_fills ORDER BY ts').all();
  assert.deepEqual(rows.map((r) => [r.id, r.side, r.qty, r.price]), [['open-fill', 'sell', 3, 101], ['cover-fill', 'buy', 3, 100]]);
  const cash = conn.prepare("SELECT SUM(CASE side WHEN 'sell' THEN qty*price ELSE -qty*price END) AS cash FROM bot_fills").get().cash;
  assert.equal(cash, 3);
  const { events } = await (await request('/today?day=2026-11-27')).json();
  assert.deepEqual(events.filter((e) => e.kind === 'entry' || e.kind === 'exit').map((e) => e.kind).sort(), ['entry', 'exit']);
});

for (const carry of [false, true]) test(carry ? 'a short left by the broker is covered at the next opening check' :
  'a half-day short flattens at 12:50 even when an evaluation shard fails', async (t) => {
  const { DB, conn, request } = await fixture(t);
  conn.exec(fs.readFileSync(path.join(__dirname, '../workers3/quant-bot/migrations/0003_market_context.sql'), 'utf8'));
  const { submitEntry, liveIntents } = await import('../workers3/quant-bot/lib/orders.js');
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const entered = Date.parse('2026-11-27T17:30:00Z');
  const at = Date.parse(carry ? '2026-11-30T14:30:00Z' : '2026-11-27T17:50:00Z');
  const plan = { strategy: 'amd-short', version: 1, symbol: 'AMD', price: 101, stop: 104, target: null,
    barTime: entered - 10 * 60000, why: 'Fixture short', thesis: 'Fixture', style: 'day', side: 'short' };
  const spec = { id: plan.strategy, horizon: 'day', side: 'short' };
  await enableFixturePaper(conn, at);
  await submitEntry(DB, { submit: async (order) => {
    assert.equal(order.time_in_force, 'day');
    return { id: 'parent', status: 'filled', filled_qty: '3', filled_at: new Date(entered).toISOString(), legs: [] };
  } }, plan, { spec }, 3, entered - 5 * 60000);
  const calls = [];
  const broker = {
    account: async () => ({ equity: '100010', last_equity: '100000', buying_power: '100000' }),
    positions: async () => [{ symbol: 'AMD', side: 'short', qty: '-3', current_price: '100' }],
    orders: async () => [], fills: async () => [],
    close: async (symbol) => { calls.push(symbol); return { id: 'closing' }; },
    submit: async () => assert.fail('the stale research path must not open a new order'),
  };
  const date = carry ? '2026-11-30' : '2026-11-27';
  const inputs = { now: at, session: { date, minutes: carry ? 570 : 770, open: true, half: !carry, closeMin: carry ? 960 : 780 },
    rows: [], outcomes: [], exits: [], dataError: 'fixture bars unavailable' };
  const result = await paperCycle({ DB }, inputs, broker, () => at);
  assert.equal(result.skipped, 'stale-data');
  assert.deepEqual(calls, ['AMD']);
  assert.equal((await liveIntents(DB))[0].status, 'closing');
  const { events } = await (await request('/today?day=' + date)).json();
  assert.match(events[0].why, carry ? /covering immediately/ : /End of day: flat by the session close/);
});

test('a daily limit entry works 30 minutes from when it was placed, then is cancelled and journaled (NET, 2026-12-04)', async (t) => {
  const { DB, conn, request } = await fixture(t);
  conn.exec(fs.readFileSync(path.join(__dirname, '../workers3/quant-bot/migrations/0003_market_context.sql'), 'utf8'));
  const { submitEntry, clientId } = await import('../workers3/quant-bot/lib/orders.js');
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const placed = Date.parse('2026-11-27T14:31:00Z');
  const plan = { strategy: 'net-swing', version: 1, symbol: 'NET', price: 373.65, stop: 326.08, target: null,
    barTime: Date.parse('2026-11-26T05:00:00Z'), why: 'Fixture daily entry', thesis: 'Fixture', style: 'swing', side: 'long' };
  await enableFixturePaper(conn, placed);
  await submitEntry(DB, { submit: async () => ({ id: 'parent', status: 'new', filled_qty: '0', legs: [] }) }, plan, { spec: { id: plan.strategy, horizon: 'swing' } }, 1, placed);
  const cancels = [];
  const pending = { id: 'parent', client_order_id: clientId(plan), symbol: 'NET', side: 'buy', qty: '1', filled_qty: '0', status: 'new', legs: [] };
  const broker = {
    account: async () => ({ equity: '100000', last_equity: '100000', buying_power: '100000' }),
    positions: async () => [], orders: async () => cancels.length ? [] : [pending], fills: async () => [],
    orderByClient: async () => ({ ...pending, status: cancels.length ? 'canceled' : 'new' }),
    cancel: async (id) => { cancels.push(id); return {}; },
  };
  const cycle = (at) => paperCycle({ DB }, { now: at, session: { date: '2026-11-27', minutes: 0, open: false, half: false, closeMin: 960 },
    rows: [], outcomes: [], exits: [], dataError: null }, broker, () => at);
  await cycle(placed + 60000);
  assert.deepEqual(cancels, [], 'a daily entry is not cancelled a minute after it was placed');
  await cycle(placed + 31 * 60000);
  assert.deepEqual(cancels, ['parent']);
  const { events } = await (await request('/today?day=2026-11-27')).json();
  assert.match(events.find((e) => e.sym === 'NET').why, /did not fill within 30 minutes/);
});

test('a flatten blocked by the resting stop cancels every leg, waits for Alpaca, then closes (CRDO, 2026-12-08)', async (t) => {
  const { DB, conn } = await fixture(t);
  const { submitEntry, liveIntents, closeIntent } = await import('../workers3/quant-bot/lib/orders.js');
  const at = Date.parse('2026-12-08T20:50:00Z');
  const plan = { strategy: 'scanner-go-day', version: 1, symbol: 'CRDO', price: 101, stop: 104, target: 95,
    barTime: at - 60 * 60000, why: 'Fixture short', thesis: 'Fixture', style: 'day', side: 'short' };
  await enableFixturePaper(conn, at);
  const stop = { id: 'stop-leg', symbol: 'CRDO', side: 'buy', type: 'stop', qty: '16', filled_qty: '0', status: 'held' };
  const take = { id: 'take-leg', symbol: 'CRDO', side: 'buy', type: 'limit', qty: '16', filled_qty: '0', status: 'new' };
  await submitEntry(DB, { submit: async () => ({ id: 'parent', status: 'filled', filled_qty: '16', legs: [stop, take] }) },
    plan, { spec: { id: plan.strategy, horizon: 'day', side: 'short' } }, 16, at - 50 * 60000);
  const held = () => Object.assign(new Error('Alpaca 403: insufficient qty available for order (requested: 16, available: 0)'), { status: 403 });
  for (const lagging of [false, true]) {
    const row = (await liveIntents(DB))[0];
    const cancels = [];
    let closes = 0, reads = 0;
    const broker = {
      close: async () => { closes++; if (closes === 1 || (lagging && reads < 99)) throw held(); return { id: 'closing' }; },
      cancel: async (id) => { cancels.push(id); if (id === 'take-leg') throw Object.assign(new Error('not cancelable'), { status: 422 }); return {}; },
      orderWithLegs: async (id) => { reads++; return { id, status: lagging ? 'pending_cancel' : reads > 2 ? 'canceled' : 'pending_cancel' }; },
      position: async () => assert.fail('no stop is restored while the cancels are pending'),
    };
    await closeIntent(DB, broker, row, 'The position reached its session flatten time', at, [{ id: 'parent', symbol: 'CRDO', side: 'sell', status: 'filled', legs: [stop, take] }]);
    assert.deepEqual(cancels, ['stop-leg', 'take-leg']);
    const events = conn.prepare("SELECT kind, why FROM bot_events WHERE symbol = 'CRDO' ORDER BY ts").all();
    if (lagging) {
      assert.equal(closes, 2);
      assert.equal(events.filter((e) => e.kind === 'guard').length, 0, 'a cancel still settling raises no guard alert');
    } else {
      assert.equal(closes, 2);
      assert.equal((await liveIntents(DB))[0].status, 'closing');
      assert.match(events.at(-1).why, /Alpaca accepted the exit/);
      conn.prepare("UPDATE bot_order_intents SET status = 'held', close_id = NULL").run();
      conn.prepare('DELETE FROM bot_events').run();
    }
  }
});

test('Batch 12 AQ6: the last check before an entry, one latest-trade read a tick, a stale reading never blocks', async (t) => {
  const { DB, conn } = await fixture(t);
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { putMarketContext } = await import('../workers3/quant-bot/lib/context.js');
  const { preOrderCheck } = await import('../workers3/quant-bot/lib/orders.js');
  const moment = Date.parse('2026-12-07T14:35:00Z');
  // pure: long and short, the 0.25 R room, stale and missing readings
  const L = { side: 'long', price: 100, stop: 98 }, S = { side: 'short', price: 100, stop: 102 };
  assert.equal(preOrderCheck(L, { price: 99.9, at: moment }, moment), null);
  assert.match(preOrderCheck(L, { price: 97.9, at: moment }, moment), /already reached the stop/);
  assert.match(preOrderCheck(L, { price: 98.4, at: moment }, moment), /within 0\.20 R of the stop/);
  assert.match(preOrderCheck(S, { price: 101.8, at: moment }, moment), /within 0\.10 R/);
  assert.equal(preOrderCheck(L, { price: 97, at: moment - 3 * 60000 }, moment), null);   // stale: goes as before
  assert.equal(preOrderCheck(L, null, moment), null);
  // in the cycle
  await enableFixturePaper(conn, moment);
  await putMarketContext({ DB }, { earnings: { AMD: { next: null, asOf: moment }, NVDA: { next: null, asOf: moment } } }, moment);
  const submitted = [], reads = [];
  const broker = {
    account: async () => ({ equity: '100000', last_equity: '100000', buying_power: '100000' }),
    positions: async () => [], orders: async () => [], fills: async () => [],
    submit: async (body) => { submitted.push(body.symbol); return { id: 'e-' + body.symbol, status: 'new', filled_qty: '0' }; },
    latestTrades: async (syms) => { reads.push(syms); return { AMD: { price: 20.1, at: moment - 20000 }, NVDA: { price: 17.9, at: moment - 20000 } }; },
  };
  const mk = (sym, id) => ({ strategy: id, symbol: sym, version: 1, price: 20, stop: 18, target: 24, style: 'swing', side: 'long', barTime: moment - 60000, why: 'fixture', maxPositions: 6 });
  const inputs = { now: moment, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
    rows: [{ id: 'amd-s', version: 1, stage: 'paper', spec: { id: 'amd-s', horizon: 'swing' } }, { id: 'nvda-s', version: 1, stage: 'paper', spec: { id: 'nvda-s', horizon: 'swing' } }],
    outcomes: [mk('AMD', 'amd-s'), mk('NVDA', 'nvda-s')], exits: [], dataError: null };
  await paperCycle({ DB }, inputs, broker, () => moment);
  assert.deepEqual(submitted, ['AMD']);
  assert.equal(reads.length, 1); assert.deepEqual(reads[0].sort(), ['AMD', 'NVDA']);
  const skip = conn.prepare("SELECT why FROM bot_events WHERE kind = 'skip' AND symbol = 'NVDA'").get();
  assert.match(skip.why, /already reached the stop \(\$18\.00\)/);
});

test('2026-12-13: a Scanner lane entry stores its forecast, and every entry stores what the pre-order check saw', async (t) => {
  const { checkNote } = await import('../workers3/quant-bot/lib/orders.js');
  const { scannerLanes } = await import('../workers3/quant-bot/lib/scanner.js');
  const { paperCycle } = await import('../workers3/quant-bot/lib/paper-cycle.js');
  const { putMarketContext } = await import('../workers3/quant-bot/lib/context.js');
  const moment = Date.parse('2026-12-07T14:35:00Z');
  // pure: a fresh reading ran (and passed); otherwise why it could not run
  assert.deepEqual(checkNote({ price: 20.1, at: moment - 20000 }, moment), { ran: true, price: 20.1, ageS: 20 });
  assert.deepEqual(checkNote({ price: 20.1, at: moment - 3 * 60000 }, moment), { ran: false, why: 'stale', price: 20.1, ageS: 180 });
  assert.deepEqual(checkNote(undefined, moment), { ran: false, why: 'no reading' });
  assert.deepEqual(checkNote(undefined, moment, true), { ran: false, why: 'read failed' });

  async function run(latestTrades, life = null) {
    const { DB, conn } = await fixture(t);
    // The lanes are seeded by migration 0012; this file's fixture loads only the bot's own tables, so add the rest.
    const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations'), loaded = new Set(['0016_trail.sql', '0027_forecast.sql']);
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && f >= '0008' && !loaded.has(f)).sort()) conn.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (life) conn.prepare("UPDATE strategy_life SET trades = ?, wins = ?, r_trades = ?, sum_r = ? WHERE id = 'scanner-go-swing' AND version = 1").run(...life);
    await enableFixturePaper(conn, moment);
    await putMarketContext({ DB }, { earnings: { AMD: { next: null, asOf: moment }, NVDA: { next: null, asOf: moment } } }, moment);
    const lanes = await scannerLanes(DB);
    const submitted = [];
    const broker = {
      account: async () => ({ equity: '100000', last_equity: '100000', buying_power: '100000' }),
      positions: async () => [], orders: async () => [], fills: async () => [],
      submit: async (body) => { submitted.push(body.symbol); return { id: 'e-' + body.symbol, status: 'new', filled_qty: '0' }; },
      latestTrades,
    };
    const mk = (sym, id) => ({ strategy: id, symbol: sym, version: 1, price: 20, stop: 18, target: 24, style: 'swing', side: 'long', barTime: moment - 60000, why: 'fixture', maxPositions: 3 });
    await paperCycle({ DB }, { now: moment, session: { date: '2026-12-07', minutes: 575, openMin: 570, open: true, half: false, closeMin: 960 },
      rows: lanes, outcomes: [mk('AMD', 'scanner-go-swing'), mk('NVDA', 'scanner-watch-swing')], exits: [], dataError: null }, broker, () => moment);
    const expect = Object.fromEntries(conn.prepare('SELECT symbol, expect FROM bot_order_intents').all().map((r) => [r.symbol, r.expect && JSON.parse(r.expect)]));
    return { lanes, submitted, expect };
  }

  // Every lane carries a forecast; with no backtest it starts neutral and follows the lane's own paper record.
  const a = await run(async () => ({ AMD: { price: 20.1, at: moment - 20000 } }), [13, 2, 13, -6.5]);
  assert.ok(a.lanes.length >= 5 && a.lanes.every((l) => l.forecast && Number.isFinite(l.forecast.pWin)));
  const go = a.lanes.find((l) => l.id === 'scanner-go-swing').forecast;
  assert.ok(go.pWin > 2 / 13 && go.pWin < 0.5, 'pulled from 50% toward its 2 wins in 13');
  assert.equal(go.expR, -0.5); assert.deepEqual(go.basis, { backtest: 0, paper: 13 });
  assert.equal(a.lanes.find((l) => l.id === 'scanner-watch-swing').forecast.pWin, 0.5);
  // Both lane entries go and store their forecast, each with what the check saw: AMD checked, NVDA had no reading.
  assert.deepEqual(a.submitted.sort(), ['AMD', 'NVDA']);
  assert.equal(a.expect.AMD.pWin, go.pWin); assert.equal(a.expect.AMD.invalid, 18);
  assert.deepEqual(a.expect.AMD.check, { ran: true, price: 20.1, ageS: 20 });
  assert.deepEqual(a.expect.NVDA.check, { ran: false, why: 'no reading' });
  // A failed read never blocks, and the entry says so.
  const b = await run(async () => { throw new Error('Alpaca 503'); });
  assert.deepEqual(b.submitted.sort(), ['AMD', 'NVDA']);
  assert.deepEqual(b.expect.AMD.check, { ran: false, why: 'read failed' });
  // A broker with no latest-trade read (the check is off) stores no check, as before.
  const c = await run(undefined);
  assert.equal(c.expect.AMD.check, undefined); assert.ok(Number.isFinite(c.expect.AMD.pWin));
});

test('Batch 12 AQ8: what a daily-loss hit does is Tony\'s choice; Claude and Iris can only make it stricter', async (t) => {
  const { DB, request } = await fixture(t);
  const { putSettings } = await state;
  const RB = await import('../workers3/quant-bot/core/risk-book.js');
  const update = (version, settings, author = 'tony') => ({ version, settings, author, reason: 'Fixture update' });
  assert.equal((await (await request('/settings')).json()).settings.limits.dailyLossAction, 'pause');   // the default, unchanged behavior
  assert.equal((await putSettings({ DB }, update(0, { limits: { dailyLossAction: 'close-day' } }, 'claude'), now)).status, 200);   // stricter: allowed
  assert.equal((await putSettings({ DB }, update(1, { limits: { dailyLossAction: 'pause' } }, 'claude'), now)).status, 403);       // looser: Tony only
  assert.equal((await putSettings({ DB }, update(1, { limits: { dailyLossAction: 'everything' } }), now)).status, 400);           // unknown
  assert.equal((await putSettings({ DB }, update(1, { limits: { dailyLossAction: 'close-all' } }), now)).status, 200);
  assert.equal((await putSettings({ DB }, update(2, { limits: { dailyLossAction: 'pause' } }), now)).status, 200);                 // Tony may loosen
  // Which positions a hit closes, and the guard's words (when entries resume).
  assert.deepEqual(['day', 'scalp', 'swing', 'invest'].map((s) => RB.lossCloses(s, { dailyLossAction: 'close-day' })), [true, true, false, false]);
  assert.deepEqual(['day', 'swing'].map((s) => RB.lossCloses(s, { dailyLossAction: 'close-all' })), [true, true]);
  assert.equal(RB.lossCloses('day', { dailyLossAction: 'pause' }), false);
  assert.match(RB.guard({ dayPnl: -200 }, { ...RB.LIMITS, dailyLossAction: 'close-day' }).why, /Day and Scalp positions are closed, and new entries resume at the next session's open$/);
  // The cycle closes them through the ordinary exit path, with the reason.
  const cycle = fs.readFileSync(path.join(__dirname, '..', 'workers3/quant-bot/lib/paper-cycle.js'), 'utf8');
  assert.match(cycle, /: lossHit && lossCloses\(row\.style, L\) \? lossWhy : exitReasons\.get\(row\.client_id\)/);
});

test('2026-12-14: a closed trade missing its fills is repaired from its own orders, once', async (t) => {
  const { DB, conn } = await fixture(t);
  await enableFixturePaper(conn, now);
  const { submitEntry, syncIntents, liveIntents, repairFills } = await import('../workers3/quant-bot/lib/orders.js');
  const plan = { strategy: 'aapl-short', version: 1, symbol: 'AAPL', price: 346.49, stop: 346.87, target: 345.92,
    barTime: now - 300000, why: 'Fixture short', thesis: 'Fixture', style: 'day', side: 'short' };
  const at = (ms) => new Date(now + ms).toISOString();
  const stop = { id: 'stop-id', symbol: 'AAPL', side: 'buy', type: 'stop', stop_price: '346.87', status: 'held', filled_qty: '0' };
  const entry = { id: 'entry', symbol: 'AAPL', side: 'sell', type: 'limit', status: 'filled', qty: '2', filled_qty: '2', filled_avg_price: '346.5', filled_at: at(0), legs: [stop] };
  let reads = 0;
  const venue = { submit: async () => entry, orderByClient: async () => null, fills: async () => [],   // the fills come too late
    orderWithLegs: async (id) => { reads++; return id === 'entry' ? { ...entry, legs: [{ ...stop, status: 'filled', filled_qty: '2', filled_avg_price: '346.9', filled_at: at(40000) }] } : null; } };
  await submitEntry(DB, venue, plan, { spec: { id: 'aapl-short', side: 'short' } }, 2, now);
  await syncIntents(DB, venue, await liveIntents(DB), [], [], now + 60000);
  assert.equal(conn.prepare('SELECT COUNT(*) AS n FROM bot_fills').get().n, 0);
  conn.prepare("INSERT INTO bot_fills (id,client_id,ts,qty,price,side) SELECT 'part', client_id, ?, 1, 346.8, 'buy' FROM bot_order_intents").run(now + 39000);   // one share of the cover was read
  assert.equal(await repairFills(DB, venue, now + 900000), 2);
  assert.deepEqual(conn.prepare('SELECT id, side, qty, price FROM bot_fills ORDER BY ts').all().map((r) => [r.id, r.side, r.qty, r.price]),
    [['repair-entry', 'sell', 2, 346.5], ['part', 'buy', 1, 346.8], ['repair-stop-id', 'buy', 1, 347]]);
  assert.deepEqual(conn.prepare("SELECT kind, why FROM bot_events WHERE kind IN ('entry','exit') ORDER BY ts").all().map((r) => r.kind), ['entry', 'exit']);
  const before = reads;
  assert.equal(await repairFills(DB, venue, now + 1800000), 0);   // it matches now: no order is read again
  assert.equal(reads, before);
});

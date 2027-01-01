// quant-api (workers2/quant-api): who may call it, the budget ledger, CORS,
// and the data gateway (quotes, bars, stream keys, corrections) against mocked
// providers. The worker runs here against a small in-memory stand-in for D1
// and a fake `fetch` that plays every outside service.
//
// Run: node tests/quant-api.test.js
'use strict';
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

// The statements the worker uses, over plain maps.
function fakeDb() {
  const usage = new Map(), health = new Map(), meta = new Map(), kv = new Map(), kvAt = new Map(), corrections = [], snapshots = new Map(), drawings = new Map(), alerts = new Map(), signals = new Map();
  const calibration = [], backtests = new Map();
  // Phase 6's tables (0006_backtest.sql): db.no6 = true plays a database without them.
  const six = (sql) => { const m = /\b(calibration|backtests)\b/.exec(sql); if (db.no6 && m) throw new Error('D1_ERROR: no such table: ' + m[1]); };
  const newest = (rows) => rows.sort((a, b) => b.due - a.due)[0] || null;
  const SKIP = 5 * 60000;
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() {
      six(sql);
      if (/^SELECT at, body FROM calibration ORDER BY at DESC/.test(sql)) return calibration.slice().sort((a, b) => b.at - a.at || b.id - a.id)[0] || null;
      if (/^SELECT \* FROM backtests WHERE id = \?/.test(sql)) return backtests.get(args[0]) || null;
      if (/^SELECT 1/.test(sql)) return { one: 1 };
      if (/FROM usage WHERE day = \? AND service = \?/.test(sql)) { const n = usage.get(args[0] + '|' + args[1]); return n == null ? null : { n }; }
      if (/FROM bars_meta/.test(sql)) return meta.get(args[0] + '|' + args[1]) || null;
      if (/FROM meta WHERE k = 'cortex-list'/.test(sql)) return kv.has('cortex-list') ? { v: kv.get('cortex-list'), at: 1 } : null;
      if (/FROM meta WHERE k = 'watchlist'/.test(sql)) return kv.has('watchlist') ? { v: kv.get('watchlist'), at: 1 } : null;
      if (/FROM meta WHERE k = 'debrief-plan'/.test(sql)) return kv.has('debrief-plan') ? { v: kv.get('debrief-plan'), at: kvAt.get('debrief-plan') } : null;
      if (/^INSERT INTO meta.*WHERE meta\.v <> excluded\.v RETURNING at/.test(sql)) {
        if (kv.get(args[0]) === args[1]) return null;
        kv.set(args[0], args[1]); kvAt.set(args[0], args[2]); db.writes++;
        return { at: args[2] };
      }
      if (/^INSERT INTO meta.*RETURNING at/.test(sql)) {
        const [key, value, at, day, slot, expired] = args;
        const old = kv.get(key);
        if (snapshots.has(day + '|' + slot) || (old && (old > value || (old === value && kvAt.get(key) > expired)))) return null;
        kv.set(key, value); kvAt.set(key, at);
        return { at };
      }
      if (/FROM snapshots WHERE day = \? AND slot = \?/.test(sql)) return snapshots.get(args[0] + '|' + args[1]) || null;
      if (/FROM snapshots WHERE day <= \?/.test(sql)) return newest([...snapshots.values()].filter((x) => x.day <= args[0]));
      if (/FROM snapshots ORDER BY due DESC/.test(sql)) return newest([...snapshots.values()]);
      if (/FROM drawings WHERE symbol = \?/.test(sql)) return drawings.get(args[0]) || null;
      if (/COUNT\(\*\) AS n FROM signals WHERE at >= \? AND created >= \?/.test(sql)) return { n: [...signals.values()].filter((x) => x.at >= args[0] && x.created >= args[1]).length };
      if (/COUNT\(\*\) AS n FROM alerts WHERE id != \?/.test(sql)) return { n: [...alerts.keys()].filter((k) => k !== args[0]).length };
      throw new Error('fakeDb.first: ' + sql);
    },
    async all() {
      six(sql);
      if (/^SELECT id, name, created, spec, summary FROM backtests/.test(sql)) return { results: [...backtests.values()].sort((a, b) => b.created - a.created).slice(0, args[0]) };
      if (/FROM usage WHERE day = \?/.test(sql)) return { results: [...usage].filter(([k]) => k.startsWith(args[0] + '|')).map(([k, n]) => ({ service: k.split('|')[1], n })).sort((a, b) => a.service.localeCompare(b.service)) };
      if (/FROM provider_health/.test(sql)) return { results: [...health.values()].map((h) => ({ ...h })) };
      if (/FROM meta WHERE k IN \('watchlist', 'cortex-list'\)/.test(sql)) return { results: ['watchlist', 'cortex-list'].filter((k) => kv.has(k)).map((k) => ({ k, v: kv.get(k), at: 1 })) };
      if (/FROM meta WHERE k (LIKE|>= 'lat:')/.test(sql)) return { results: [...kv].filter(([k]) => k.startsWith('lat:')).map(([k, v]) => ({ k, v })) };
      if (/FROM corrections/.test(sql)) return { results: corrections.slice().reverse().slice(0, args[0]) };
      if (/FROM alerts WHERE symbol = \?/.test(sql)) return { results: [...alerts.values()].filter((a) => a.symbol === args[0]).sort((a, b) => b.created - a.created) };
      if (/^SELECT id FROM signals WHERE id IN \(SELECT value FROM json_each\(\?\)\)/.test(sql)) { const ids = JSON.parse(args[0]); return { results: ids.filter((i) => signals.has(i)).map((id) => ({ id })) }; }
      // Phase 14: postGrades reads the hits before its batch (for the graded alerts).
      if (/^SELECT id, symbol, setup, status, taken, done FROM signals WHERE id IN/.test(sql)) { const ids = JSON.parse(args[0]); return { results: ids.filter((i) => signals.has(i)).map((id) => { const x = signals.get(id); return { id, symbol: x.symbol, setup: x.setup, status: x.status, taken: x.taken, done: x.done }; }) }; }
      if (/^SELECT \* FROM alerts WHERE active = 1 AND kind = \?/.test(sql)) return { results: [] };
      if (/^SELECT \* FROM signals WHERE at >= \?/.test(sql)) {
        let k = 1, rows = [...signals.values()].filter((x) => x.at >= args[0]);
        const dn = /AND done = ([01])/.exec(sql), hz = /AND horizon = '(\w+)'/.exec(sql);
        if (dn) rows = rows.filter((x) => x.done === Number(dn[1]));
        if (hz) rows = rows.filter((x) => x.horizon === hz[1]);
        if (/AND symbol = \?/.test(sql)) { const sy = args[k++]; rows = rows.filter((x) => x.symbol === sy); }
        return { results: rows.sort((a, b) => b.at - a.at).slice(0, args[k]).map((x) => ({ ...x })) };
      }
      if (/FROM alerts ORDER BY created DESC/.test(sql)) return { results: [...alerts.values()].sort((a, b) => b.created - a.created).slice(0, args[0]) };
      throw new Error('fakeDb.all: ' + sql);
    },
    async run() {
      six(sql);
      if (/^INSERT INTO calibration/.test(sql)) { calibration.push({ id: calibration.length ? Math.max(...calibration.map((x) => x.id)) + 1 : 1, at: args[0], by: args[1], body: args[2] }); db.writes++; return {}; }
      if (/^DELETE FROM calibration WHERE id NOT IN/.test(sql)) { const keep = new Set(calibration.slice().sort((a, b) => b.at - a.at || b.id - a.id).slice(0, args[0]).map((x) => x.id)); for (let i = calibration.length - 1; i >= 0; i--) if (!keep.has(calibration[i].id)) calibration.splice(i, 1); return {}; }
      if (/^INSERT INTO usage/.test(sql)) { const k = args[0] + '|' + args[1]; usage.set(k, (usage.get(k) || 0) + args[2]); return {}; }
      // The cap row: only the skip window and the reason change.
      if (/^INSERT INTO provider_health/.test(sql) && /SET skip_until = excluded\.skip_until, detail/.test(sql)) {
        const old = health.get(args[0]);
        health.set(args[0], old ? { ...old, skip_until: args[3], detail: args[1] } : { provider: args[0], ok: 1, detail: args[1], at: args[2], ok_at: null, fails: 0, skip_until: args[3] });
        return {};
      }
      if (/^INSERT INTO provider_health/.test(sql)) {
        const old = health.get(args[0]);
        const okNow = args[1] === 1, at = args[5], inc = args[7];
        const fails = okNow ? 0 : old ? (old.fails || 0) + inc : inc;
        const skip = okNow ? null : old ? (fails >= 3 ? at + SKIP : old.skip_until) : args[8];
        health.set(args[0], { provider: args[0], ok: args[1], status: args[2], latency_ms: args[3], detail: args[4], at, ok_at: args[6] == null ? ((old && old.ok_at) || null) : args[6], fails, skip_until: skip });
        return {};
      }
      if (/^INSERT INTO meta/.test(sql)) { kv.set(args[0], args[1]); kvAt.set(args[0], args[2]); return {}; }
      if (/^INSERT INTO bars_meta/.test(sql)) { meta.set(args[0] + '|' + args[1], { first_t: args[2], last_t: args[3], provider: args[4] }); return {}; }
      if (/^DELETE FROM snapshots WHERE day < \? AND slot IN/.test(sql)) { for (const [k, x] of snapshots) if (x.day < args[0] && args.slice(1).includes(x.slot)) snapshots.delete(k); return {}; }
      if (/^INSERT INTO snapshots/.test(sql)) { snapshots.set(args[0] + '|' + args[1], { day: args[0], slot: args[1], due: args[2], at: args[3], by: args[4], body: args[5] }); return {}; }
      if (/^INSERT INTO corrections/.test(sql)) { corrections.push({ id: corrections.length + 1, at: args[0], kind: args[1], symbol: args[2], field: args[3], old_v: args[4], new_v: args[5], source: args[6], note: args[7] }); return {}; }
      if (/^INSERT INTO drawings/.test(sql)) { const old = drawings.get(args[0]); drawings.set(args[0], { symbol: args[0], body: args[1], at: args[2], gone_at: old && !/gone_at = NULL'?s*$|gone_at = NULL/.test(sql.split('DO UPDATE')[1] || '') ? old.gone_at : null }); return {}; }
      if (/^UPDATE drawings SET gone_at = \? WHERE gone_at IS NULL AND symbol NOT IN/.test(sql)) { const keep = JSON.parse(args[1]); for (const d of drawings.values()) if (d.gone_at == null && !keep.includes(d.symbol)) d.gone_at = args[0]; return {}; }
      if (/^UPDATE drawings SET gone_at = NULL/.test(sql)) { const keep = JSON.parse(args[0]); for (const d of drawings.values()) if (d.gone_at != null && keep.includes(d.symbol)) d.gone_at = null; return {}; }
      if (/^DELETE FROM drawings WHERE gone_at IS NOT NULL AND gone_at < \?/.test(sql)) { for (const [k, d] of drawings) if (d.gone_at != null && d.gone_at < args[0]) drawings.delete(k); return {}; }
      if (/^INSERT INTO alerts/.test(sql)) {
        const [id, symbol, kind, price, lo, hi, level, note, active, created, at] = args, old = alerts.get(id);
        alerts.set(id, { id, symbol, kind, price, lo, hi, level, note, active, created: old ? old.created : created, at }); return {};
      }
      if (/^DELETE FROM alerts WHERE id = \?/.test(sql)) { alerts.delete(args[0]); return {}; }
      if (/^INSERT INTO signals/.test(sql)) {
        if (!/ON CONFLICT \(id\) DO NOTHING/.test(sql)) throw new Error('signals insert must not overwrite');
        const [id, symbol, setup, horizon, dir, at, expires, verdict, score, regime, by, created, body] = args;
        if (!signals.has(id)) { signals.set(id, { id, symbol, setup, horizon, dir, at, expires, verdict, score, regime, by, created, status: 'open', done: 0, r: null, taken: null, graded_at: null, body, grade: null }); db.writes++; }
        return {};
      }
      if (/^UPDATE signals SET status = \?, done = \?, r = \?, taken = COALESCE\(\?, taken\), graded_at = \?, grade = \? WHERE id = \? AND done = 0/.test(sql)) {
        const [status, done, r, taken, at, grade, id] = args, x = signals.get(id);
        if (x && x.done === 0) { Object.assign(x, { status, done, r, taken: taken == null ? x.taken : taken, graded_at: at, grade }); db.writes++; }
        return {};
      }
      throw new Error('fakeDb.run: ' + sql);
    },
  });
  const db = { prepare: (sql) => stmt(sql), batches: [], batch: async (list) => { db.batches.push(list.length); for (const s of list) await s.run(); return []; }, usage, health, meta, kv, kvAt, corrections, snapshots, drawings, alerts, signals, calibration, backtests, writes: 0 };
  return db;
}

/* ── the outside world, played here ─────────────────────────────────────── */
const DAY = 86400000;
// The clock runs from a fixed weekday midday (Wednesday 2026-12-02, 12:00 New York), so the session-dependent paths
// (the overnight quotes since 2026-12-07) never change with the hour the suite happens to run at.
const REAL_NOW = Date.now, CLOCK0 = REAL_NOW(), FIXED0 = Date.UTC(2026, 11, 2, 17, 0, 0);
Date.now = () => FIXED0 + (REAL_NOW() - CLOCK0);
const NOW = Date.now();
// Daily bars every weekday between two dates, priced from the date so two sources agree.
function weekdays(from, to) { const out = []; for (let t = Date.UTC(...from); t <= Date.UTC(...to); t += DAY) { const d = new Date(t).getUTCDay(); if (d > 0 && d < 6) out.push(t); } return out; }
const px = (t) => 100 + (Math.floor(t / DAY) % 50);
const W = {
  down: new Set(),          // providers answering 500
  calls: [],                // every URL asked
  status: {},               // provider -> forced status once
  retryAfter: null,
  reset() { this.down.clear(); this.calls.length = 0; this.status = {}; this.retryAfter = null; },
  count(host) { return this.calls.filter((u) => u.includes(host)).length; },
};
const res = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
function providerOf(u) {
  if (u.includes('data.alpaca.markets') && u.includes('feed=boats')) return 'alpaca-boats';
  if (u.includes('data.alpaca.markets')) return 'alpaca';
  if (u.includes('api.public.com')) return 'public';
  if (u.includes('finnhub.io')) return 'finnhub';
  if (u.includes('finance.yahoo.com')) return 'yahoo';
  if (u.includes('api.tiingo.com')) return 'tiingo';
  return 'other';
}
// New York midnight for a UTC date at 00:00 (standard time is close enough for the fakes).
const nyMid = (t) => t + 5 * 3600000;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), p = providerOf(u);
  W.calls.push(u);
  if (W.down.has(p)) return res({ error: 'down' }, 500);
  if (W.status[p]) { const s = W.status[p]; delete W.status[p]; return res({ error: 'x' }, s, W.retryAfter != null ? { 'retry-after': String(W.retryAfter) } : {}); }
  const q = new URL(u).searchParams;
  if (p === 'alpaca' && u.includes('/snapshots')) {
    const out = {};
    for (const s of q.get('symbols').split(',')) out[s] = { latestTrade: { p: 50 + s.length, t: new Date(NOW - 1000).toISOString(), s: 10 }, latestQuote: { bp: 49, ap: 51 } };
    return res(out);
  }
  // Alpaca's multi-symbol bars (the overnight quotes): two minutes up to the asked end; QUIET has no overnight print.
  if (p === 'alpaca' && u.includes('/v2/stocks/bars?symbols=')) {
    const end = Date.parse(q.get('end'));
    W.nightAsk = { start: Date.parse(q.get('start')), end, feed: q.get('feed') };
    return res({ bars: Object.fromEntries(q.get('symbols').split(',').filter((x) => x !== 'QUIET').map((x) => [x, [
      { t: new Date(end - 120000).toISOString(), o: 77, h: 78, l: 76, c: 77.5, v: 10 },
      { t: new Date(end - 60000).toISOString(), o: 77.5, h: 78, l: 77, c: 77.7, v: 12 }]])), next_page_token: null });
  }
  if ((p === 'alpaca' || p === 'alpaca-boats') && u.includes('/bars')) {
    const tf = q.get('timeframe'), start = Date.parse(q.get('start')), end = Date.parse(q.get('end'));
    let ts;
    if (tf === '1Day') ts = weekdays([new Date(start).getUTCFullYear(), new Date(start).getUTCMonth(), new Date(start).getUTCDate()], [new Date(end).getUTCFullYear(), new Date(end).getUTCMonth(), new Date(end).getUTCDate()]).map(nyMid).filter((t) => t >= start - DAY && t <= end);
    else { const step = { '1Min': 60000, '5Min': 300000, '1Hour': 3600000 }[tf] || 60000; ts = []; for (let t = Math.ceil(start / step) * step; t <= end; t += step) ts.push(t); }
    return res({ bars: ts.map((t) => ({ t: new Date(t).toISOString(), o: px(t), h: px(t) + 1, l: px(t) - 1, c: px(t) + 0.5, v: q.get('feed') === 'iex' ? 7 : q.get('feed') === 'boats' ? 5 : 1000 })), next_page_token: null });
  }
  if (p === 'public' && u.includes('access-tokens')) return res({ accessToken: 'tok' });
  if (p === 'public' && u.includes('/trading/account')) return res({ accounts: [{ accountId: 'acct1' }] });
  if (p === 'public' && u.includes('/quotes')) {
    const body = JSON.parse(init.body);
    return res({ quotes: body.instruments.map((i) => ({ instrument: i, outcome: 'SUCCESS', last: '60.5', lastTimestamp: new Date(NOW - 2000).toISOString(), bid: '60.4', ask: '60.6' })) });
  }
  if (p === 'finnhub') return res({ c: 70.25, t: Math.floor((NOW - 3000) / 1000) });
  if (p === 'yahoo' && u.includes('/spark')) {
    return res({ spark: { result: q.get('symbols').split(',').map((s) => ({ symbol: s, response: [{ meta: { regularMarketPrice: 80, regularMarketTime: Math.floor((NOW - 60000) / 1000) }, timestamp: [Math.floor((NOW - 30000) / 1000)], indicators: { quote: [{ close: [80.5] }] } }] })) } });
  }
  if (p === 'yahoo' && u.includes('/chart/')) {
    const a = Number(q.get('period1')) * 1000, b = Number(q.get('period2')) * 1000, iv = q.get('interval');
    let ts;
    if (iv === '1d') ts = weekdays([new Date(a).getUTCFullYear(), new Date(a).getUTCMonth(), new Date(a).getUTCDate()], [new Date(b).getUTCFullYear(), new Date(b).getUTCMonth(), new Date(b).getUTCDate()]).map((t) => t + 14.5 * 3600000).filter((t) => t >= a && t <= b);
    else { const step = { '1m': 60000, '5m': 300000, '60m': 3600000 }[iv] || 60000; ts = []; for (let t = Math.ceil(a / step) * step; t <= b; t += step) ts.push(t); }
    const base = ts.map((t) => px(t - 14.5 * 3600000 + 5 * 3600000));
    return res({ chart: { result: [{ timestamp: ts.map((t) => Math.floor(t / 1000)), indicators: { quote: [{ open: base, high: base.map((x) => x + 1), low: base.map((x) => x - 1), close: base.map((x) => x + 0.5), volume: base.map(() => 500) }] },
      events: { splits: { s1: { date: Math.floor(Date.UTC(2014, 5, 9, 13, 30) / 1000), numerator: 7, denominator: 1 } } } }] } });
  }
  if (p === 'tiingo') return res([{ date: (q.get('startDate') === '2024-01-01' ? '2024-01-02' : q.get('startDate')) + 'T00:00:00.000Z', open: 10, high: 11, low: 9, close: 10.5, volume: 100, splitFactor: 1 }]);
  return res({ error: 'unknown ' + u }, 404);
};

(async () => {
  const Wk = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'worker.js')).href);
  const T = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'time.js')).href);
  const B = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'bars.js')).href);
  const PO = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'providers', 'others.js')).href);
  // 10B (2026-11-21): a reasoning model (gpt-oss) spent the 700-token default on its reasoning and answered EMPTY.
  const AI = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'ai.js')).href);
  const pb = { system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 700, temperature: 0.2 };
  const oss = JSON.parse(AI.openaiBody(pb, 'openai/gpt-oss-120b', false)), llama = JSON.parse(AI.openaiBody(pb, 'llama-3.3-70b-versatile', false));
  ok('a reasoning model (gpt-oss) gets room for its reasoning and low effort; others keep the asked budget, no extra field',
    oss.max_tokens >= 2000 && oss.reasoning_effort === 'low' && llama.max_tokens === 700 && !('reasoning_effort' in llama), JSON.stringify([oss.max_tokens, oss.reasoning_effort, llama.max_tokens]));
  ok('...a bigger ask than the floor is kept', JSON.parse(AI.openaiBody({ ...pb, maxTokens: 4000 }, 'gpt-oss-120b', true)).max_tokens === 4000);
  const GOOD = 'orca_sk_test_good_key_0123456789', OTHER = 'orca_sk_test_other_key_987654321';
  const hash = crypto.createHash('sha256').update(GOOD).digest('hex');
  const call = async (env, p, { key, origin, method, body } = {}) => {
    const h = {}; if (key) h.authorization = 'Bearer ' + key; if (origin) h.origin = origin;
    if (body) h['content-type'] = 'application/json';
    const r = await Wk.default.fetch(new Request('https://quant-api.test' + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined }), env, {});
    let b = null; try { b = await r.json(); } catch (e) {}
    return { status: r.status, body: b, headers: r.headers };
  };
  const KEYS = { ALPACA_KEY: 'ak', ALPACA_SECRET: 'as', PUBLIC_KEY: 'pk', FINNHUB_KEY: 'fk', TIINGO_KEY: 'tk' };
  const fullEnv = () => ({ DB: fakeDb(), ALLOWED_KEYS: hash, ...KEYS });

  console.log('\nWho may call it');
  let env = { DB: fakeDb(), ALLOWED_KEYS: hash };
  let r = await call(env, '/health');
  ok('/health answers without a key, and says the database is there', r.status === 200 && r.body.ok && r.body.db === true);
  r = await call(env, '/whoami');
  ok('no key: 401', r.status === 401);
  r = await call(env, '/whoami', { key: 'not-an-orca-key' });
  ok('something that is not an Orca key: 401', r.status === 401);
  r = await call(env, '/whoami', { key: OTHER });
  ok("someone else's Orca key: 403", r.status === 403);
  r = await call(env, '/whoami', { key: GOOD });
  ok('the allowed key: 200', r.status === 200 && r.body.ok);
  r = await call({ DB: fakeDb(), ALLOWED_KEYS: 'abc, ' + hash.toUpperCase() + ' ' }, '/whoami', { key: GOOD });
  ok('a list of allowed hashes, any case, spaces around', r.status === 200);
  r = await call({ DB: fakeDb() }, '/whoami', { key: GOOD });
  ok('no ALLOWED_KEYS set: everything but /health is refused (503)', r.status === 503);
  r = await call({ DB: fakeDb() }, '/health');
  ok('...and /health still answers', r.status === 200);
  ok('the hash matches Node\'s SHA-256', (await Wk.sha256Hex(GOOD)) === hash);
  r = await call(env, '/nope', { key: GOOD });
  ok('an unknown route: 404', r.status === 404);

  console.log('\nThe budget ledger');
  env = { DB: fakeDb(), ALLOWED_KEYS: hash };
  ok('a call under the cap is counted', (await Wk.spend(env, 'alphavantage')) === true && env.DB.usage.get(Wk.day() + '|alphavantage') === 1);
  for (let i = 0; i < Wk.CAPS.alphavantage - 1; i++) await Wk.spend(env, 'alphavantage');
  ok('up to the cap', env.DB.usage.get(Wk.day() + '|alphavantage') === Wk.CAPS.alphavantage);
  ok('the call past the cap is refused and not counted', (await Wk.spend(env, 'alphavantage')) === false && env.DB.usage.get(Wk.day() + '|alphavantage') === Wk.CAPS.alphavantage);
  ok('a service with no cap is always counted', (await Wk.spend(env, 'internal')) === true);
  ok('a model of a service shares the service\'s cap', (await Wk.spend(env, 'groq:gpt-oss-120b', Wk.CAPS.groq)) === true && (await Wk.spend(env, 'groq:gpt-oss-120b')) === false);
  await Wk.noteHealth(env, 'finnhub', true, 200, 120.4);
  const okAt = env.DB.health.get('finnhub').ok_at;
  await Wk.noteHealth(env, 'finnhub', false, 429, 80, 'rate limited');
  const h = env.DB.health.get('finnhub');
  ok('health keeps the last answer and when it last worked', h.ok === 0 && h.status === 429 && h.detail === 'rate limited' && h.ok_at === okAt && h.latency_ms === 80);
  r = await call(env, '/usage', { key: GOOD });
  ok('/usage lists today\'s counts with their caps, and health',
    r.status === 200 && r.body.usage.some((u) => u.service === 'alphavantage' && u.n === Wk.CAPS.alphavantage && u.cap === Wk.CAPS.alphavantage)
    && r.body.usage.some((u) => u.service === 'internal' && u.cap === null) && r.body.health.length === 1, JSON.stringify(r.body));
  ok('every cap is far under its free tier', Wk.CAPS.alphavantage < 25 && !Wk.CAPS.fred && Wk.CAPS.groq < 1000 && Wk.CAPS.tiingo < 1000);
  ok('/usage says which keys are set (and never shows them)', r.body.keys && r.body.keys.yahoo === true && r.body.keys.alpaca === false && !JSON.stringify(r.body).includes('"ak"'));
  const withAlpaca = await call(fullEnv(), '/usage', { key: GOOD });
  ok('BOATS reports the same existing Alpaca credentials, without exposing them',
    r.body.keys['alpaca-boats'] === false && withAlpaca.body.keys.alpaca === true
    && withAlpaca.body.keys['alpaca-boats'] === true && !JSON.stringify(withAlpaca.body.keys).includes('"ak"'));

  console.log('\nThe automatic debriefs (Batch 17)');
  {
    const e = { DB: fakeDb(), ALLOWED_KEYS: hash }, t = 1797600000000;
    const item = (tag, dueAt) => ({ tag, title: 'CPI Report', dueAt, prompt: 'Debrief it.', units: ['chatgpt', 'BAD unit', 7] });
    const post = (items) => call(e, '/debrief/plan', { key: GOOD, method: 'POST', body: { items } });
    ok('the plan is behind the Orca key: it names the watchlist\'s earnings', (await call(e, '/debrief/plan')).status === 401 && (await call(e, '/debrief/plan', { method: 'POST', body: { items: [] } })).status === 401);
    let p = await call(e, '/debrief/plan', { key: GOOD });
    ok('none yet: an empty plan', p.status === 200 && p.body.at === 0 && p.body.items.length === 0);
    p = await post([item('2026-12-19_bbb', t + 5), item('2026-12-18_aaa.ccc', t)]);
    ok('a plan is kept, soonest first, its unit list cleaned', p.body.changed === true && JSON.parse(e.DB.kv.get('debrief-plan')).map((x) => x.tag + x.units.join()).join() === '2026-12-18_aaa.cccchatgpt,2026-12-19_bbbchatgpt', e.DB.kv.get('debrief-plan'));
    const writes = e.DB.writes;
    p = await post([item('2026-12-18_aaa.ccc', t), item('2026-12-19_bbb', t + 5)]);
    ok('the same plan again writes nothing', p.body.changed === false && e.DB.writes === writes);
    const got = (await call(e, '/debrief/plan', { key: GOOD })).body;
    ok('Orca reads it whole, then only hears "same" until it changes', got.items.length === 2 && JSON.stringify((await call(e, '/debrief/plan?have=' + got.at, { key: GOOD })).body) === JSON.stringify({ ok: true, at: got.at, same: true }));
    const bad = [[{ tag: 'nope', dueAt: t, prompt: 'x' }], [item('2026-12-18_a', 'soon')], [{ ...item('2026-12-18_a', t), prompt: ' ' }], [item('2026-12-18_a', t), item('2026-12-18_a', t)], null];
    ok('a malformed plan is refused whole, and the last one stays', (await Promise.all(bad.map(post))).every((x) => x.status === 400) && JSON.parse(e.DB.kv.get('debrief-plan')).length === 2);
    ok('an empty plan is a real one: automatic debriefs turned off', (await post([])).body.changed === true && e.DB.kv.get('debrief-plan') === '[]');
  }

  console.log('\nCORS');
  r = await call(env, '/health', { origin: 'https://a1-priv.av1.workers.dev' });
  ok('TradeHub\'s origin is allowed', r.headers.get('access-control-allow-origin') === 'https://a1-priv.av1.workers.dev');
  r = await call(env, '/health', { origin: 'https://evil.example' });
  ok('another site gets no allow header', !r.headers.get('access-control-allow-origin'));
  r = await call(env, '/whoami', { origin: 'https://a1-priv.av1.workers.dev', method: 'OPTIONS' });
  ok('a preflight is answered without a key', r.status === 204 && /authorization/.test(r.headers.get('access-control-allow-headers') || ''));
  r = await call(env, '/whoami', { origin: 'https://a1-priv.av1.workers.dev' });
  ok('a refusal still carries the CORS header, so the page can read why', r.status === 401 && r.headers.get('access-control-allow-origin') === 'https://a1-priv.av1.workers.dev');

  console.log('\nQuotes: the fallback chain');
  W.reset(); PO.publicCom.reset();
  env = fullEnv();
  r = await call(env, '/quotes?symbols=nvda,AMD,nvda', { key: GOOD });
  ok('Alpaca answers first; symbols upper-cased and de-duplicated', r.status === 200 && Object.keys(r.body.quotes).sort().join() === 'AMD,NVDA' && r.body.quotes.NVDA.provider === 'alpaca', JSON.stringify(r.body));
  const qa = r.body.quotes.NVDA;
  ok('a quote is exactly the contract: price, t, heard, provider, realtime, delayMs (+ bid/ask/size)',
    qa.price > 0 && qa.t < NOW + 5000 && qa.heard >= NOW && qa.realtime === true && qa.delayMs === 0 && qa.bid === 49 && qa.ask === 51 && qa.size === 10 && !('label' in qa));
  ok('only Alpaca was asked', W.count('alpaca') === 1 && W.count('finnhub') === 0 && W.count('yahoo') === 0);
  W.reset(); env = fullEnv(); W.down.add('alpaca');
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('Alpaca down: Public.com answers', r.status === 200 && r.body.quotes.NVDA.provider === 'public' && r.body.quotes.NVDA.price === 60.5 && r.body.quotes.NVDA.realtime === true);
  W.down.add('public');
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('Public.com down too: Finnhub answers', r.status === 200 && r.body.quotes.NVDA.provider === 'finnhub' && r.body.quotes.NVDA.t === Math.floor((NOW - 3000) / 1000) * 1000);
  W.down.add('finnhub');
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  const qy = r.body && r.body.quotes && r.body.quotes.NVDA;
  ok('only Yahoo left: it answers, and says it is not real-time', r.status === 200 && qy.provider === 'yahoo' && qy.realtime === false && qy.delayMs === 0);
  ok('Yahoo\'s newest minute (after hours too) beats its older regular price', qy.price === 80.5);
  W.down.add('yahoo');
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('everyone down: 503 with the list tried, and no quote at all', r.status === 503 && !r.body.quotes
    && r.body.tried.map((t) => t.provider).join() === 'alpaca,public,finnhub,yahoo', JSON.stringify(r.body));
  // The overnight session (2026-12-07): no live feed carries it; prices come from free SIP minute bars, 15 minutes late.
  {
    const clock = Date.now, NIGHT = Date.UTC(2026, 11, 8, 7, 0, 0);   // Tuesday 02:00 New York
    W.reset(); env = fullEnv(); Date.now = () => NIGHT;
    try { r = await call(env, '/quotes?symbols=NVDA,QUIET', { key: GOOD }); } finally { Date.now = clock; }
    const qn = r.body.quotes && r.body.quotes.NVDA;
    ok('overnight: a stock\'s price is its newest SIP minute bar, marked delayed, never live', r.status === 200 && qn && qn.provider === 'alpaca-sip' && qn.price === 77.7
      && qn.realtime === false && qn.delayMs >= 15 * 60000 && qn.session === 'overnight', JSON.stringify(r.body));
    ok('...read from SIP up to the free plan\'s 15-minute edge, one call for all the symbols', W.nightAsk && W.nightAsk.feed === 'sip'
      && W.nightAsk.end <= NIGHT - 15 * 60000 && W.calls.filter((u) => u.includes('/v2/stocks/bars?symbols=')).length === 1);
    ok('...a stock with no overnight print keeps its last price', r.body.quotes.QUIET && r.body.quotes.QUIET.provider === 'alpaca');
    W.reset(); env = fullEnv(); Date.now = () => Date.UTC(2026, 11, 12, 7, 0, 0);   // Saturday 02:00: no session
    try { r = await call(env, '/quotes?symbols=NVDA,AMD', { key: GOOD }); } finally { Date.now = clock; }
    ok('...and a weekend night asks nothing extra', r.status === 200 && !W.calls.some((u) => u.includes('/v2/stocks/bars?symbols=')) && r.body.quotes.NVDA.provider === 'alpaca');
  }
  W.reset();
  r = await call({ DB: fakeDb(), ALLOWED_KEYS: hash }, '/quotes?symbols=NVDA', { key: GOOD });
  ok('no keys set: the keyed sources are passed over as "no key", Yahoo answers', r.status === 200 && r.body.quotes.NVDA.provider === 'yahoo'
    && r.body.tried.filter((t) => t.error === 'no key').length === 3 && W.count('alpaca') === 0);
  W.reset(); env = fullEnv();
  r = await call(env, '/quotes?symbols=NVDA,%5EVIX', { key: GOOD });
  ok('an index (^VIX) goes to Yahoo while the stock stays with Alpaca', r.body.quotes['^VIX'].provider === 'yahoo' && r.body.quotes.NVDA.provider === 'alpaca');
  r = await call(env, '/quotes?symbols=' + Array.from({ length: 61 }, (_, i) => 'S' + i).join(','), { key: GOOD });
  ok('more than 60 symbols: 400', r.status === 400);
  r = await call(env, '/quotes?symbols=NV%3BDA', { key: GOOD });
  ok('a symbol that is not one: 400', r.status === 400);
  r = await call(env, '/quotes?symbols=NVDA');
  ok('/quotes needs the key', r.status === 401);

  console.log('\nThe skip window, caps and retries');
  W.reset(); PO.publicCom.reset(); env = fullEnv(); W.down.add('alpaca');
  for (let i = 0; i < 3; i++) await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('Alpaca failed three times in a row', W.count('alpaca') === 3 && env.DB.health.get('alpaca').fails === 3 && env.DB.health.get('alpaca').skip_until > NOW);
  await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('...so the fourth request does not ask it at all', W.count('alpaca') === 3);
  W.down.delete('alpaca');
  env.DB.health.get('alpaca').skip_until = Date.now() - 1;
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('after the five minutes it is asked again, and an answer clears its failures', r.body.quotes.NVDA.provider === 'alpaca' && env.DB.health.get('alpaca').fails === 0 && env.DB.health.get('alpaca').skip_until === null);
  W.reset(); env = fullEnv();
  env.DB.usage.set(Wk.day() + '|alpaca', Wk.CAPS.alpaca);
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('Alpaca at its daily cap: not asked, the next source answers', W.count('alpaca') === 0 && r.body.quotes.NVDA.provider === 'public'
    && /cap/.test(r.body.tried[0].error));
  W.reset(); env = fullEnv(); W.status.alpaca = 429; W.retryAfter = 0;
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('a 429 with Retry-After is tried once more, and that answer is used', W.count('alpaca') === 2 && r.body.quotes.NVDA.provider === 'alpaca');
  W.reset(); env = fullEnv(); W.status.alpaca = 429; W.retryAfter = 30;
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('a Retry-After over 2 s is not waited for: straight to the next source', W.count('alpaca') === 1 && r.body.quotes.NVDA.provider === 'public');
  W.reset(); PO.publicCom.reset(); env = fullEnv(); W.down.add('alpaca');
  await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  await call(env, '/quotes?symbols=AMD', { key: GOOD });
  ok('Public.com\'s access token and account are fetched once and kept', W.count('access-tokens') === 1 && W.count('/trading/account') === 1 && W.count('/marketdata/acct1/quotes') === 2);
  r = await call(env, '/usage', { key: GOOD });
  const pubH = r.body.health.find((x) => x.provider === 'public');
  // 2026-12-11: a good provider whose stored row is good and under HEALTH_EVERY_MS old is not written again (D1 writes), so
  // a later request's answer times may not be stored; the first request's are.
  ok('each provider\'s answer times are kept (last 15) and /usage gives their median', JSON.parse(env.DB.kv.get('lat:public')).length >= 1 && Number.isFinite(pubH.median_ms));
  ok('every call was counted in the ledger', env.DB.usage.get(Wk.day() + '|public') === 4 && env.DB.usage.get(Wk.day() + '|alpaca') === 2);
  {
    const healthWrites = () => env.DB.health.get('public').at;
    const before = healthWrites();
    await call(env, '/quotes?symbols=MSFT', { key: GOOD });
    ok('a good answer within a minute of a good stored row writes no health row', healthWrites() === before);
    env.DB.health.get('public').at -= Wk.HEALTH_EVERY_MS;
    await call(env, '/quotes?symbols=MSFT', { key: GOOD });
    ok('...and after the minute it writes one', healthWrites() > before - Wk.HEALTH_EVERY_MS);
  }

  W.reset(); W.down.add('alpaca'); W.status.public = 401;
  r = await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('Public.com refuses its token (401): a new token is fetched and the quote asked again', r.body.quotes.NVDA.provider === 'public'
    && W.count('access-tokens') === 1 && W.count('/marketdata/acct1/quotes') === 2);

  console.log('\nOne row per provider, and a cap is not a failure');
  W.reset(); PO.finnhub.reset(); env = fullEnv(); W.down.add('alpaca'); W.down.add('public');
  const syms25 = Array.from({ length: 25 }, (_, i) => 'F' + String.fromCharCode(65 + i));
  r = await call(env, '/quotes?symbols=' + syms25.join(','), { key: GOOD });
  ok('Finnhub answers at most 10 symbols a request (free: 60 calls a minute); Yahoo takes the rest', W.count('finnhub') === 10
    && Object.values(r.body.quotes).filter((x) => x.provider === 'finnhub').length === 10 && Object.values(r.body.quotes).filter((x) => x.provider === 'yahoo').length === 15);
  const lastBatch = env.DB.batches[env.DB.batches.length - 1];
  ok('...and those 10 calls are written as one usage row and one health row (not 20)', env.DB.usage.get(Wk.day() + '|finnhub') === 10 && lastBatch <= 4 * 2 + 2, lastBatch);
  for (let i = 0; i < 4; i++) await call(env, '/quotes?symbols=' + syms25.slice(0, 10).join(','), { key: GOOD });
  r = await call(env, '/quotes?symbols=ZZ', { key: GOOD });
  ok('past 50 Finnhub calls in a minute, the instance stops asking it', W.count('finnhub') === 50 && r.body.tried.some((t) => t.provider === 'finnhub' && /per-minute/.test(t.error)));
  W.reset(); PO.finnhub.reset(); env = fullEnv();
  env.DB.health.set('alpaca', { provider: 'alpaca', ok: 0, fails: 2, at: 1, skip_until: null });
  env.DB.usage.set(Wk.day() + '|alpaca', Wk.CAPS.alpaca);
  await call(env, '/quotes?symbols=NVDA', { key: GOOD });
  ok('a provider at its cap is passed over without adding a failure', env.DB.health.get('alpaca').fails === 2 && W.count('alpaca') === 0);
  const DT = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'data.js')).href);
  ok('intraday bars someone else served because Alpaca refused are never "complete" (so never kept for good)', DT.alpacaRefused([{ provider: 'alpaca', error: 'HTTP 429' }, { provider: 'yahoo', answered: 9 }]) && DT.alpacaRefused([{ provider: 'alpaca', error: 'failing, skipped until x' }])
    && !DT.alpacaRefused([{ provider: 'alpaca', error: 'no bars' }]) && !DT.alpacaRefused([{ provider: 'alpaca', error: 'no key' }]) && !DT.alpacaRefused([{ provider: 'alpaca', answered: 5 }]) && !DT.alpacaRefused([]));
  const LG = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'ledger.js')).href);
  let led = await LG.Ledger.load(env);
  ok('...and reads "at its daily cap", not "failing"', led.blocked('alpaca') === 'at its daily cap');
  env = fullEnv();
  env.DB.health.set('tiingo', { provider: 'tiingo', ok: 0, fails: 2, at: 1, skip_until: null });
  env.DB.usage.set(Wk.day() + '|tiingo', Wk.CAPS.tiingo - 1);
  led = await LG.Ledger.load(env);
  ok('a batch of calls that would pass the cap is refused', led.spend('tiingo', 5) === false);
  await led.flush();
  const th = env.DB.health.get('tiingo');
  ok('...the skip window opens, the failure count stays where it was', th.fails === 2 && th.skip_until > Date.now() && /cap/.test(th.detail));
  led = await LG.Ledger.load(env);
  ok('...and the skip reads "at its cap"', led.blocked('tiingo').startsWith('at its cap'));

  console.log('\nStream keys');
  env = fullEnv();
  r = await call(env, '/stream-keys');
  ok('refused without the key', r.status === 401 && !JSON.stringify(r.body).includes('"as"'));
  r = await call(env, '/stream-keys', { key: OTHER });
  ok('refused with another key', r.status === 403);
  r = await call(env, '/stream-keys', { key: GOOD });
  ok('with the key and no data key: no Alpaca stream (never the trading key, AQ8), the Finnhub key, never cached', r.status === 200 && r.body.alpaca === null && !JSON.stringify(r.body).includes('"ak"') && !JSON.stringify(r.body).includes('"as"') && r.body.finnhub.key === 'fk'
    && r.headers.get('cache-control') === 'no-store');
  env = { ...fullEnv(), ALPACA_DATA_KEY: 'dk', ALPACA_DATA_SECRET: 'ds' };
  r = await call(env, '/stream-keys', { key: GOOD });
  ok('with a data-only key set: the page gets it, and the trading key never leaves the worker (Batch 4 T0)', r.status === 200 && r.body.alpaca.key === 'dk' && r.body.alpaca.secret === 'ds' && r.body.alpaca.tradeKey === false
    && !JSON.stringify(r.body).includes('"ak"') && !JSON.stringify(r.body).includes('"as"'));
  r = await call({ DB: fakeDb(), ALLOWED_KEYS: hash }, '/stream-keys', { key: GOOD });
  ok('a key not set comes back as null', r.body.alpaca === null && r.body.finnhub === null);

  console.log('\nBars');
  W.reset(); env = fullEnv();
  r = await call(env, '/bars?symbol=NVDA&tf=1d&from=2015-06-01&to=2016-03-01', { key: GOOD });
  const yUrls = W.calls.filter((u) => u.includes('/chart/'));
  ok('daily before 2016 comes from Yahoo, after from Alpaca, joined', r.status === 200 && r.body.provider === 'yahoo+alpaca' && r.body.complete === true, JSON.stringify(r.body).slice(0, 300));
  ok('a Yahoo daily request always carries period1 and period2 (never range=max)', yUrls.length > 0 && yUrls.every((u) => /period1=\d+/.test(u) && /period2=\d+/.test(u) && !/range=/.test(u)));
  const bs = r.body.bars;
  ok('no doubles, oldest first, every bar stamped 00:00 New York', bs.every((b, i) => i === 0 || b.t > bs[i - 1].t) && bs.every((b) => T.nyClock(b.t).minutes === 0));
  ok('the join has no gap at the seam', bs.some((b) => T.nyDate(b.t) === '2015-12-31') && bs.some((b) => T.nyDate(b.t) === '2016-01-04'));
  ok('bars_meta records what history is known', env.DB.meta.get('NVDA|1d').first_t === bs[0].t && r.body.known.last_t === bs[bs.length - 1].t);
  // The newest bar moves on every read of a live chart: stored once a day (D1's rows written, 2026-12-26), still answered.
  const m0 = env.DB.meta.get('NVDA|1d'), rNew = { ...m0, last_t: m0.last_t - 3600_000 }, rOld = { ...m0, last_t: m0.last_t - 3 * 86400_000 };
  env.DB.meta.set('NVDA|1d', rNew);
  r = await call(env, '/bars?symbol=NVDA&tf=1d&from=2015-06-01&to=2016-03-01', { key: GOOD });
  ok('bars_meta: an hour newer writes nothing, and the answer has the newest bar', env.DB.meta.get('NVDA|1d') === rNew && r.body.known.last_t === m0.last_t, JSON.stringify(r.body.known));
  env.DB.meta.set('NVDA|1d', rOld);
  await call(env, '/bars?symbol=NVDA&tf=1d&from=2015-06-01&to=2016-03-01', { key: GOOD });
  ok('...a day or more newer is stored', env.DB.meta.get('NVDA|1d').last_t === m0.last_t);
  W.reset(); W.down.add('alpaca');
  r = await call(env, '/bars?symbol=NVDA&tf=1d&from=2024-01-01&to=2024-03-01', { key: GOOD });
  ok('Alpaca down: Yahoo serves the whole range', r.status === 200 && r.body.provider === 'yahoo' && r.body.bars.length > 30);
  W.down.add('yahoo');
  r = await call(env, '/bars?symbol=NVDA&tf=1d&from=2024-01-01&to=2024-03-01', { key: GOOD });
  ok('Alpaca and Yahoo down: Tiingo, the second source for history', r.status === 200 && r.body.provider === 'tiingo');
  W.down.add('tiingo');
  r = await call(env, '/bars?symbol=NVDA&tf=1d&from=2024-01-01&to=2024-03-01', { key: GOOD });
  ok('everyone down: 503', r.status === 503);
  W.reset(); env = fullEnv();
  r = await call(env, '/bars?symbol=NVDA&tf=1w&from=2024-01-01&to=2024-03-01', { key: GOOD });
  ok('weekly bars are built from daily ones, each stamped on its Monday', r.status === 200 && r.body.bars.length >= 8 && r.body.bars.every((b) => T.nyClock(b.t).dow === 1));
  r = await call(env, '/bars?symbol=NVDA&tf=1mo&from=2023-01-01&to=2024-01-01', { key: GOOD });
  ok('monthly bars start on the 1st', r.body.bars.length >= 12 && r.body.bars.every((b) => T.nyDate(b.t).endsWith('-01')));
  const wk = r.body.bars[0];
  ok('an aggregated bar keeps first open, highest high, lowest low, last close, total volume', wk.h >= wk.o && wk.l <= wk.c && wk.v > 1000);
  W.reset();
  r = await call(env, `/bars?symbol=NVDA&tf=1m&from=${NOW - 3600000}&to=${NOW}`, { key: GOOD });
  const feeds = W.calls.filter((u) => u.includes('alpaca')).map((u) => new URL(u).searchParams.get('feed'));
  ok('intraday up to now: SIP for history, IEX for the newest 15 minutes', r.status === 200 && feeds.includes('sip') && feeds.includes('iex') && r.body.provider === 'alpaca');
  ok('...and the two meet without doubles', r.body.bars.every((b, i, a) => i === 0 || b.t > a[i - 1].t));
  W.reset();
  r = await call(env, `/bars?symbol=NVDA&tf=4h&from=${NOW - 3 * DAY}&to=${NOW}`, { key: GOOD });
  // 2026-12-07 (the 23-hour market): overnight hours get their own 20:00 and 00:00 buckets, as the page builds them,
  // never folded into 04:00 or 16:00.
  ok('4-hour bars are built from hourly ones on New York 00/04/08/12/16/20, overnight hours in their own buckets', r.status === 200 && r.body.bars.length > 0
    && r.body.bars.every((b) => [0, 240, 480, 720, 960, 1200].includes(T.nyClock(b.t).minutes))
    && [240, 480, 720, 960].every((m) => r.body.bars.some((b) => T.nyClock(b.t).minutes === m)), JSON.stringify(r.body.bars.slice(0, 3).map((b) => T.nyClock(b.t))));
  ok('...and a 4-hour bar holds only its own four hours (no 8-hour 04:00 or 16:00 bar)', r.body.bars.every((b) => b.v <= 4 * 1000), JSON.stringify(r.body.bars.map((b) => b.v)));
  W.reset();
  const nightRoute = `/bars?symbol=NVDA&tf=4h&night=1&from=${NOW - 3 * DAY}&to=${NOW}`;
  r = await call(env, nightRoute, { key: GOOD });
  const boats = W.calls.filter((u) => u.includes('feed=boats'));
  ok('Night keeps the 00:00 and 20:00 buckets and follows the delay', r.status === 200 && r.body.night === 'delayed'
    && r.body.bars.some((b) => T.nyClock(b.t).minutes === 0) && r.body.bars.some((b) => T.nyClock(b.t).minutes === 1200)
    && boats.length === 1 && Date.parse(new URL(boats[0]).searchParams.get('end')) <= NOW - 15 * 60_000);
  W.reset();
  r = await call(env, `/bars?symbol=NVDA&tf=1h&night=1&from=${NOW - 3 * DAY}&to=${NOW - DAY}`, { key: GOOD });
  const nightHours = r.body.bars.filter((b) => { const m = T.nyClock(b.t).minutes; return m < 240 || m >= 1260; });
  ok('overnight: the exchanges\' own SIP bars win over Blue Ocean\'s (one venue) where both have the hour', r.status === 200 && nightHours.length > 0 && nightHours.every((b) => b.v === 1000), JSON.stringify(nightHours.slice(0, 2)));
  W.reset(); env = fullEnv(); W.status['alpaca-boats'] = 403;
  r = await call(env, nightRoute, { key: GOOD });
  ok('An overnight entitlement refusal keeps the main chart bars and says they lack overnight coverage', r.status === 200
    && r.body.night === 'unavailable' && !r.body.complete && r.body.provider === 'alpaca' && r.body.bars.length > 0,
  JSON.stringify({ status: r.status, night: r.body?.night, provider: r.body?.provider, error: r.body?.error, tried: r.body?.tried }));
  W.reset(); W.down.add('alpaca');
  r = await call(env, `/bars?symbol=NVDA&tf=1m&from=${NOW - 40 * DAY}&to=${NOW}`, { key: GOOD });
  ok('Yahoo keeps 30 days of 1-minute bars: asked further back, it says the answer is incomplete', r.status === 200 && r.body.provider === 'yahoo' && r.body.complete === false);
  // Bar requests only (they carry includePrePost); the split lookup (lib/splits.js, 2026-11-20) reads three years of events, no bars.
  ok('...and asks at most 8 days a request', W.calls.filter((u) => u.includes('/chart/') && u.includes('includePrePost')).every((u) => { const q = new URL(u).searchParams; return q.get('period2') - q.get('period1') <= 7 * 86400 + 1; }));
  r = await call(env, '/bars?symbol=NVDA&tf=2h', { key: GOOD });
  ok('an unknown timeframe: 400', r.status === 400);
  r = await call(env, `/bars?symbol=NVDA&tf=1m&from=${NOW - 90 * DAY}`, { key: GOOD });
  ok('more 1-minute bars than one request may ask for: 400', r.status === 400);
  W.reset(); env = fullEnv();
  const adj = await call(env, '/bars?symbol=NVDA&tf=1d&from=2014-06-01&to=2014-06-20', { key: GOOD });
  const raw = await call(env, '/bars?symbol=NVDA&tf=1d&from=2014-06-01&to=2014-06-20&adj=0', { key: GOOD });
  const before = (x) => x.body.bars.find((b) => T.nyDate(b.t) === '2014-06-06'), after = (x) => x.body.bars.find((b) => T.nyDate(b.t) === '2014-06-10');
  ok('raw bars (adj=0) undo the split before it, and leave bars after it alone', Math.abs(before(raw).c / before(adj).c - 7) < 1e-9 && after(raw).c === after(adj).c);
  ok('closed RAW history is cacheable for good', raw.headers.get('cache-control').includes('immutable'));
  ok('closed split-adjusted history only for a day (a split re-adjusts it)', adj.headers.get('cache-control') === 'public, max-age=86400');
  ok('the open month is never kept long', !(await call(env, `/bars?symbol=NVDA&tf=1d&from=${NOW - 5 * DAY}`, { key: GOOD })).headers.get('cache-control').includes('immutable'));
  W.reset(); W.down.add('alpaca'); W.down.add('yahoo');
  r = await call(env, '/bars?symbol=NVDA&tf=1d&from=2024-01-01&to=2024-01-31', { key: GOOD });
  ok('Tiingo\'s bars land on their own date (it stamps 00:00 UTC, the evening before in New York)', r.body.bars.length === 1 && T.nyDate(r.body.bars[0].t) === '2024-01-02' && T.nyClock(r.body.bars[0].t).minutes === 0);
  W.reset(); W.down.add('alpaca');
  r = await call(env, `/bars?symbol=NVDA&tf=5m&from=${NOW - 90 * DAY}`, { key: GOOD });
  ok('a clipped 5-minute range asks Yahoo once, never with period1 = period2', r.status === 200
    && W.calls.filter((u) => u.includes('/chart/')).every((u) => { const q = new URL(u).searchParams; return Number(q.get('period2')) > Number(q.get('period1')); }));

  // Batch 11 E2: the PC's batched top-ups.
  W.reset();
  env = fullEnv();
  r = await call(env, `/bars/many?symbols=NVDA,AAPL,MSFT,%5EVIX&tf=5m&from=${NOW - 2 * 3600000}`, { key: GOOD });
  ok('/bars/many: every stock in one SIP call and one IEX call, indexes left out', r.status === 200 && W.count('/v2/stocks/bars?symbols=') === 2
    && Object.keys(r.body.bars).sort().join() === 'AAPL,MSFT,NVDA' && r.body.bars.NVDA.length > 0, JSON.stringify([r.status, W.count('/v2/stocks/bars?symbols='), r.body && Object.keys(r.body.bars || {})]));
  ok('...counted in the ledger, never cached', env.DB.usage.get(Wk.day() + '|alpaca') === 2 && r.headers.get('cache-control') === 'no-store', JSON.stringify([...env.DB.usage]));
  r = await call(env, '/bars/many?symbols=NVDA&tf=5m');
  ok('...needs the key', r.status === 401, r.status);
  r = await call(env, `/bars/many?symbols=NVDA&tf=1d&from=${NOW - DAY}`, { key: GOOD });
  ok('...intraday only', r.status === 400);
  r = await call(env, `/bars/many?symbols=NVDA&tf=5m&from=${NOW - 30 * DAY}`, { key: GOOD });
  ok('...a top-up, not a history (7 days at most)', r.status === 400);
  r = await call(env, `/bars/many?symbols=${Array.from({ length: 41 }, (_, i) => 'S' + String.fromCharCode(65 + (i % 26)) + i).join(',')}&tf=5m`, { key: GOOD });
  ok('...40 stocks at most', r.status === 400);
  env.DB.usage.set(Wk.day() + '|alpaca', Math.floor(Wk.CAPS.alpaca * 0.7));
  W.reset();
  r = await call(env, `/bars/many?symbols=NVDA&tf=5m&from=${NOW - 3600000}&lane=cortex`, { key: GOOD });
  const lane1 = r.status;
  r = await call(env, `/bars?symbol=NVDA&tf=5m&from=${NOW - 3600000}&lane=cortex`, { key: GOOD });
  ok('the Helios lane stops at 70% of Alpaca\'s day (both routes), asking Alpaca nothing', lane1 === 429 && r.status === 429 && W.count('data.alpaca.markets') === 0, JSON.stringify([lane1, r.status]));
  r = await call(env, `/bars?symbol=NVDA&tf=5m&from=${NOW - 3600000}`, { key: GOOD });
  ok('...while the charts still read', r.status === 200 && W.count('data.alpaca.markets') > 0);

  console.log('\nThe worker\'s bar helpers');
  ok('New York midnight in winter and summer', T.nyMidnight('2026-01-15') === Date.UTC(2026, 0, 15, 5) && T.nyMidnight('2026-07-15') === Date.UTC(2026, 6, 15, 4));
  ok('...and on both days the clocks change', T.nyMidnight('2026-03-08') === Date.UTC(2026, 2, 8, 5) && T.nyMidnight('2026-11-01') === Date.UTC(2026, 10, 1, 4));
  ok('the New York month starts where it should', T.nyMonthStart(Date.UTC(2026, 10, 1, 3)) === T.nyMidnight('2026-10-01'));
  ok('mergeBars keeps the later source for a time', B.mergeBars([{ t: 1, c: 1 }], [{ t: 1, c: 2 }, { t: 0, c: 0 }]).map((b) => b.c).join() === '0,2');
  ok('a bar with a missing price is dropped; missing volume is 0', B.bar(1, 1, 2, 0.5, null, 5) === null && B.bar(1, 1, 2, 0.5, 1.5, null).v === 0);

  console.log('\nCorrections');
  env = fullEnv();
  r = await call(env, '/corrections', { key: GOOD, method: 'POST', body: { items: [{ kind: 'quote', symbol: 'NVDA', field: 'price', old_v: 190, new_v: 168.9, source: 'finnhub', note: 'outlier' }] } });
  ok('a batch of corrections is written', r.status === 200 && r.body.added === 1 && env.DB.corrections.length === 1 && env.DB.corrections[0].source === 'finnhub');
  r = await call(env, '/corrections', { key: GOOD, method: 'POST', body: { items: Array.from({ length: 51 }, () => ({ kind: 'quote' })) } });
  ok('more than 50 at once: 400', r.status === 400);
  r = await call(env, '/corrections', { key: GOOD });
  ok('the log reads back, newest first', r.status === 200 && r.body.corrections.length === 1 && r.body.corrections[0].symbol === 'NVDA');
  r = await call(env, '/corrections', { method: 'POST', body: { items: [{ kind: 'quote' }] } });
  ok('writing corrections needs the key', r.status === 401);

  console.log('\nThe market snapshot');
  env = fullEnv();
  const snap = (o) => Object.assign({ v: 1, day: '2026-11-10', slot: 'close', due: Date.parse('2026-11-10T21:10:00Z'), at: Date.parse('2026-11-10T21:12:00Z'), by: 'runner', rows: { SPY: { c: 600 } }, regime: { label: 'Constructive', parts: {} } }, o);
  r = await call(env, '/snapshot', { key: GOOD });
  ok('no snapshot yet: null, not an error', r.status === 200 && r.body.snapshot === null && r.body.watchlist === null);
  r = await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap() } });
  ok('a snapshot is kept under its day and slot, in one write', r.status === 200 && r.body.slot === 'close' && env.DB.snapshots.size === 1);
  await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ slot: 'nightly', due: Date.parse('2026-11-11T01:30:00Z'), by: 'page', rows: { SPY: { c: 601 } } }) } });
  await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ day: '2026-11-11', slot: 'premarket', due: Date.parse('2026-11-11T13:30:00Z'), rows: { SPY: { c: 602 } } }) } });
  r = await call(env, '/snapshot?day=2026-11-10', { key: GOOD });
  ok('day= gives the newest slot of that day', r.body.snapshot.slot === 'nightly' && r.body.snapshot.rows.SPY.c === 601 && r.body.snapshot.by === 'page');
  r = await call(env, '/snapshot?day=2026-11-10&slot=close', { key: GOOD });
  ok('day= and slot= give exactly that one', r.body.snapshot.slot === 'close' && r.body.snapshot.rows.SPY.c === 600);
  r = await call(env, '/snapshot?day=2026-11-11&slot=midday', { key: GOOD });
  ok('...or null when that slot was never built', r.status === 200 && r.body.snapshot === null);
  r = await call(env, '/snapshot?day=2026-11-14', { key: GOOD });
  ok('a day with no build of its own shows the newest before it', r.body.snapshot.day === '2026-11-11' && r.body.snapshot.slot === 'premarket');
  r = await call(env, '/snapshot', { key: GOOD });
  ok('no day: the newest of all', r.body.snapshot.rows.SPY.c === 602);
  await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ rows: { SPY: { c: 599 } } }) } });
  r = await call(env, '/snapshot?day=2026-11-10&slot=close', { key: GOOD });
  ok('a second build of a slot replaces the first', env.DB.snapshots.size === 3 && r.body.snapshot.rows.SPY.c === 599);
  const refused = [];
  for (const bad of [{ day: 'today' }, { slot: 'lunch' }, { rows: null }, { regime: null }, { at: 'x' }, { day: '2099-01-02' }]) {
    refused.push((await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap(bad) } })).status);
  }
  ok('a wrong day, slot, shape or a slot not yet due is refused', refused.every((x) => x === 400), refused.join());
  await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ day: '2026-11-09', slot: 'premarket', due: Date.parse('2026-11-11T20:00:00Z'), rows: { SPY: { c: 1 } } }) } });
  r = await call(env, '/snapshot?day=2026-11-11', { key: GOOD });
  ok('the sender\'s due is not trusted: it is worked out from day and slot', r.body.snapshot.day === '2026-11-11' && env.DB.snapshots.get('2026-11-09|premarket').due === Date.parse('2026-11-09T13:30:00Z'));
  env.DB.snapshots.delete('2026-11-09|premarket');
  // 2026-12-08: a build every half hour; the next day's premarket deletes the day before's half-hour builds only.
  env.DB.snapshots.set('2026-11-11|h1030', { day: '2026-11-11', slot: 'h1030', due: Wk.slotDue('2026-11-11', 'h1030'), at: 1, by: 'runner', body: '{}' });
  env.DB.snapshots.set('2026-11-11|close', { day: '2026-11-11', slot: 'close', due: Wk.slotDue('2026-11-11', 'close'), at: 1, by: 'runner', body: '{}' });
  await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ day: '2026-11-12', slot: 'h1100' }) } });
  ok('a half-hour build is kept under its slot', env.DB.snapshots.has('2026-11-12|h1100') && env.DB.snapshots.has('2026-11-11|h1030'));
  await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ day: '2026-11-13', slot: 'premarket' }) } });
  ok('the next premarket deletes the past days\' half-hour builds and keeps the premarket, close and nightly', !env.DB.snapshots.has('2026-11-12|h1100') && !env.DB.snapshots.has('2026-11-11|h1030')
    && env.DB.snapshots.has('2026-11-11|close') && env.DB.snapshots.has('2026-11-11|premarket') && env.DB.snapshots.has('2026-11-10|nightly') && env.DB.snapshots.has('2026-11-13|premarket'));
  ok('slot names for people', Wk.slotText('h1330') === '1:30 PM ET' && Wk.slotText('midday') === '12:30 PM ET' && Wk.slotText('premarket') === 'pre-market');
  for (const k of ['2026-11-11|close', '2026-11-13|premarket']) env.DB.snapshots.delete(k);
  ok('slotDue is New York time, summer and winter', Wk.slotDue('2026-11-12', 'close') === Date.parse('2026-11-12T21:10:00Z') && Wk.slotDue('2026-07-14', 'nightly') === Date.parse('2026-07-15T00:30:00Z'));
  r = await call(env, '/snapshot/claim', { key: GOOD, method: 'POST', body: { day: '2026-11-12', slot: 'midday' } });
  ok('the first device to claim a missing slot may build it', r.status === 200 && r.body.granted === true);
  r = await call(env, '/snapshot/claim', { key: GOOD, method: 'POST', body: { day: '2026-11-12', slot: 'midday' } });
  ok('...a second one, within ten minutes, may not', r.body.granted === false);
  r = await call(env, '/snapshot/claim', { key: GOOD, method: 'POST', body: { day: '2026-11-12', slot: 'close' } });
  ok('...another slot is its own claim', r.body.granted === true);
  env.DB.kvAt.set('snapshot-lease:midday', Date.now() - Wk.CLAIM_MS - 1);
  r = await call(env, '/snapshot/claim', { key: GOOD, method: 'POST', body: { day: '2026-11-12', slot: 'midday' } });
  ok('...and a claim older than ten minutes (a device that gave up) can be taken over', r.body.granted === true);
  r = await call(env, '/snapshot/claim', { key: GOOD, method: 'POST', body: { day: 'x', slot: 'midday' } });
  ok('a claim without a real day and slot: 400', r.status === 400);
  r = await call(env, '/snapshot/claim', { method: 'POST', body: { day: '2026-11-12', slot: 'midday' } });
  ok('claiming needs the key', r.status === 401);
  r = await call(env, '/snapshot', { key: GOOD, method: 'POST', body: { snapshot: snap({ pad: 'x'.repeat(Wk.SNAPSHOT_MAX) }) } });
  ok('a snapshot over the size limit: 413', r.status === 413 && env.DB.snapshots.size === 3);
  r = await call(env, '/snapshot?day=nope', { key: GOOD });
  ok('a day that is not a date: 400', r.status === 400);
  r = await call(env, '/snapshot', { method: 'POST', body: { snapshot: snap() } });
  ok('writing a snapshot needs the key', r.status === 401);
  r = await call(env, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['nvda', 'AMD', 'NVDA', 'not a symbol!', 'BRK.B'] } });
  ok('the watchlist is kept, cleaned', r.status === 200 && r.body.symbols.join() === 'NVDA,AMD,BRK.B');
  r = await call(env, '/snapshot', { key: GOOD });
  ok('...and comes back with the snapshot, for the runner', r.body.watchlist.join() === 'NVDA,AMD,BRK.B');
  r = await call(env, '/watchlist', { key: GOOD, method: 'POST', body: {} });
  ok('a watchlist with no symbols list: 400', r.status === 400);
  // quant-bot reads it with the shared CORTEX_SECRET (Helios trades the current watchlist).
  const cortexWl = (secret) => Wk.default.fetch(new Request('https://quant-api.test/cortex/watchlist', { headers: secret ? { 'x-cortex-secret': secret } : {} }), { ...env, CORTEX_SECRET: 's3cret' }, {}).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) }));
  r = await cortexWl('s3cret');
  ok('quant-bot reads the watchlist with the cortex secret', r.status === 200 && r.body.symbols.join() === 'NVDA,AMD,BRK.B' && Number.isFinite(r.body.at), r.body);
  r = await cortexWl('wrong');
  ok('...and not without it', r.status === 401 && (await cortexWl(null)).status === 401);

  console.log('\nDrawings and alerts (the Charts tab)');
  env = fullEnv();
  r = await call(env, '/drawings?symbol=NVDA', { key: GOOD });
  ok('no drawings yet: an empty list, not an error', r.status === 200 && Array.isArray(r.body.drawings) && !r.body.drawings.length && r.body.at === null);
  const line = { id: 'd1', kind: 'trend', pts: [{ t: 1, p: 100 }, { t: 2, p: 110 }] };
  r = await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'nvda', drawings: [line, { id: 'd2', kind: 'hline', pts: [{ t: 1, p: 95 }] }] } });
  ok('drawings are kept per symbol, in one write', r.status === 200 && r.body.n === 2 && env.DB.drawings.size === 1 && env.DB.drawings.has('NVDA'));
  r = await call(env, '/drawings?symbol=NVDA', { key: GOOD });
  ok('...and come back as sent', r.body.drawings.length === 2 && r.body.drawings[0].kind === 'trend' && r.body.drawings[0].pts[1].p === 110 && r.body.at > 0);
  r = await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'NVDA', drawings: [line] } });
  ok('a second save replaces the first', (await call(env, '/drawings?symbol=NVDA', { key: GOOD })).body.drawings.length === 1);
  const badDraw = [];
  badDraw.push((await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'NVDA', drawings: 'x' } })).status);
  badDraw.push((await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'not a symbol!', drawings: [] } })).status);
  badDraw.push((await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'NVDA', drawings: [{ kind: 'trend' }] } })).status);
  badDraw.push((await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'NVDA', drawings: Array.from({ length: 201 }, () => line) } })).status);
  badDraw.push((await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'NVDA', drawings: [{ kind: 'text', pts: [], text: 'x'.repeat(70000) }] } })).status);
  ok('refused: not a list, a bad symbol, a drawing with no points, 201 drawings, over 64 KB', badDraw.join() === '400,400,400,400,413', badDraw.join());
  ok('drawings need the key', (await call(env, '/drawings?symbol=NVDA')).status === 401);
  await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'AMD', drawings: [line] } });
  await call(env, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['NVDA'] } });
  ok('a symbol taken off the watchlist has its drawings marked, not deleted', env.DB.drawings.get('AMD').gone_at > 0 && env.DB.drawings.get('NVDA').gone_at == null);
  await call(env, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['NVDA', 'AMD'] } });
  ok('...put back in time, it keeps them', env.DB.drawings.get('AMD').gone_at == null);
  await call(env, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['NVDA'] } });
  env.DB.drawings.get('AMD').gone_at = Date.now() - 31 * DAY;
  await call(env, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['NVDA'] } });
  ok('...gone 30 days, they are deleted', !env.DB.drawings.has('AMD') && env.DB.drawings.has('NVDA'));
  await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'SPY', drawings: [line] } });
  await call(env, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['NVDA'] } });
  await call(env, '/drawings', { key: GOOD, method: 'PUT', body: { symbol: 'SPY', drawings: [line, line] } });
  ok('a symbol off the watchlist that is still drawn on is unmarked by the save', env.DB.drawings.get('SPY').gone_at == null);
  const noTable = fullEnv(); const prep = noTable.DB.prepare;
  noTable.DB.prepare = (sql) => (/drawings/.test(sql) ? { bind: () => ({ run: async () => { throw new Error('no such table: drawings'); } }) } : prep(sql));
  r = await call(noTable, '/watchlist', { key: GOOD, method: 'POST', body: { symbols: ['NVDA'] } });
  ok('a database without the drawings table still keeps the watchlist', r.status === 200 && noTable.DB.kv.get('watchlist') === '["NVDA"]');

  // The alert rules' routes moved to lib/alerts.js in Phase 14: tests/quant-alerts.test.js
  // covers them on a real SQLite (a level bell, a zone, a line dragged, DELETE, the 200 cap).

  console.log('\nThe history check (Yahoo before 2016 vs Tiingo)');
  {
    const DA = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'data.js')).href);
    const ts = [1, 2, 3, 4, 5].map((k) => Date.UTC(2014, 5, k, 4));
    const y = ts.map((t, i) => ({ t, c: [10, 10.5, 10.2, 10.8, 11][i] }));
    // Tiingo raw = 7× Yahoo's split-adjusted closes (a later 7:1 split): the same returns.
    const tRaw = ts.map((t, i) => ({ t, c: y[i].c * 7, split: 1 }));
    let c = DA.compareReturns(y, tRaw);
    ok('the same history at another split scale: every day compared, nothing flagged', c.days === 4 && c.mismatches.length === 0);
    c = DA.compareReturns(y, tRaw.map((r, i) => (i === 2 ? { ...r, c: r.c * 1.05 } : r)));
    ok('a day off by 5% is flagged (and the day after it too, whose return it also moves)', c.mismatches.length === 2 && c.mismatches[0].t === ts[2]);
    c = DA.compareReturns(y, tRaw.map((r, i) => (i >= 3 ? { ...r, c: r.c * 2, split: i === 3 ? 0.5 : 1 } : r)));
    ok('a split day in Tiingo is skipped, not flagged', c.mismatches.length === 0 && c.days === 3);
    W.reset();
    const env2 = fullEnv();
    r = await call(env2, '/bars?symbol=NVDA&tf=1d&from=2014-06-01&to=2014-06-20', { key: GOOD });
    ok('with a Tiingo key, old Yahoo history comes back with its check (one Tiingo call)', r.status === 200 && r.body.check && r.body.check.by === 'tiingo' && Number.isFinite(r.body.check.days) && W.count('api.tiingo.com') === 1, JSON.stringify(r.body.check));
    W.reset();
    r = await call(env2, '/bars?symbol=NVDA&tf=1d&from=2024-06-01&to=2024-06-20', { key: GOOD });
    ok('...history after 2016 is not checked (no Tiingo call)', r.status === 200 && !r.body.check && W.count('api.tiingo.com') === 0);
    W.reset(); W.down.add('tiingo');
    r = await call(env2, '/bars?symbol=NVDA&tf=1d&from=2014-06-01&to=2014-06-20', { key: GOOD });
    ok('...Tiingo down: the bars still come, the check says why it could not run', r.status === 200 && r.body.bars.length > 0 && r.body.check && r.body.check.error);
    W.reset();
  }

  console.log('\nThe signal ledger');
  const sig = (o = {}) => ({ id: 'sabc123', symbol: 'nvda', setup: 'orb', horizon: 'day', dir: 'long', at: NOW - 3600000, expires: NOW + 3600000, verdict: 'WATCH', score: 61.5, regime: 'Constructive',
    entry: 180, stop: 179, zone: [179.9, 180.1], targets: [181.5, 183], rr: [1.5, 3], factors: { trend: 0.8 }, why: ['volume 2.1x usual'], ...o });
  ok('the ledger needs the key', (await call(env, '/signals')).status === 401);
  r = await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig(), sig({ id: 'sdef456', setup: 'sweep', verdict: 'GO' })] } });
  ok('signals are stored in one batch', r.status === 200 && env.DB.signals.size === 2 && env.DB.signals.get('sabc123').symbol === 'NVDA');
  const w0 = env.DB.writes;
  r = await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ verdict: 'GO', score: 99 })] } });
  ok('the same bar twice is one row, and the first copy stays (no write)', r.status === 200 && env.DB.signals.size === 2 && env.DB.signals.get('sabc123').verdict === 'WATCH' && env.DB.writes === w0);
  r = await call(env, '/signals', { key: GOOD });
  ok('GET lists them newest first, with the body back', r.status === 200 && r.body.signals.length === 2 && r.body.signals[0].entry === 180 && r.body.signals[0].targets[1] === 183 && r.body.signals[0].done === false);
  r = await call(env, '/grades', { key: GOOD, method: 'POST', body: { grades: [{ id: 'sabc123', status: 'target1', done: true, r: 1.5, triggeredAt: NOW - 3000000, closedAt: NOW - 1000000, mfe: 1.8, mae: 0.3, bars: 7 }] } });
  ok('a grade is kept', r.status === 200 && env.DB.signals.get('sabc123').done === 1 && env.DB.signals.get('sabc123').r === 1.5);
  r = await call(env, '/grades', { key: GOOD, method: 'POST', body: { grades: [{ id: 'sabc123', status: 'stopped', done: true, r: -1 }] } });
  ok('...and a finished grade is never changed again', env.DB.signals.get('sabc123').status === 'target1' && env.DB.signals.get('sabc123').r === 1.5);
  r = await call(env, '/signals?status=open', { key: GOOD });
  ok('status=open lists only what is still running', r.body.signals.length === 1 && r.body.signals[0].id === 'sdef456');
  r = await call(env, '/signals?status=open&horizon=invest', { key: GOOD });
  ok('horizon=invest lists only the invest ones, and an unknown horizon is refused', r.status === 200 && r.body.signals.length === 0 && (await call(env, "/signals?horizon=x'--", { key: GOOD })).status === 400);
  r = await call(env, '/signals?status=done', { key: GOOD });
  ok('status=done lists the finished, with the grade merged in', r.body.signals.length === 1 && r.body.signals[0].mfe === 1.8 && r.body.signals[0].status === 'target1');
  ok('a grade without mfe0 stores none (only stopped signals carry it)', !('mfe0' in r.body.signals[0]));
  // Batch 5 D8b: a stopped signal's best excursion before its stop bar is kept (the Scanner's learned levels read it).
  await call(env, '/grades', { key: GOOD, method: 'POST', body: { grades: [{ id: 'sdef456', status: 'stopped', done: true, r: -1, mfe: 1.4, mae: 1, mfe0: 1.2, bars: 4 }] } });
  r = await call(env, '/signals?status=done', { key: GOOD });
  ok('mfe0 is stored and read back with the grade', r.body.signals.find((x) => x.id === 'sdef456').mfe0 === 1.2);
  r = await call(env, '/signals?status=open', { key: GOOD });
  ok('...and status=open still lists what is running (none left now)', r.body.signals.length === 0);
  r = await call(env, '/signals?symbol=AMD', { key: GOOD });
  ok('symbol= filters', r.body.signals.length === 0);
  const badSig = [];
  badSig.push((await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ id: 'bad id' })] } })).status);
  badSig.push((await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ id: 'sxyz111', verdict: 'BUY' })] } })).status);
  badSig.push((await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ id: 'sxyz112', expires: NOW - 7200000 })] } })).status);
  badSig.push((await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ id: 'sxyz113', stop: 0 })] } })).status);
  badSig.push((await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [] } })).status);
  badSig.push((await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: Array.from({ length: 101 }, (_, i) => sig({ id: 'sq' + (1000 + i) })) } })).status);
  badSig.push((await call(env, '/grades', { key: GOOD, method: 'POST', body: { grades: [{ id: 'sdef456', status: 'won' }] } })).status);
  ok('refused: a bad id, an unknown verdict, expiry before the bar, no stop, an empty list, over 100, an unknown status', badSig.join() === '400,400,400,400,400,400,400', badSig.join());
  ok('...and nothing refused was stored', env.DB.signals.size === 2);
  r = await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ id: 'sgood01' }), sig({ id: 'sbad001', verdict: 'BUY' }), sig({ id: 'sbig001', why: ['x'.repeat(5000)] }), sig({ id: 'sgood02' })] } });
  ok('one bad or oversized signal is named and left out; the rest of the batch is stored', r.status === 200 && r.body.skipped.map((x) => x.id).join() === 'sbad001,sbig001' && r.body.skipped.every((x) => x.error) && env.DB.signals.has('sgood01') && env.DB.signals.has('sgood02') && !env.DB.signals.has('sbad001'), JSON.stringify(r.body));
  for (const id of ['sgood01', 'sgood02']) env.DB.signals.delete(id);
  for (let i = 0; i < 598; i++) env.DB.signals.set('sfill' + i, { id: 'sfill' + i, at: NOW - 1000, created: Date.now() - 1000, done: 0 });
  r = await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig({ id: 'sover1' })] } });
  ok('at most 600 new signals stored in a day', r.status === 429);
  r = await call(env, '/signals', { key: GOOD, method: 'POST', body: { signals: [sig(), sig({ id: 'sdef456', setup: 'sweep' })] } });
  ok('...but signals already stored never count: re-sending them is fine and writes nothing', r.status === 200 && r.body.added === 0);

  console.log('\nPhase 6: calibration, saved backtests');
  let e6 = { DB: fakeDb(), ALLOWED_KEYS: hash };
  e6.DB.no6 = true;
  r = await call(e6, '/calibration', { key: GOOD });
  ok('before migration 0006: the calibration reads as none', r.status === 200 && r.body.calibration === null);
  r = await call(e6, '/backtests', { key: GOOD });
  ok('...saved runs read as none', r.status === 200 && r.body.backtests.length === 0);
  e6 = { DB: fakeDb(), ALLOWED_KEYS: hash };
  ok('the routes need the key', (await call(e6, '/calibration')).status === 401 && (await call(e6, '/backtests')).status === 401);
  const cal = (n) => ({ v: 1, setups: { orb: { all: { n, wins: 10 } } }, weights: {}, fittedAt: n });
  r = await call(e6, '/calibration', { key: GOOD, method: 'PUT', body: { calibration: cal(1), by: 'runner' } });
  ok('a calibration is stored (one insert, in one batch with the trim)', r.status === 200 && e6.DB.calibration.length === 1 && e6.DB.batches[e6.DB.batches.length - 1] === 2);
  for (let i = 2; i <= 14; i++) { await new Promise((res) => setTimeout(res, 2)); await call(e6, '/calibration', { key: GOOD, method: 'PUT', body: { calibration: cal(i) } }); }
  r = await call(e6, '/calibration', { key: GOOD });
  ok('GET gives the newest; only the last 12 are kept', r.body.calibration.fittedAt === 14 && e6.DB.calibration.length === 12);
  const bad6 = [];
  bad6.push((await call(e6, '/calibration', { key: GOOD, method: 'PUT', body: { calibration: { v: 2, setups: {} } } })).status);
  bad6.push((await call(e6, '/calibration', { key: GOOD, method: 'PUT', body: { calibration: { v: 1, setups: { x: 'y'.repeat(410000) } } } })).status);
  ok('refused: a wrong version, over 400 KB', bad6.join() === '400,413', bad6.join());
  const w6 = e6.DB.writes, gone = [];
  for (const [route, method] of [['/paper', 'GET'], ['/paper', 'POST'], ['/paper?id=spaper1', 'DELETE']]) gone.push((await call(e6, route, { key: GOOD, method, body: method === 'POST' ? { signal: sig({ id: 'spaper1' }) } : undefined })).status);
  ok('the Scanner\'s watched-ideas routes (GET/POST/DELETE /paper) are gone: 404 and nothing written; the old paper table is left alone (Tony 2026-12-16)', gone.join() === '404,404,404' && e6.DB.writes === w6
    && !/\bpaper\b/.test(require('fs').readFileSync(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'backtest.js'), 'utf8')), gone.join());
  const curve = Array.from({ length: 500 }, (_, i) => [i, 100 + i]);
  const runId = 'bfixture1';
  e6.DB.backtests.set(runId, { id: runId, name: 'RSI dip', created: 1, spec: JSON.stringify({ v: 1, name: 'RSI dip' }),
    summary: JSON.stringify({ cagr: 0.1, trades: 40 }), curve: JSON.stringify({ equity: curve, bench: curve }) });
  r = await call(e6, '/backtests', { key: GOOD });
  ok('the list has its headline numbers, not its curve', r.body.backtests.length === 1 && r.body.backtests[0].summary.cagr === 0.1 && !('curve' in r.body.backtests[0]));
  r = await call(e6, '/backtests/' + runId, { key: GOOD });
  ok('one run comes with its curve and benchmark', r.status === 200 && r.body.backtest.curve.equity.length === 500 && r.body.backtest.curve.bench.length === 500 && r.body.backtest.spec.name === 'RSI dip');
  ok('an invalid or missing history id is refused', (await call(e6, '/backtests/nope', { key: GOOD })).status === 400 && (await call(e6, '/backtests/bzzzzzzzz', { key: GOOD })).status === 404);
  const create = await call(e6, '/backtests', { key: GOOD, method: 'POST', body: { name: 'another' } });
  const remove = await call(e6, '/backtests/' + runId, { key: GOOD, method: 'DELETE' });
  ok('backtest history is read-only', create.status === 404 && remove.status === 404 && e6.DB.backtests.size === 1 && e6.DB.backtests.has(runId));

  console.log('\nRead-only toward the broker');
  const fs = require('fs');
  // §1 rule 2 as amended by Phase 9C: Webull stays read-only; the ONLY order code is lib/paper.js, for Alpaca PAPER.
  const WDIR = path.join(__dirname, '..', 'workers2', 'quant-api');
  const files = ['worker.js', ...fs.readdirSync(path.join(WDIR, 'lib')).map((f) => 'lib/' + f), ...fs.readdirSync(path.join(WDIR, 'providers')).map((f) => 'providers/' + f)].filter((f) => f.endsWith('.js'));
  // Code only: comments that SAY "never Webull, never api.alpaca.markets" are not calls.
  const read = (f) => fs.readFileSync(path.join(WDIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const others = files.filter((f) => f !== 'lib/paper.js');
  ok('no Alpaca LIVE trading host anywhere in the worker (api.alpaca.markets)', files.every((f) => !/(^|[^-.\w])api\.alpaca\.markets/.test(read(f).replace(/paper-api\.alpaca\.markets|data\.alpaca\.markets/g, ''))), files.filter((f) => /(^|[^-.\w])api\.alpaca\.markets/.test(read(f).replace(/paper-api\.alpaca\.markets|data\.alpaca\.markets/g, ''))).join());
  ok('the paper host and order paths only in lib/paper.js', others.every((f) => !/paper-api\.alpaca|\/v2\/orders|\/v2\/positions|placeOrder/.test(read(f))), others.filter((f) => /paper-api\.alpaca|\/v2\/orders|\/v2\/positions/.test(read(f))).join());
  ok('lib/paper.js pins its host in ONE constant and builds no host from input', (read('lib/paper.js').match(/https:\/\/[\w.-]+/g) || []).every((h) => h === 'https://paper-api.alpaca.markets') && /PAPER_HOST \+ path/.test(read('lib/paper.js')));
  // Batch 4 T1 (rule 2 amended): Webull order code exists ONLY in lib/brokers/webull.js, pinned to the SANDBOX host.
  const wbOthers = files.filter((f) => f !== 'lib/brokers/webull.js');
  ok('Webull order paths only in lib/brokers/webull.js', wbOthers.every((f) => !/\/trading\/orders\/(place|replace|cancel)|webull[^\n]{0,80}(trade\/place|placeOrder)/i.test(read(f))), wbOthers.filter((f) => /\/trading\/orders\/(place|replace|cancel)/i.test(read(f))).join());
  ok('lib/brokers/webull.js pins ONE host, the sandbox, and builds no host from input', (() => { const t = read('lib/brokers/webull.js'); const hosts = t.match(/https:\/\/[\w.-]+/g) || []; return hosts.length === 1 && hosts[0] === 'https://api.sandbox.webull.com' && /WEBULL_HOST \+ path/.test(t) && !/api\.webull\.com/.test(t.replace(/api\.sandbox\.webull\.com/g, '')); })());

  console.log('\nBroker routes (Batch 4 T1)');
  {
    const mkEnv = () => { const e = fullEnv(); e.WEBULL_PAPER_KEY = 'K'; e.WEBULL_PAPER_SECRET = 'S'; return e; };
    let rr = await call(mkEnv(), '/trade/brokers', { key: GOOD });
    ok('GET /trade/brokers: paper mode, both brokers ready', rr.status === 200 && rr.body.mode === 'paper' && rr.body.brokers.map((b) => b.id + ':' + b.ready).join() === 'alpaca:true,webull:true', JSON.stringify(rr.body));
    rr = await call(mkEnv(), '/trade/alpaca/account?mode=live', { key: GOOD });
    ok('live mode is refused before any broker code runs', rr.status === 400 && /live trading is not built/.test(rr.body.error));
    rr = await call(mkEnv(), '/trade/robinhood/account', { key: GOOD });
    ok('an unknown broker is a 404', rr.status === 404);
    rr = await call(mkEnv(), '/trade/webull/runs', { key: GOOD });
    ok('strategy runs stay Alpaca-only (404 on webull)', rr.status === 404);
  }
  // Batch 4 T0: Webull PRODUCTION never appears; the sandbox probe is read-only and pinned to its hosts.
  ok('no Webull production host anywhere in the worker (api.webull.com)', files.every((f) => !/(^|[^.\w-])api\.webull\.com/.test(read(f))), files.filter((f) => /(^|[^.\w-])api\.webull\.com/.test(read(f))).join());
  ok('lib/webull-probe.js calls only its pinned sandbox hosts and sends no POST but the token create', (() => { const t = read('lib/webull-probe.js'); return !/https:\/\/(?!\$\{host\})/.test(t) && (t.match(/'POST'/g) || []).length === 1 && /auth\/token\/create/.test(t) && !/orders\/place|order\/place|\/cancel|\/replace/.test(t); })());

  console.log('\nWebull sandbox probe (Batch 4 T0)');
  const WP = await import(pathToFileURL(path.join(WDIR, 'lib', 'webull-probe.js')).href);
  {
    const crypto = require('crypto');
    const now = new Date('2026-11-21T20:00:00.123Z'), nonce = 'abc123';
    const h = await WP.signedHeaders({ host: 'api.sandbox.webull.com', path: '/openapi/assets/balance', query: { account_id: 'A1' }, key: 'K', secret: 'S', now, nonce });
    const s1 = 'account_id=A1&host=api.sandbox.webull.com&x-app-key=K&x-signature-algorithm=HMAC-SHA1&x-signature-nonce=abc123&x-signature-version=1.0&x-timestamp=2026-11-21T20:00:00Z';
    const want = crypto.createHmac('sha1', 'S&').update(encodeURIComponent('/openapi/assets/balance&' + s1)).digest('base64');
    ok('signing: HMAC-SHA1 over path & sorted query+headers, key "secret&" (the scheme tradeboard-api uses)', h['x-signature'] === want && h['x-timestamp'] === '2026-11-21T20:00:00Z' && h['x-app-key'] === 'K');
    const hb = await WP.signedHeaders({ host: 'api.sandbox.webull.com', path: '/x', body: { a: 1 }, key: 'K', secret: 'S', now, nonce });
    const md5 = crypto.createHash('md5').update('{"a":1}').digest('hex').toUpperCase();
    const s1b = 'host=api.sandbox.webull.com&x-app-key=K&x-signature-algorithm=HMAC-SHA1&x-signature-nonce=abc123&x-signature-version=1.0&x-timestamp=2026-11-21T20:00:00Z';
    ok('signing with a body adds the uppercase MD5 of the body', hb['x-signature'] === crypto.createHmac('sha1', 'S&').update(encodeURIComponent('/x&' + s1b + '&' + md5)).digest('base64') && hb['Content-Type'] === 'application/json');
    let r0 = await WP.probe({});
    ok('without the keys: says so, calls nothing', r0.ok === false && /WEBULL_PAPER_KEY/.test(r0.error));
    const seen = [];
    const fake = async (u, init) => { seen.push([init.method, u]); const url = new URL(u);
      const body = url.pathname === '/openapi/account/list' ? [{ account_id: 'P1' }] : url.pathname === '/openapi/assets/balance' ? { total_asset: 1000000 } : url.pathname === '/openapi/assets/positions' ? [] : url.pathname === '/openapi/trade/order/open' ? [{ id: 'x' }] : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'x-ratelimit-limit': '30' } }); };
    r0 = await WP.probe({ WEBULL_PAPER_KEY: 'K', WEBULL_PAPER_SECRET: 'S' }, fake);
    ok('a sandbox answering: host, accounts with balance/positions/open orders, rate-limit headers', r0.ok && r0.host === 'api.sandbox.webull.com' && r0.accounts.length === 1 && r0.accounts[0].balance.total_asset === 1000000 && r0.accounts[0].positions === 0 && r0.accounts[0].openOrders === 1 && r0.accounts[0].limits['x-ratelimit-limit'] === '30', JSON.stringify(r0).slice(0, 300));
    ok('...an open order nobody placed is flagged as a shared-account sign', r0.shared.length === 1 && /1 open orders/.test(r0.shared[0]));
    ok('...every call was a GET to a sandbox host', seen.every(([m, u]) => m === 'GET' && WP.SANDBOX_HOSTS.includes(new URL(u).host)));
    const fake2 = async (u, init) => { const url = new URL(u);
      if (url.host === 'api.sandbox.webull.com') return new Response('nope', { status: 404 });
      if (url.pathname === '/openapi/auth/token/create') return new Response(JSON.stringify({ token: 'T', status: 'NORMAL' }), { status: 200 });
      if (url.pathname === '/openapi/account/list') return init.headers['x-access-token'] === 'T' ? new Response('[]', { status: 200 }) : new Response('{"error":"token"}', { status: 401 });
      return new Response('{}', { status: 200 }); };
    r0 = await WP.probe({ WEBULL_PAPER_KEY: 'K', WEBULL_PAPER_SECRET: 'S' }, fake2);
    ok('first host missing → the second; a 401 → creates a token and retries with it', r0.ok && r0.host === 'us-openapi-alb.uat.webullbroker.com' && r0.needsToken === true && r0.tokenStatus === 'NORMAL', JSON.stringify(r0).slice(0, 300));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

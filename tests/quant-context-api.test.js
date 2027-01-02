// quant-api, Phase 13 (A1-Priv docs/TradeHub/quant/phase-13.md): the options,
// macro and earnings context. Alpaca's chain compacted (same shape A1-Priv
// core/options.js reads), cached, AT MOST 2 reads a symbol a New York day,
// the 30-day IV logged once a day; FRED's CSV (no key) refreshed at most every
// 6 hours; Nasdaq's earnings calendar by date, resumable, never asking a day
// twice, only companies of $5B+; before migration 0012 a 503 that names it;
// the Orca key required; newshub is never called. A REAL SQLite D1 with every
// migration; outside services faked.
//
// Run: node tests/quant-context-api.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const QA = path.join(__dirname, '..', 'workers2', 'quant-api');
const MIG = path.join(QA, 'migrations');

function realD1({ skip = [] } = {}) {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql') && !skip.includes(x)).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), async batch(list) { for (const s of list) await s.run(); return []; } };
}

// Alpaca's answers: spot 100, contracts on 3 expiries + one too far out and strikes outside ±20%.
const ymd = (t) => new Date(t).toISOString().slice(2, 10).replace(/-/g, '');
const occOf = (root, day, cp, k) => root + day.slice(2).replace(/-/g, '') + cp + String(k * 1000).padStart(8, '0');
function alpacaOptions(u, now) {
  const q = new URL(u).searchParams, lo = Number(q.get('strike_price_gte')), hi = Number(q.get('strike_price_lte')), day = q.get('expiration_date');
  const from = day || q.get('expiration_date_gte'), to = day || q.get('expiration_date_lte'), sym = /snapshots\/([^?]+)/.exec(u) ? /snapshots\/([^?]+)/.exec(u)[1] : q.get('underlying_symbols');
  const days = (W.days || [4, 32, 60, 200].map((d) => new Date(now + d * 86400000).toISOString().slice(0, 10))).filter((d) => d >= from && d <= to), list = [], snaps = {};
  for (const d of days) for (const k of [60, 90, 95, 100, 105, 110, 140]) for (const cp of ['C', 'P']) {
    if (k < lo || k > hi) continue;
    const s = occOf(sym.replace('.', ''), d, cp, k);
    list.push({ id: 'x' + list.length, symbol: s, name: 'n', open_interest: '100', strike_price: String(k) });
    snaps[s] = { latestQuote: { bp: 1.1, ap: 1.3 }, impliedVolatility: d < new Date(now + 20 * 86400000).toISOString().slice(0, 10) ? 0.4 : 0.3, dailyBar: { v: 10 }, greeks: { delta: cp === 'C' ? 0.5 : -0.5, gamma: 0.05 } };
  }
  return /paper-api/.test(u) ? { option_contracts: list, next_page_token: null } : { snapshots: snaps, next_page_token: null };
}
const W = { calls: [], down: new Set(), optNow: Date.now(), days: null };
const res = (body, status = 200, text = false) => new Response(text ? body : JSON.stringify(body), { status, headers: { 'content-type': text ? 'text/csv' : 'application/json' } });
globalThis.fetch = async (url) => {
  const u = String(url);
  W.calls.push(u);
  const h = /alpaca\.markets/.test(u) ? 'alpaca' : /stlouisfed/.test(u) ? 'fred' : /nasdaq\.com/.test(u) ? 'nasdaq' : 'other';
  if (W.down.has(h)) return res({ error: 'down' }, 500);
  if (h === 'alpaca') return /trades\/latest/.test(u) ? res({ trade: { p: 100 } }) : res(alpacaOptions(u, W.optNow));
  return res({ error: 'no' }, 404);
};

(async () => {
  const Wk = (await import(pathToFileURL(path.join(QA, 'worker.js')).href)).default;
  const C = await import(pathToFileURL(path.join(QA, 'lib', 'context.js')).href);
  const O = await import(pathToFileURL(path.join(QA, 'providers', 'options.js')).href);
  const M = await import(pathToFileURL(path.join(QA, 'providers', 'macro.js')).href);
  const KEY = 'orca_sk_test_context_0123456789';
  const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');
  const call = async (env, method, p, body, { key = KEY } = {}) => {
    const r = await Wk.fetch(new Request('https://quant-api.test' + p, { method, headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
    let j = null; try { j = JSON.parse(await r.text()); } catch (e) {}
    return { status: r.status, body: j };
  };
  const env = { DB: realD1(), ALLOWED_KEYS: hash(KEY), ALPACA_KEY: 'k', ALPACA_SECRET: 's' };
  const reads = () => W.calls.filter((u) => /trades\/latest/.test(u)).length;   // one price a chain

  console.log('\nthe compact chain');
  const now = Date.UTC(2026, 10, 16, 15), quiet = { blocked: () => '', spend: () => true, note() {} };
  W.optNow = now;
  const cc = await O.chain(quiet, env, 'AAPL', now);
  ok('expiries within 120 days only (3 of 4), sorted', cc.expiries.length === 3 && cc.expiries[0].exp < cc.expiries[1].exp, cc.expiries.map((e) => e.exp));
  ok('strikes: ±20% of spot for a far expiry, ±9% for one 4 days off', cc.expiries[2].c.map((r) => r[0]).join() === '90,95,100,105,110' && cc.expiries[0].p.map((r) => r[0]).join() === '95,100,105', JSON.stringify(cc.expiries.map((e) => e.c.map((r) => r[0]))));
  ok('row = [k, bid, ask, iv, oi, vol, delta, gamma]', JSON.stringify(cc.expiries[1].c[2]) === JSON.stringify([100, 1.1, 1.3, 0.3, 100, 10, 0.5, 0.05]), JSON.stringify(cc.expiries[1].c[2]));
  ok('spot, delayed, and a 30-day IV between the two expiries around it', cc.spot === 100 && cc.delayed === true && cc.symbol === 'AAPL' && cc.iv30 >= 0.3 && cc.iv30 < 0.31, cc.iv30);
  ok('iv30: one expiry alone gives its own, none gives null', O.iv30Of([cc.expiries[0]], 100, now) === 0.4 && O.iv30Of([], 100, now) === null);
  ok('OCC symbols parsed', JSON.stringify(O.parseOcc('AAPL261116C00275000')) === JSON.stringify({ root: 'AAPL', exp: '2026-11-16', type: 'C', k: 275 }) && O.parseOcc('junk') === null);
  ok('open interest read from the list\'s text, spaced or not, missing = 0', JSON.stringify(O.openInterest('{"option_contracts":[{"id": "a","symbol": "X270115C00100000","open_interest": "42"},{"id":"b","symbol":"X270115P00100000","open_interest":null}]}')) === '{"X270115C00100000":42,"X270115P00100000":0}');
  const brk = await O.chain(quiet, env, 'BRK.B', now);
  ok('a class share, whose contracts are written BRKB', brk.symbol === 'BRK.B' && brk.expiries.length === 3);
  // A SPY-like chain: an expiry every weekday for 130 days; the third Friday of January "a holiday", so its monthly is Thursday the 14th.
  W.days = [];
  for (let n = 0; n <= 130; n++) { const t = now + n * 86400000, w = new Date(t).getUTCDay(), d = new Date(t).toISOString().slice(0, 10); if (w !== 0 && w !== 6 && d !== '2027-01-15') W.days.push(d); }
  W.calls.length = 0;
  const exps = (await O.chain(quiet, env, 'SPYX', now)).expiries.map((e) => e.exp);
  ok('daily expiries: the 6 nearest, then the monthlies to 120 days, 10 at most', exps.length <= 10 && exps.slice(0, 6).join() === '2026-11-16,2026-11-17,2026-11-18,2026-11-19,2026-11-20,2026-11-23' && exps.includes('2026-12-18'), JSON.stringify(exps));
  ok('a monthly whose Friday is a holiday: the Thursday before it (Jan 14)', exps.includes('2027-01-14') && !exps.includes('2027-01-15'), JSON.stringify(exps));
  ok('at most 22 calls a chain, only reads, never an order path', W.calls.length <= 22 && W.calls.every((u) => /trades\/latest|options\/contracts|options\/snapshots/.test(u)), W.calls.length);
  W.days = []; ok('a ticker without options: an empty chain, not a failure', (await O.chain(quiet, env, 'NOOPT', now)).expiries.length === 0); W.days = null; W.calls.length = 0;
  ok('monthly(): third Fridays, and the Thursday before one only when that Friday has no expiry', O.monthly('2026-12-18') && O.monthly('2027-01-14') && !O.monthly('2026-12-17', (d) => d === '2026-12-18') && !O.monthly('2026-12-11'));
  ok('index symbols are not asked (their chains are 10+ MB)', !O.canAsk('^VIX') && !O.canAsk('_SPX') && O.canAsk('BRK.B'));

  console.log('\n/options: cached, at most 2 reads a symbol a day');
  W.optNow = Date.now();
  let r = await call(env, 'GET', '/options?symbol=NVDA');
  ok('first ask: fetched, labelled "15 min delayed"', r.status === 200 && r.body.chain && r.body.cached === false && r.body.calls === 1 && r.body.label === '15 min delayed', JSON.stringify(r.body).slice(0, 300));
  ok('one read, counted in the ledger', reads() === 1 && env.DB.sql.prepare("SELECT n FROM usage WHERE service='alpaca-options'").get().n === 8);
  ok('the 30-day IV logged for today', r.body.ivLog.length === 1 && r.body.ivLog[0].iv === r.body.chain.iv30);
  r = await call(env, 'GET', '/options?symbol=NVDA');
  ok('asked again within 3 hours: the cache, no call', r.body.cached === true && reads() === 1);
  // 4 hours later: a second (last) call; then never a third that day.
  env.DB.sql.prepare("UPDATE options_cache SET at = at - 4*3600000 WHERE symbol='NVDA'").run();
  W.optNow = Date.now(); r = await call(env, 'GET', '/options?symbol=NVDA');
  ok('4 hours on: refreshed once more (calls 2)', r.body.cached === false && r.body.calls === 2 && reads() === 2, JSON.stringify(r.body).slice(0, 200));
  ok('the IV log keeps the day\'s first value (one row a day)', env.DB.sql.prepare("SELECT COUNT(*) n FROM iv_log WHERE symbol='NVDA'").get().n === 1);
  env.DB.sql.prepare("UPDATE options_cache SET at = at - 8*3600000 WHERE symbol='NVDA'").run();
  for (let i = 0; i < 5; i++) await call(env, 'GET', '/options?symbol=NVDA');
  ok('at 2 calls: never a third that day, however old (≤ 2 per symbol per day)', reads() === 2);
  ok('useCached: another day → fetch again', C.useCached({ day: '2000-01-01', calls: 2, at: Date.now() }, Date.now()) === false);
  W.down.add('alpaca');
  r = await call(env, 'GET', '/options?symbol=AMD');
  ok('Alpaca down and nothing cached: no chain, the reason said', r.status === 200 && r.body.chain === null && /Alpaca options/.test(r.body.note || ''), JSON.stringify(r.body));
  const amd1 = reads();
  for (let i = 0; i < 4; i++) await call(env, 'GET', '/options?symbol=AMD');
  ok('a failed fetch still uses its call: asked again at once, nothing is called', reads() === amd1, reads() - amd1);
  env.DB.sql.prepare("UPDATE options_cache SET at = at - 4*3600000 WHERE symbol='AMD'").run();
  for (let i = 0; i < 4; i++) { await call(env, 'GET', '/options?symbol=AMD'); env.DB.sql.prepare("UPDATE options_cache SET at = at - 4*3600000 WHERE symbol='AMD'").run(); }
  ok('a ticker that cannot be answered costs at most 2 calls a day', reads() - amd1 === 1, reads() - amd1);
  W.down.delete('alpaca');
  // Two requests at once: one reservation wins, the other reads the cache.
  W.optNow = Date.now();
  const before2 = reads();
  await Promise.all([call(env, 'GET', '/options?symbol=MSFT'), call(env, 'GET', '/options?symbol=MSFT')]);
  ok('two requests at once: one read, calls = 1', reads() - before2 === 1 && env.DB.sql.prepare("SELECT calls FROM options_cache WHERE symbol='MSFT'").get().calls === 1, reads() - before2);
  const bIdx0 = reads();
  r = await call(env, 'GET', '/options?symbol=%5EVIX');
  ok('an index symbol: no call, says it is not asked', r.status === 200 && r.body.chain === null && /not asked/.test(r.body.note) && reads() === bIdx0, JSON.stringify(r.body));
  r = await call(env, 'GET', '/options');
  ok('no symbol → 400', r.status === 400);

  console.log('\n/macro: FRED\'s figures, read by the PC and posted (FRED refuses Cloudflare)');
  const X = await import(pathToFileURL(path.join(QA, 'lib', 'macro.js')).href);
  const before = W.calls.length, age = (id, ms) => env.DB.sql.prepare('UPDATE macro_series SET at = at - ? WHERE id = ?').run(ms, id), HR = 3600000;
  r = await call(env, 'GET', '/macro/want');
  const csvs = r.body.want.filter((w) => /alfredgraph\.csv\?id=/.test(w.url)), dated = r.body.want.filter((w) => /releases\/calendar/.test(w.url));
  const year = new Date().getUTCFullYear(), kinds = Object.keys(M.RIDS).length;
  ok('nothing stored: every series, both yield histories and each release\'s years are wanted, no key in any address',
    r.body.want.filter((w) => w.id === 'shares:us' && w.url.startsWith('https://api.nasdaq.com/')).length === 1 && csvs.length === Object.keys(M.SERIES).length + 2 && dated.length === kinds * (year - 2025 + 1) && r.body.want.every((w) => w.id === 'shares:us' || /^https:\/\/(alfred|fred)\.stlouisfed\.org\//.test(w.url) && !/api_key/.test(w.url)), csvs.length + ' / ' + dated.length);
  const cosd = (id) => Date.parse(csvs.find((w) => w.id === id).url.split('cosd=')[1]);
  ok('a release\'s series goes back ~800 days so a year-ago month exists', cosd('CPIAUCSL') < cosd('DGS10') - 300 * 86_400_000);
  const ser = [['2026-11-12', 3.2], ['2026-11-14', 3.23]], rows = {};
  for (const w of csvs) rows[w.id] = ser;
  for (const w of dated) rows[w.id] = [w.id.split(':')[2] + '-01-13'];
  const list = Array.from({ length: 2100 }, (_, i) => ['Q' + i, '1000000.00', '$10.00', 'Q' + i + ' Inc. Common Stock']);
  r = await call(env, 'POST', '/macro', { rows: { 'shares:us': list.slice(0, 50) } });
  ok('share counts: a list too short to be the whole market is refused', r.body.refused.join() === 'shares:us' && !r.body.stored.length);
  rows['shares:us'] = [...list, ['BRK/B', '1000000000000.00', '$500.00', 'Berkshire'], ['ZERO', '', '$1.00', 'No cap']];
  r = await call(env, 'POST', '/macro', { rows: { ...rows, NOPE: ser, 'dates:cpi:2031x': [] } });
  ok('posted rows are stored; an unknown id is refused', r.status === 200 && r.body.stored.length === Object.keys(rows).length && r.body.refused.length === 2, JSON.stringify(r.body).slice(0, 200));
  r = await call(env, 'GET', '/macro');
  ok('/macro gives them back with names, nothing stale, histories left out', JSON.stringify(r.body.series.DGS10) === JSON.stringify(ser) && r.body.names.BAMLH0A0HYM2 === 'High-yield spread' && !r.body.stale.length && !r.body.series['hist:DGS2'], JSON.stringify(r.body).slice(0, 200));
  r = await call(env, 'GET', '/macro/want');
  ok('just read: nothing is due', r.body.want.length === 0, JSON.stringify(r.body));
  age('DGS10', 7 * HR); r = await call(env, 'GET', '/macro/want');
  ok('a series 7 hours old is due, alone', r.body.want.map((w) => w.id).join() === 'DGS10');
  age('DGS10', 40 * HR); r = await call(env, 'GET', '/macro');
  ok('a series two days old is named stale, and `at` is the oldest read, not the newest', r.body.stale.join() === 'DGS10' && Date.now() - r.body.at > 40 * HR);
  r = await call(env, 'POST', '/macro', { rows: { DGS2: [], DGS10: [['2026-11-14', 3], ['2026-11-12', 3]], UNRATE: [['2026-11-01', null]] } });
  ok('an empty, disordered or valueless list never replaces what is stored', r.body.refused.length === 3 && !r.body.stored.length);
  // 2027-01-02: each January FRED has no days for the new year yet. An empty answer is kept (asked again weekly), never over days there are.
  r = await call(env, 'POST', '/macro', { rows: { 'dates:cpi:2026': [] } });
  ok('an empty year never replaces the days already listed', JSON.parse(env.DB.sql.prepare("SELECT body FROM macro_series WHERE id = 'dates:cpi:2026'").get().body).length > 0 && r.body.stored.includes('dates:cpi:2026'));
  {
    const JAN = Date.parse('2027-01-20T15:00:00Z'), FEB = Date.parse('2027-02-02T15:00:00Z'), base = (at) => ['hist:DGS2', 'hist:DGS10', 'shares:us'].map((id) => ({ id, at, empty: 0 }));
    const dates = (at, empty) => Object.keys(M.RIDS).map((k) => ({ id: `dates:${k}:2027`, at, empty }));
    ok('the new year\'s dates missing in January are not late', X.lateOf(base(JAN), JAN).length === 0);
    ok('still missing in February: late', X.lateOf([...base(FEB), ...dates(FEB, 1)], FEB).length === kinds && X.lateOf(base(FEB), FEB).length === kinds);
    ok('listed: not late; not read for three weeks: late', X.lateOf([...base(FEB), ...dates(FEB, 0)], FEB).length === 0 && X.lateOf([...base(FEB), ...dates(FEB - 22 * 24 * HR, 0)], FEB).length === kinds);
    ok('the share counts after four days', X.lateOf([...base(JAN).slice(0, 2), { id: 'shares:us', at: JAN - 5 * 24 * HR, empty: 0 }], JAN).join() === 'shares:us');
  }
  r = await call(env, 'POST', '/macro', { calls: { alfred: { n: 3, ms: [80, 120, 100], last: { ok: true } }, fred: { n: 2, ms: [90], last: { ok: false, status: 403, detail: 'HTTP 403' } }, nope: { n: 9 } } });
  ok('the courier\'s own calls: posted without rows, counted and kept as health', r.status === 200 && !r.body.stored.length, JSON.stringify(r.body));
  r = await call(env, 'GET', '/usage');
  const uOf = (s) => (r.body.usage.find((u) => u.service === s) || {}).n, hOf = (s) => r.body.health.find((h) => h.provider === s) || {};
  ok('/usage: ALFRED 3 calls, answering, median 100 ms; FRED 2 calls, last refused (403); a site it does not read is ignored',
    uOf('alfred') === 3 && uOf('fred') === 2 && !uOf('nope') && hOf('alfred').ok === 1 && hOf('alfred').median_ms === 100 && hOf('fred').ok === 0 && hOf('fred').status === 403 && r.body.keys.fred && r.body.keys.alfred, JSON.stringify(r.body.health).slice(0, 300));
  r = await call(env, 'POST', '/macro', { nope: 1 });
  ok('no rows → 400', r.status === 400);
  r = await call(env, 'GET', '/macro/dates');
  ok('/macro/dates: the stored days by kind, sorted', r.body.dates.cpi[0] === '2025-01-13' && Object.keys(r.body.dates).length === kinds);
  const at26 = Date.UTC(2026, 0, 5), later = Date.UTC(2026, 11, 17);
  const ids = X.wanted([{ id: 'dates:cpi:2025', at: at26, empty: 1 }, { id: 'dates:ppi:2025', at: at26, empty: 0 }], later).map((w) => w.id);
  ok('an empty past year is read again; a full one read after it ended is final', ids.includes('dates:cpi:2025') && !ids.includes('dates:ppi:2025') && ids.includes('dates:ppi:2026'));
  ok('share counts are kept as shares = cap / price, class shares with a dot, no-cap rows left out', (() => { const m = JSON.parse(env.DB.sql.prepare("SELECT body FROM macro_series WHERE id='shares:us'").get().body); return m.Q0.n === 100000 && m.Q0.name === 'Q0 Inc.' && m['BRK.B'].n === 2e9 && !m.ZERO; })());
  ok('the worker never called FRED', !W.calls.slice(before).some((u) => /stlouisfed/.test(u)));

  console.log('\n/earnings: Nasdaq by date, resumable, never a day twice');
  const at20 = Date.UTC(2026, 10, 17, 2);   // 21:00 New York on Mon Nov 16
  const nightly = C.daysToAsk('nightly', new Set(), { now: at20 });
  ok('nightly after 20:00 New York: today and the 6 weekdays before (7)', nightly.length === 7 && nightly[0] === '2026-11-16' && !nightly.some((d) => [0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay())), JSON.stringify(nightly));
  ok('nightly before 20:00: from yesterday', C.daysToAsk('nightly', new Set(), { now: Date.UTC(2026, 10, 16, 18) })[0] === '2026-11-13');
  ok('nightly reads the last 3 weekdays again (EPS filled in late), not the older ones it has', (() => { const x = C.daysToAsk('nightly', new Set(['2026-11-16', '2026-11-13', '2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-06']), { now: at20 }); return x.join() === '2026-11-16,2026-11-13,2026-11-12'; })());
  const askedSet = new Set(['2026-11-16', '2026-11-13', '2026-11-12', '2026-11-06', '2026-11-05']);
  const bf = C.daysToAsk('backfill', askedSet, { now: at20, max: 5 });
  ok('backfill: the newest weekdays never asked, so every hole is filled (Nov 11 to 9, then Nov 4…)', bf.join() === '2026-11-11,2026-11-10,2026-11-09,2026-11-04,2026-11-03', JSON.stringify(bf));
  ok('backfill never asks a day already asked', bf.every((d) => !askedSet.has(d)));
  ok('never further back than 10 years', (() => { const all = new Set(); for (let t = Date.UTC(2016, 11, 1); t < Date.UTC(2026, 10, 17); t += 86400000) all.add(new Date(t).toISOString().slice(0, 10)); return C.daysToAsk('backfill', all, { now: at20, max: 40 }).every((d) => d >= '2016-11-15'); })());
  // The worker never asks Nasdaq (it refuses Cloudflare): it says which days, A1-Priv tools/earnings-feed.mjs reads and posts them.
  const nb = W.calls.length;
  const row = (symbol, marketCap, eps = '$1.23') => ({ symbol, marketCap, time: symbol === 'LOSS' ? 'time-pre-market' : 'time-after-hours', eps: symbol === 'LOSS' ? '($0.45)' : eps, epsForecast: '$1.10' });
  const rowsOf = (eps) => [row('BIG', '$90,000,000,000', eps), row('LOSS', '$6,000,000,000'), row('TINY', '$900,000,000'), row('NOCAP', '')];
  const post = (days, eps) => call(env, 'POST', '/earnings/days', { days: days.map((day) => ({ day, asOf: 'Fri', rows: rowsOf(eps) })) });
  const want = async (mode, max) => (await call(env, 'GET', '/earnings/want?mode=' + mode + '&max=' + max)).body;
  const w1 = await want('backfill', 3), first = w1.days;
  ok('backfill: the 3 newest weekdays to ask', w1.ok && first.length === 3 && !w1.done, JSON.stringify(w1));
  r = await post(first);
  ok('only $5B+ kept (BIG, LOSS), not TINY or one with no cap', r.status === 200 && r.body.days.length === 3 && r.body.stored === 6 && env.DB.sql.prepare("SELECT COUNT(*) n FROM earnings WHERE symbol IN ('TINY','NOCAP')").get().n === 0, JSON.stringify(r.body));
  const w2 = (await want('backfill', 3)).days;
  ok('resumed: the next 3 days back, none repeated', w2.length === 3 && w2.every((d) => !first.includes(d) && d < first[first.length - 1]), JSON.stringify([first, w2]));
  await post(w2);
  // An EPS Nasdaq had not filled in: a later read fills it; a later blank never wipes one.
  const dLate = first[0];
  await post([dLate], '');
  ok('a blank EPS on a later read never wipes the stored one', env.DB.sql.prepare("SELECT eps FROM earnings WHERE symbol='BIG' AND day=?").get(dLate).eps === 1.23);
  r = await call(env, 'GET', '/earnings?symbols=BIG,LOSS,NONE');
  const big = r.body.reports.BIG;
  ok('GET: each symbol\'s reports, oldest first, with time and EPS', big.length === 6 && big[0].day < big[5].day && big[0].time === 'amc' && big[0].eps === 1.23 && big[0].est === 1.1 && r.body.reports.NONE.length === 0, JSON.stringify(big[0]));
  ok('negative EPS read from "($0.45)"', r.body.reports.LOSS[0].eps === -0.45 && r.body.reports.LOSS[0].time === 'bmo');
  ok('GET says which days have been asked', r.body.asked && r.body.asked.days === 6);
  r = await call(env, 'POST', '/earnings/days', { days: [{ day: '2025-11-03', asOf: null, rows: null }, { day: '2099-01-04', asOf: 'x', rows: [] }, { day: '2025-11-02', asOf: 'x', rows: [] }, { day: '2025-11-04', asOf: 'x', rows: 'no' }] });
  ok('a day Nasdaq did not answer, one ahead, a weekend and rows that are no list are refused and stay to be asked', r.body.days.length === 0 && r.body.refused.length === 4 && env.DB.sql.prepare('SELECT COUNT(*) n FROM earnings_days').get().n === 6, JSON.stringify(r.body));
  // D1 allows 100,000 rows written a day: a re-read that brings nothing new writes no report, and the backfill has a day's cap.
  const changes = () => env.DB.sql.prepare('SELECT total_changes() n').get().n;
  let c0 = changes(); await post([dLate]);
  ok('a day read again unchanged writes only its own mark and the courier\'s counter, no report', changes() - c0 === 2, changes() - c0);
  c0 = changes(); await post([dLate], '$1.30');
  ok('a corrected EPS is still stored, alone', changes() - c0 === 3 && env.DB.sql.prepare("SELECT eps FROM earnings WHERE symbol='BIG' AND day=?").get(dLate).eps === 1.3, changes() - c0);
  ok('no index on the report day (nothing reads by it)', !env.DB.sql.prepare("SELECT 1 FROM sqlite_master WHERE name='earnings_day'").get());
  const mark = env.DB.sql.prepare('INSERT INTO earnings_days (day, at, n) VALUES (?, ?, 0)');
  for (let i = 0; i < C.BACKFILL_A_DAY - 8; i++) mark.run('1990-' + String(i).padStart(5, '0'), Date.now());
  const near = await want('backfill', 20), nightlyFull = async () => (await want('nightly', 20)).days.length;
  ok('backfill: only what is left of the day\'s cap is wanted', near.days.length === 2 && !near.paused, JSON.stringify(near));
  for (let i = 0; i < 2; i++) mark.run('1991-' + i, Date.now());
  const full = await want('backfill', 20);
  ok('backfill: at the cap it pauses, and does not say it is done', full.ok && !full.days.length && !full.done && /00:00 UTC/.test(full.paused), JSON.stringify(full));
  ok('the nightly read is not held by the backfill\'s cap', (await nightlyFull()) >= 3);
  env.DB.sql.prepare("UPDATE earnings_days SET at = at - 86400000 WHERE day LIKE '199%'").run();
  ok('backfill: the next UTC day it goes on', (await want('backfill', 20)).days.length === 20);
  env.DB.sql.prepare("DELETE FROM earnings_days WHERE day LIKE '199%'").run();
  ok('an empty or oversized list is a 400', (await call(env, 'POST', '/earnings/days', { days: [] })).status === 400 && (await call(env, 'POST', '/earnings/days', { days: Array(21).fill({}) })).status === 400);
  ok('the worker never called Nasdaq', !W.calls.slice(nb).some((u) => /nasdaq/.test(u)));
  ok('a real empty day (a holiday: asOf, rows null) is an empty day', JSON.stringify(M.parseEarnings(null, '2025-12-25')) === '[]');

  console.log('\nbefore the migration, the key, newshub');
  const bare = { DB: realD1({ skip: ['0012_context.sql'] }), ALLOWED_KEYS: hash(KEY) };
  r = await call(bare, 'GET', '/options?symbol=NVDA');
  ok('no tables yet: 503 naming the migration', r.status === 503 && /0012_context\.sql/.test(r.body.error), JSON.stringify(r.body));
  r = await call(env, 'GET', '/macro', null, { key: null });
  ok('no Orca key → refused', r.status === 401 || r.status === 403, r.status);
  ok('newshub is never called (its subrequest budget is untouched)', !W.calls.some((u) => /newshub/.test(u)));
  const ctxSrc = fs.readFileSync(path.join(QA, 'lib', 'context.js'), 'utf8') + fs.readFileSync(path.join(QA, 'lib', 'macro.js'), 'utf8') + fs.readFileSync(path.join(QA, 'providers', 'options.js'), 'utf8') + fs.readFileSync(path.join(QA, 'providers', 'macro.js'), 'utf8');
  ok('no newshub address anywhere in the context code', !/newshub/.test(ctxSrc));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

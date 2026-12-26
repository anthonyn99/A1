// quant-api writes a row to D1 only when it holds something new (2026-12-26: account 2 at 96% of the free plan's 100,000
// rows written a day; Tony: "Instead of writing same data over and over"). On the real schema.
//
// Run: node tests/quant-api-d1-writes.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers2', 'quant-api'), MIG = path.join(WDIR, 'migrations');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), async batch(list) { for (const s of list) await s.run(); return []; } };
}

(async () => {
  const G = await import(pathToFileURL(path.join(WDIR, 'lib', 'ledger.js')).href);
  const D = await import(pathToFileURL(path.join(WDIR, 'lib', 'dossier.js')).href);
  const env = { DB: realD1() }, sql = env.DB.sql;
  const changes = () => sql.prepare('SELECT total_changes() n').get().n;
  const used = (s) => (sql.prepare('SELECT n FROM usage WHERE service = ?').get(s) || { n: 0 }).n;

  console.log('\nThe call counter: many requests, one write');
  // The merge timer, held by hand.
  const timers = [], realTimeout = globalThis.setTimeout, realNow = Date.now;
  let clock = Date.UTC(2026, 11, 28, 15);
  Date.now = () => clock;
  globalThis.setTimeout = (f, ms) => { timers.push({ f, ms }); return timers.length; };
  const ring = async () => { clock += G.MERGE_MS; const t = timers.splice(0); for (const x of t) x.f(); };
  const jobs = [], ctx = { waitUntil: (p) => jobs.push(p) };
  const request = async (service, n) => { const L = await G.Ledger.load(env, clock); L.spend(service, n); ctx.waitUntil(L.flush(ctx)); await null; return L; };
  for (let i = 0; i < 25; i++) await request('alpaca', 2);
  await request('yahoo', 1);
  ok('26 requests, nothing written yet, one timer inside waitUntil\'s 30 s', used('alpaca') === 0 && timers.length === 1 && timers[0].ms === G.MERGE_MS && G.MERGE_MS < 30_000, JSON.stringify([used('alpaca'), timers.length]));
  ok('a request in between already sees the held calls (the caps hold)', (await G.Ledger.load(env, clock)).used.alpaca === 50);
  let c0 = changes(); await ring(); await Promise.all(jobs.splice(0));
  ok('...then every call is counted, one row a service', used('alpaca') === 50 && used('yahoo') === 1 && changes() - c0 === 2, JSON.stringify([used('alpaca'), used('yahoo'), changes() - c0]));
  await request('alpaca', 3); await ring(); await Promise.all(jobs.splice(0));
  ok('the next ones add to it', used('alpaca') === 53);
  await request('tiingo', 1);
  ok('a service with a low cap is counted at once', used('tiingo') === 1 && G.CAPS.tiingo < G.MERGE_CAP && timers.length === 0);
  { const L = await G.Ledger.load(env, clock); L.spend('alpaca', 1); await L.flush(); ok('without a ctx (the alert check, Iris) it is written at once', used('alpaca') === 54 && timers.length === 0); }
  // The request holding the timer is cut off: its counts are not lost, the next request writes them.
  await request('alpaca', 4); timers.length = 0; clock += G.MERGE_MS + 6000;
  await request('alpaca', 1); await ring(); await Promise.race([Promise.all(jobs.splice(1)), new Promise((r) => realTimeout(r, 200))]);
  ok('a cut-off request\'s counts are written by the next one', used('alpaca') === 59, used('alpaca'));
  // Over midnight UTC each call stays on its own day.
  clock = Date.UTC(2026, 11, 28, 23, 59, 55); await request('alpaca', 1); clock += 10_000; await request('alpaca', 2); await ring(); await Promise.race([Promise.all(jobs.splice(1)), new Promise((r) => realTimeout(r, 200))]);
  ok('calls either side of 00:00 UTC are counted on their own day', used('alpaca') === 60 && sql.prepare("SELECT n FROM usage WHERE service='alpaca' AND day='2026-12-29'").get().n === 2);
  globalThis.setTimeout = realTimeout; Date.now = realNow;

  console.log('\nFINRA short volume sent again');
  const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const post = (rows) => D.postShortVolume(env, new Request('https://q.test/short-volume', { method: 'POST', body: JSON.stringify({ rows }) }));
  const rows = Array.from({ length: 40 }, (_, i) => ({ symbol: 'NVDA', day: day(i + 1), short: 40 + i, total: 100 }));
  c0 = changes(); await post(rows); ok('40 new days are stored', changes() - c0 === 40);
  c0 = changes(); await post(rows); ok('the same 40 again write nothing', changes() - c0 === 0, changes() - c0);
  c0 = changes(); await post([{ ...rows[0], short: 55 }, rows[1]]);
  ok('a corrected day is still written, alone', changes() - c0 === 1 && sql.prepare('SELECT short FROM short_volume WHERE day = ?').get(day(1)).short === 55);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

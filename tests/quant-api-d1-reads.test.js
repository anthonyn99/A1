// quant-api's hottest D1 reads, on the real schema (2026-12-11: Cloudflare warned account 2 at 77% of its D1 daily
// operations). Each must walk an index, never the whole table, and /cortex/signals must serve every lane's horizon
// (it left 'invest' out, so Neo Cortex's Invest lane never saw a tranche).
//
// Run: node tests/quant-api-d1-reads.test.js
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
const WDIR = path.join(__dirname, '..', 'workers2', 'quant-api');
const MIG = path.join(WDIR, 'migrations');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const seen = [];
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    async first() { seen.push([q, args]); const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { seen.push([q, args]); return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { seen.push([q, args]); const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, seen, prepare: (q) => stmt(q), async batch(list) { for (const s of list) await s.run(); return []; } };
}
/** The query plan's lines for `q` with `args`. */
const plan = (db, q, args) => db.sql.prepare('EXPLAIN QUERY PLAN ' + q).all(...args).map((r) => r.detail);
const scansTable = (lines, table) => lines.some((d) => new RegExp('^SCAN ' + table + '\\b').test(d) && !/USING (COVERING )?INDEX/.test(d));

(async () => {
  const S = await import(pathToFileURL(path.join(WDIR, 'lib', 'signals.js')).href);
  const { readLatency } = await import(pathToFileURL(path.join(WDIR, 'lib', 'ledger.js')).href);
  const db = realD1(), now = Date.now(), H = 3_600_000, D = 24 * H;
  const ins = db.sql.prepare('INSERT INTO signals (id, symbol, setup, horizon, dir, at, expires, verdict, score, by, created, done, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 50, ?, ?, ?, ?)');
  const row = (id, sym, horizon, at, verdict = 'GO', done = 0, expires = at + 30 * D) => ins.run(id, sym, 'orb', horizon, 'long', at, expires, verdict, 'runner', at + 60_000, done, '{"entry":1,"stop":0.9}');
  row('d1', 'AMD', 'day', now - 10 * 60_000);
  row('s1', 'NVDA', 'swing', now - 2 * D);
  row('i1', 'SPY', 'invest', now - 3 * D);
  row('n1', 'TSLA', 'day', now - 5 * 60_000, 'NO-GO');
  row('x1', 'META', 'swing', now - D, 'GO', 1);
  row('old', 'AAPL', 'day', now - 20 * D);

  console.log('\n/cortex/signals');
  const get = async (qs) => JSON.parse(await (await S.cortexSignals({ DB: db }, new URL('https://q.test/cortex/signals?' + qs))).text()).signals.map((s) => s.id).sort();
  ok('every lane horizon by default, invest included (open GO / WATCH only)', JSON.stringify(await get('since=' + (now - 5 * D))) === '["d1","i1","s1"]', await get('since=' + (now - 5 * D)));
  ok('horizons=day: only day signals', JSON.stringify(await get('since=' + (now - 5 * D) + '&horizons=day')) === '["d1"]');
  ok('horizons=invest,swing', JSON.stringify(await get('since=' + (now - 5 * D) + '&horizons=invest,swing')) === '["i1","s1"]');
  ok('an unknown horizon alone: nothing', JSON.stringify(await get('horizons=bogus')) === '[]');
  ok('a 30-minute window: only the fresh day signal', JSON.stringify(await get('since=' + (now - 30 * 60_000))) === '["d1"]');
  const cq = db.seen.find(([q]) => /FROM signals WHERE at >= \? AND done = 0/.test(q));
  ok('the read walks the at index, not the table', cq && !scansTable(plan(db, cq[0], cq[1]), 'signals'), cq && plan(db, cq[0], cq[1]).join(' | '));

  console.log('\nPOST /signals daily count');
  const sig = { id: 'snew1', symbol: 'AMD', setup: 'orb', horizon: 'day', dir: 'long', at: now - 60_000, expires: now + H, verdict: 'GO', entry: 1, stop: 0.9, zone: [0.95, 1.05], targets: [1.1, 1.2] };
  const res = await S.postSignals({ DB: db }, new Request('https://q.test/signals', { method: 'POST', body: JSON.stringify({ signals: [sig] }) }));
  ok('a new signal is stored', res.status === 200 && JSON.parse(await res.text()).added === 1);
  const nq = db.seen.find(([q]) => /COUNT\(\*\) AS n FROM signals/.test(q));
  ok('the count walks the at index, not the table', nq && !scansTable(plan(db, nq[0], nq[1]), 'signals'), nq && plan(db, nq[0], nq[1]).join(' | '));

  console.log('\nThe ledger\'s answer times');
  for (const [k, v] of [['lat:alpaca', '[100,120]'], ['lat:yahoo', '[300]'], ['latte', '[1]'], ['LAT:x', '[2]'], ['watchlist', '[]']]) db.sql.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, 0)').run(k, v);
  db.seen.length = 0;
  const lat = await readLatency({ DB: db });
  ok('only lat: rows are read back', JSON.stringify(lat) === '{"alpaca":[100,120],"yahoo":[300]}', JSON.stringify(lat));
  const lq = db.seen[0];
  ok('the read is a key range on meta, not a scan', lq && !scansTable(plan(db, lq[0], lq[1]), 'meta'), lq && plan(db, lq[0], lq[1]).join(' | '));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

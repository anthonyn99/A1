// Helios's daily outlook (Batch 16 HR6; A1-Priv docs/TradeHub/helios-refine-6.md): workers3/quant-bot/lib/outlook.js on a REAL
// SQLite D1 with every migration. An outlook is stored once, graded once, and only marks an entry: it never blocks one.
//
// Run: node --test tests/quant-bot-outlook.test.js
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
const load = (p) => import(pathToFileURL(path.join(WDIR, p)).href);
const NOW = Date.parse('2026-12-17T17:10:00Z');   // 12:10 New York
async function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  let reads = 0;
  const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a), async first() { reads++; const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; }, async run() { return { meta: { changes: Number(sql.prepare(q).run(...args).changes) } }; } });
  const env = { DB: { prepare: (q) => stmt(q), batch: async (l) => { const out = []; for (const s of l) out.push(await s.all()); return out; } } };
  const O = await load('lib/outlook.js');
  O.resetOutlookMemo();
  const j = async (p) => (await p).json();
  return { sql, env, O, reads: () => reads, post: (b, now = NOW) => j(O.postOutlook(env, b, now)), get: (q = '') => j(O.getOutlook(env, new URL('https://x/outlook' + q))) };
}
const look = (o = {}) => ({ day: '2026-12-17', slot: 'midday', at: NOW, price: 700, inputs: [{ id: 'session', vote: 1, text: 'a rally' }, { id: 'regime', vote: -1, text: 'risk-off' }, { id: 'weekly', vote: 1, text: 'bullish', stale: true }],
  releases: [{ name: 'FOMC Rate Decision', kind: 'fomc', date: '2026-12-17', at: NOW + 25 * 60_000 }], stocks: [{ symbol: 'NVDA', tone: 'good', impact: 90, n: 2, text: 'x', at: NOW - 3_600_000 }], ...o });

test('an outlook is stored once, graded once, and an old input does not vote', async () => {
  const f = await fixture();
  assert.equal((await f.post({ outlook: look() })).ok, true);
  await f.post({ outlook: look({ price: 1 }) });
  const row = f.sql.prepare('SELECT price, votes FROM market_outlooks').get();
  assert.equal(row.price, 700, 'the first one stays');
  assert.deepEqual(JSON.parse(row.votes), { session: 1, regime: -1 });
  assert.equal((await f.get('?open=1')).rows.length, 1);
  await f.post({ grades: [{ day: '2026-12-17', slot: 'midday', move: 0.01 }] });
  await f.post({ grades: [{ day: '2026-12-17', slot: 'midday', move: -0.4 }] });
  const v = await f.get();
  assert.equal(v.outlooks[0].move, 0.01);
  assert.equal(v.record.midday.session.right, 1); assert.equal(v.record.midday.regime.right, 0);
  assert.equal(v.record.midday.session.weight, 0, 'one day earns nothing');
  assert.equal((await f.get('?open=1')).rows.length, 0);
});

test('a wrong outlook or grade is refused', async () => {
  const f = await fixture();
  for (const o of [{ day: 'today' }, { slot: 'noon' }, { at: NOW - 2 * 3_600_000 }, { price: -1 }, { inputs: [] }, { inputs: [{ id: 'guess', vote: 1, text: 'x' }] }, { inputs: [{ id: 'session', vote: 5, text: 'x' }] }, { stocks: null }]) assert.equal((await f.post({ outlook: look(o) })).ok, false, JSON.stringify(o));
  assert.equal((await f.post({})).ok, false);
  assert.equal((await f.post({ grades: [{ day: '2026-12-17', slot: 'midday', move: 3 }] })).ok, false);
  assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM market_outlooks').get().n, 0);
});

test('entries are marked with the news on the stock and a release close ahead; none is dropped or changed otherwise', async () => {
  const f = await fixture(); await f.post({ outlook: look() });
  const mk = (symbol, side) => ({ symbol, side, strategy: 's', price: 100, stop: 99, target: 103, why: 'Entry.' }), before = f.reads();
  const [a, b, c] = await f.O.stampEntries(f.env.DB, [mk('NVDA', 'long'), mk('NVDA', 'short'), mk('XOM', 'long')], NOW);
  assert.deepEqual([a.ctx.news.side, b.ctx.news.side, c.ctx.news], ['with', 'against', undefined]);
  assert.equal(a.ctx.release.inMin, 25);
  assert.match(b.why, /^Entry\. News on it today is good, against this trade\. FOMC Rate Decision is due in 25 minutes\.$/);
  assert.deepEqual([a.price, a.stop, a.target, a.symbol], [100, 99, 103, 'NVDA']);
  await f.O.stampEntries(f.env.DB, [mk('NVDA', 'long')], NOW + 60_000);
  assert.equal(f.reads() - before, 3, 'the outlook once per ten minutes, and one context row each time entries come');
  const { expectJson } = await load('lib/orders.js');
  const e = JSON.parse(expectJson({ forecast: { pWin: 0.5, expR: 0.1 }, spec: { timeframe: '5m' } }, a));
  assert.equal(e.ctx.news.side, 'with', 'it is kept with the trade');
});

test('an outlook a day old marks nothing, and an unreadable store leaves the entries alone', async () => {
  const f = await fixture(); await f.post({ outlook: look() });
  const p = { symbol: 'NVDA', side: 'long', why: 'x' };
  assert.equal((await f.O.stampEntries(f.env.DB, [p], NOW + 26 * 3_600_000))[0], p);
  f.O.resetOutlookMemo();
  assert.equal((await f.O.stampEntries({ prepare() { return { bind: () => ({ first: async () => { throw new Error('down'); } }) }; } }, [p], NOW))[0], p);
});

test('Batch 22: an entry keeps what was known of the last report and its debrief; one reported today is not known yet', async () => {
  const f = await fixture(), day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(NOW);
  f.sql.prepare('INSERT INTO bot_market_context (id, at, body) VALUES (1, ?, ?)').run(NOW, JSON.stringify({ NVDA: { asOf: NOW, next: null, reportsAt: NOW, reports: [['2026-11-18', 'amc', 1.2, 1], [day, null, 9, 1]] } }));
  f.sql.prepare("INSERT INTO report_facts (tag, day, at, kind, title, tickers, units, verdict) VALUES ('2026-11-19_nvda', '2026-11-19', 1, 'earnings', 'NVDA earnings', '[\"NVDA\"]', 4, 'v')").run();
  const [n, x] = await f.O.stampEntries(f.env.DB, [{ symbol: 'NVDA', side: 'long', price: 100, stop: 99, target: 103, why: 'Entry.' }, { symbol: 'XOM', side: 'long', why: 'Entry.' }], NOW);
  assert.equal(n.known.report, '2026-11-18'); assert.ok(Math.abs(n.known.surprise - 0.2) < 1e-9); assert.equal(n.known.debrief, '2026-11-19_nvda');
  assert.equal(n.why, 'Entry.'); assert.equal(n.price, 100); assert.equal(x.known, undefined);
  const { expectJson } = await load('lib/orders.js');
  assert.equal(JSON.parse(expectJson({ forecast: { pWin: 0.5, expR: 0.1 }, spec: { timeframe: '1d' } }, n)).known.debrief, '2026-11-19_nvda');
});

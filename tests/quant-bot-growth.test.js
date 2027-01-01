// Reads that must stay quick as the lists grow (2027-01-01), on a REAL SQLite D1 with every migration: one strategy by id,
// every stopped strategy's id, the shadow list's "has anything changed" check, open forecasts in pages, the Desk's names.
//
// Run: node --test tests/quant-bot-growth.test.js
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
const load = (p) => import(pathToFileURL(path.join(WDIR, p)).href);
function fixture(t) {
  const sql = new DatabaseSync(':memory:'), seen = [];
  t.after(() => sql.close());
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  sql.exec('DELETE FROM strategies; DELETE FROM strategy_life;');
  const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a), async first() { seen.push(q); return sql.prepare(q).get(...args) || null; },
    async all() { seen.push(q); return { results: sql.prepare(q).all(...args) }; }, async run() { seen.push(q); return { meta: { changes: Number(sql.prepare(q).run(...args).changes) } }; } });
  const env = { DB: { prepare: (q) => stmt(q), batch: async (l) => { const out = []; for (const s of l) out.push(await s.run()); return out; } } };
  const add = (id, version = 1, stage = 'retired', at = 1) => sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, version, 'h-' + id + version, 'Name ' + id, stage, JSON.stringify({ v: 2, id, version, horizon: 'day' }), '{"pass":false}', '[]', '{"trades":9}', at, at);
  return { sql, env, add, seen, plan: (q, n) => sql.prepare('EXPLAIN QUERY PLAN ' + q).all(...Array(n).fill('[]')).map((r) => r.detail).join(' | ') };
}

test('strategies: one by id reads only that one; no stopped strategy is ever left out', async (t) => {
  const f = fixture(t), L = await load('lib/lab.js');
  for (let i = 0; i < 260; i++) f.add('old-' + i, 1, 'retired', 1000 + i);
  f.add('live-one', 1, 'killed', 5); f.add('live-one', 2, 'shadow', 6);
  const get = async (q) => (await (await L.getStrategies(f.env, new URL('https://x/strategies' + q))).json()).strategies;
  const one = await get('?id=live-one');
  assert.deepEqual(one.map((s) => [s.id, s.version, s.stage]), [['live-one', 2, 'shadow']], 'the newest version');
  assert.deepEqual(await get('?id=nobody'), []);
  assert.doesNotMatch(f.plan('SELECT * FROM strategies WHERE id = ? ORDER BY version DESC LIMIT 1', 1), /SCAN/);
  const all = await get('');
  assert.equal(all.length, 261, 'a run must see every old id, or it publishes version 1 again and is refused');
  assert.equal(all.filter((s) => s.stage === 'retired' && s.report).length, L.STOPPED_FULL);
  assert.ok(all.every((s) => s.hash && s.spec && Array.isArray(s.edits)), 'the older ones keep their hash and rules');
  assert.ok(all.find((s) => s.id === 'live-one').report);
});

test('shadow: an unchanged list costs two index reads, and a reactivation still changes the stamp', async (t) => {
  const f = fixture(t), S = await load('lib/shadow.js'), { default: app, sha256Hex } = await load('worker.js');
  const ID = 'overnight-x', spec = { v: 2, id: ID, version: 1, name: 'Overnight', thesis: 'fixture', horizon: 'day', timeframe: '5m', side: 'long', maxPositions: 2, universe: { symbols: ['AMD'] },
    entry: { all: [{ ind: 'close', op: '>', than: { ind: 'vwap' } }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1 },
    window: { start: '09:35', end: '15:30' }, flattenBy: null, earningsBlackout: true, from: 'max', to: '2026-11-27', rebalance: 'none', costs: { slippageCents: 1, fees: 'webull' }, benchmark: 'SPY' };
  f.add(ID, 1, 'shadow', 50); f.sql.prepare('UPDATE strategies SET spec = ?').run(JSON.stringify(spec));
  f.sql.prepare("INSERT INTO shadow_open (id, version, at, live, body, days) VALUES (?, 1, 60, 0, '[]', 0)").run(ID);
  const ask = (tag) => S.getShadow(f.env, new Request('https://x/shadow', tag ? { headers: { 'If-None-Match': tag } } : {}), Date.parse('2026-12-17T22:00:00Z'));
  const r = await ask(), tag = r.headers.get('etag');
  assert.equal(r.status, 200);
  f.seen.length = 0;
  assert.equal((await ask(tag)).status, 304);
  assert.equal((await ask('W/' + tag)).status, 304);
  const q = f.seen.find((x) => /MAX\(updated\)/.test(x)), plan = f.plan(q, 0);
  assert.match(plan, /shadow_open_at/); assert.match(plan, /strategies_updated/); assert.doesNotMatch(q, /COUNT/);
  // Stopped, then back: the move and the old record's delete are one batch, so no poll can store a stamp between them.
  const key = 'orca_sk_fixture_growth', env = { ...f.env, ALLOWED_KEYS: await sha256Hex(key) };
  const stage = (body) => app.fetch(new Request('https://x/strategies/stage', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: JSON.stringify({ id: ID, author: 'tony', why: 'fixture', ...body }) }), env);
  assert.equal((await stage({ stage: 'retired' })).status, 200);
  const stopped = (await ask()).headers.get('etag');
  const batches = [], batch = env.DB.batch;
  env.DB.batch = async (l) => { batches.push(l.length); return batch(l); };
  const back = await stage({ stage: 'reactivate' });
  assert.equal(back.status, 200, await back.clone().text());
  assert.equal(batches.length, 1, 'one batch: all of it or none');
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM shadow_open').get().n, 0);
  assert.notEqual((await ask()).headers.get('etag'), stopped, 'the stamp moves with it');
});

test('forecasts: open ones come in pages, every row once', async (t) => {
  const f = fixture(t), F = await load('lib/forecasts.js');
  f.sql.exec('BEGIN');
  const ins = f.sql.prepare('INSERT INTO market_forecasts (id, day, kind, key, sym, bucket, at) VALUES (?,?,?,?,?,?,?)');
  for (let i = 0; i < 3100; i++) ins.run('f' + i, '2026-12-' + String(10 + (i % 5)), 'days', 'k' + i, 'SPY', 'b', 1);
  f.sql.exec('COMMIT');
  const NOW = Date.parse('2026-12-17T22:00:00Z'), get = async (q) => (await F.getForecasts(f.env, new URL('https://x/forecasts?open=1' + q), NOW)).json();
  const a = await get(''), b = await get('&skip=3000');
  assert.deepEqual([a.rows.length, a.more, b.rows.length, b.more], [3000, true, 100, undefined]);
  assert.equal(new Set([...a.rows, ...b.rows].map((r) => r.id)).size, 3100);
});

test('the Desk names every strategy in a busy batch, found by key', async (t) => {
  const f = fixture(t), D = await load('lib/desk-feed.js');
  f.sql.exec('DELETE FROM bot_events; DELETE FROM bot_meta');
  for (let i = 0; i < 80; i++) { f.add('s' + i, 2, 'retired'); f.sql.prepare("INSERT INTO bot_events (event_key, ts, day, kind, symbol, strategy, version, why) VALUES (?,?,?,?,?,?,?,?)").run('e' + i, i + 1, '2026-12-17', 'retire', 'AMD', 's' + i, 2, 'why'); }
  f.sql.prepare("INSERT INTO bot_meta (k, v, at) VALUES (?, '0', 1)").run(D.EVENTS_KEY);
  await D.feedEvents(f.env, 1000);
  const q = f.seen.find((x) => /json_each/.test(x));
  const plan = f.plan(q, 1);
  assert.doesNotMatch(plan, /SCAN s\b/, plan);
  const rows = f.sql.prepare(q).all(JSON.stringify(Array.from({ length: 80 }, (_, i) => ['s' + i, 2])));
  assert.equal(rows.length, 80);
});

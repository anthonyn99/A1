// The sources behind Control ▸ Data & AI that kept failing (Tony 2027-01-02: "many things say down or rate limited or refused"):
// Tiingo's 50 calls an hour are counted, a 429 without a Retry-After gets a short rest before its one retry, and Nasdaq's
// analyst answers come from the PC. A real SQLite D1 with every migration; no network.
// Run: node tests/quant-sources.test.js
'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const path = require('path'), fs = require('fs'), { pathToFileURL } = require('url'), { DatabaseSync } = require('node:sqlite');
const QA = path.join(__dirname, '..', 'workers2', 'quant-api'), load = (f) => import(pathToFileURL(path.join(QA, f)).href);
function d1() {
  const sql = new DatabaseSync(':memory:'), dir = path.join(QA, 'migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  const stmt = (q, a = []) => ({ bind: (...b) => stmt(q, b), async first() { return sql.prepare(q).get(...a) || null; }, async all() { return { results: sql.prepare(q).all(...a) }; }, async run() { return { meta: { changes: sql.prepare(q).run(...a).changes } }; } });
  return { sql, prepare: (q) => stmt(q), async batch(l) { for (const s of l) await s.run(); } };
}
const ledger = () => ({ notes: [], blocked: () => '', spend: () => true, note(p, ok, status) { this.notes.push([p, ok, status]); } });

test('Tiingo: the hour\'s calls are counted, and past the cap it is not asked', async (t) => {
  const { tiingo, HOUR_CAP } = await load('providers/others.js'), env = { DB: d1(), TIINGO_KEY: 'k' }, L = ledger();
  let calls = 0; t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json([]); });
  assert.ok(HOUR_CAP < 50);
  for (let i = 0; i < HOUR_CAP; i++) await tiingo.raw(L, env, 'AAPL', 0, 1);
  await assert.rejects(tiingo.raw(L, env, 'AAPL', 0, 1), /hourly limit/);
  assert.equal(calls, HOUR_CAP); assert.ok(L.notes.every((n) => n[1]));   // our own limit is never noted as Tiingo failing
  env.DB.sql.prepare("UPDATE meta SET at = at - 3600000 WHERE k = 'hour:tiingo'").run();
  await tiingo.raw(L, env, 'AAPL', 0, 1); assert.equal(calls, HOUR_CAP + 1);
});
test('a 429 that names no wait rests a moment, then is asked once more', async (t) => {
  const { call, NO_HINT_S } = await load('lib/net.js'), L = ledger(); let n = 0;
  t.mock.method(globalThis, 'fetch', async () => (n++ ? Response.json({ ok: 1 }) : new Response('', { status: 429 })));
  const t0 = Date.now(); assert.deepEqual(await call(L, 'coinbase', 'https://x.test/'), { ok: 1 });
  assert.ok(Date.now() - t0 >= NO_HINT_S * 1000 - 20); assert.deepEqual(L.notes, [['coinbase', true, 200]]);
});
test('Nasdaq\'s targets and estimates as the PC read them become the dossier\'s parts', async () => {
  const { postSummary } = await load('lib/stock.js'), env = { DB: d1() };
  const body = { items: {}, calls: { nasdaq: { n: 4, ms: [200], last: { ok: true } } }, nasdaq: {
    NVDA: { target: { data: { consensusOverview: { lowPriceTarget: 200, priceTarget: 250, highPriceTarget: 300, buy: 30, hold: 4, sell: 1 } } }, estimates: { data: { estimatesChanged: {}, changeInConsensus: {} } } }, XLV: { target: { data: null } } } };
  await postSummary(env, new Request('https://x.test/summary', { method: 'POST', body: JSON.stringify(body) }));
  const row = (s, p) => env.DB.sql.prepare('SELECT * FROM dossier_parts WHERE symbol = ? AND part = ?').get(s, p);
  assert.equal(JSON.parse(row('NVDA', 'target').body).targetMean, 250); assert.equal(row('NVDA', 'estimates').src, 'nasdaq');
  assert.match(row('XLV', 'target').error, /^nodata: /); assert.equal(row('XLV', 'estimates'), undefined);
  assert.equal(env.DB.sql.prepare("SELECT ok FROM provider_health WHERE provider = 'nasdaq'").get().ok, 1);
});
test('/usage\'s extra facts: the last send (never one held back), the last GitHub job, FINRA\'s newest day; a missing table costs only its part', async () => {
  const { usageMore } = await load('lib/usage-more.js'), env = { DB: d1() }, Q = (q, ...a) => env.DB.sql.prepare(q).run(...a);
  assert.deepEqual(await usageMore(env), { push: null, job: null, finra: null });
  const fire = (key, at, pushed, why, dev) => Q("INSERT INTO alert_fires (rule_id, trigger_key, at, kind, title, body, url, pushed, why, devices) VALUES (1, ?, ?, 'price', 't', 'b', 'u', ?, ?, ?)", key, at, pushed, why, dev);
  fire('a', 1000, 1, null, '["Windows","Android"]'); fire('b', 2000, null, 'quiet hours', null);
  Q("INSERT INTO meta (k, v, at) VALUES ('dispatch:2027-01-04:premarket', 'asked', 50), ('dispatch:2027-01-04:h1030', 'asked', 90)");
  Q("INSERT INTO short_volume (symbol, day, short, total) VALUES ('SPY', '2026-12-30', 1, 2), ('SPY', '2026-12-31', 1, 2)");
  assert.deepEqual(await usageMore(env), { push: { at: 1000, ok: true, why: null, devices: 2 }, job: { at: 90, name: 'h1030' }, finra: '2026-12-31' });
  fire('c', 3000, 0, 'HTTP 500', '[]'); Q('DROP TABLE short_volume');
  assert.deepEqual(await usageMore(env), { push: { at: 3000, ok: false, why: 'HTTP 500', devices: 0 }, job: { at: 90, name: 'h1030' }, finra: null });
});

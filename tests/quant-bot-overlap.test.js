// Batch 22 HE5: the overlap table quant-bot keeps (lib/overlap.js). Real quant-bot schema in SQLite.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

test('one table a session; a broken one is refused and an older one never replaces a newer', async (t) => {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  const bind = (sql, ...args) => ({ bind: (...v) => bind(sql, ...v), first: async () => conn.prepare(sql).get(...args), all: async () => ({ results: conn.prepare(sql).all(...args) }), run: async () => ({ meta: conn.prepare(sql).run(...args) }) });
  const { default: app, sha256Hex } = await import('../workers3/quant-bot/worker.js'), key = 'orca_sk_fixture_knowledge';
  const env = { DB: { prepare: bind }, ALLOWED_KEYS: await sha256Hex(key) };
  const ask = async (method, body, k = key) => { const r = await app.fetch(new Request('https://example.com/overlap', { method, headers: { authorization: 'Bearer ' + k }, body: body && JSON.stringify(body) }), env); return { status: r.status, ...(await r.json()) }; };
  const table = { day: '2026-12-24', days: 60, syms: ['AMD', 'NVDA', 'XOM'], beta: [1.8, 1.7, null], sd: [0.03, 0.02, 0.01], corr: [78, -5, null] };
  assert.equal((await ask('GET', undefined, 'nope')).status, 401);
  assert.equal((await ask('GET')).table, null);
  assert.equal((await ask('PUT', { table: { ...table, extra: 'x'.repeat(50) } })).n, 3);
  assert.deepEqual((await ask('GET')).table, table);
  assert.equal((await ask('PUT', { table: { ...table, corr: [78] } })).status, 400);
  assert.equal((await ask('PUT', null)).status, 400);
  await ask('PUT', { table: { ...table, day: '2026-12-22' } });
  assert.equal((await ask('GET')).table.day, '2026-12-24');
});

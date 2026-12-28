// Batch 22 HE2: Orca's debriefs kept by quant-bot (lib/reports.js). Real quant-bot schema in SQLite.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const worker = import('../workers3/quant-bot/worker.js');
const key = 'orca_sk_fixture_knowledge';

async function fixture(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  function bind(sql, ...args) {
    const query = conn.prepare(sql);
    return { bind: (...values) => bind(sql, ...values), first: async () => query.get(...args), all: async () => ({ results: query.all(...args) }), run: async () => ({ meta: query.run(...args) }) };
  }
  const DB = {
    prepare: bind,
    batch: async (statements) => {
      conn.exec('BEGIN');
      try { const out = []; for (const s of statements) out.push(await s.run()); conn.exec('COMMIT'); return out; } catch (e) { conn.exec('ROLLBACK'); throw e; }
    },
  };
  const { default: app, sha256Hex } = await worker;
  const env = { DB, ALLOWED_KEYS: await sha256Hex(key) };
  const request = async (p, { method = 'GET', body } = {}) => {
    const r = await app.fetch(new Request('https://example.com' + p, { method, headers: { authorization: 'Bearer ' + key }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: r.status, ...(await r.json()) };
  };
  return { conn, DB, env, request };
}

const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
const row = (x = {}) => ({ tag: day + '_1ab2cd.9zz0x1', at: now - 60000, kind: 'earnings', title: 'TSM, MS', tickers: ['TSM', 'MS'], units: 4, verdict: 'Beat on both.', ...x });

test('a debrief is kept once; only a newer run replaces it; the reader gets it newest first', async (t) => {
  const { conn, request } = await fixture(t);
  assert.equal((await request('/reports', { method: 'POST', body: { reports: [row(), row({ tag: day + '_cpi', kind: 'macro', title: 'CPI', tickers: [], at: now - 1000, verdict: 'Hot.' })] } })).n, 2);
  await request('/reports', { method: 'POST', body: { reports: [row({ at: now - 120000, verdict: 'older' })] } });
  let r = (await request('/reports')).reports;
  assert.deepEqual(r.map((x) => x.title), ['CPI', 'TSM, MS']);
  assert.equal(r[1].verdict, 'Beat on both.'); assert.deepEqual(r[1].tickers, ['TSM', 'MS']);
  await request('/reports', { method: 'POST', body: { reports: [row({ at: now, verdict: 'x'.repeat(19000) })] } });
  r = (await request('/reports')).reports;
  assert.equal(r[0].verdict.length, 12000);
  // An old one is found by its name or ticker, not only among the newest 60.
  assert.deepEqual((await request('/reports?days=30&q=cpi')).reports.map((x) => x.title), ['CPI']);
  assert.deepEqual((await request('/reports?days=30&q=ms')).reports.map((x) => x.title), ['TSM, MS']);
  assert.deepEqual((await request('/reports?days=30&q=%25')).reports.length, 2);
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM report_facts').get().n, 2);
});

test('bad rows are refused whole, and rows over two years old go', async (t) => {
  const { conn, request } = await fixture(t);
  for (const b of [null, {}, { reports: [] }, { reports: [row({ tag: 'x' })] }, { reports: [row({ kind: 'news' })] }, { reports: [row({ at: now + 3600000 })] }, { reports: [row({ tickers: ["A'; DROP"] })] }, { reports: [row({ verdict: ' ' })] }, { reports: [row(), row({ title: '' })] }]) {
    assert.equal((await request('/reports', { method: 'POST', body: b })).status, 400);
  }
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM report_facts').get().n, 0);
  await request('/reports', { method: 'POST', body: { reports: [row({ tag: '2023-01-05_abc' }), row()] } });
  assert.equal(conn.prepare('SELECT COUNT(*) n FROM report_facts').get().n, 1);
});

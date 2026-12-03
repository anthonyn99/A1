// Neo Cortex knowledge (2026-12-03): lessons from Tony's TradeHub Content, the videos already studied, and the
// strategies that name a lesson in `sources`. Real quant-bot schema in SQLite.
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

test('lessons: upsert by id, checked words only, linked to the strategies that cite them; studied videos are recorded', async (t) => {
  const { conn, request } = await fixture(t);
  const bad = await request('/knowledge', { method: 'POST', body: { title: 'x', author: 'claude' } });
  assert.equal(bad.status, 400);
  assert.equal((await request('/knowledge', { method: 'POST', body: { title: 'Opening drive', lesson: 'Buy the first pullback.', author: 'bob' } })).status, 400);
  assert.equal((await request('/knowledge', { method: 'POST', body: { title: 'Opening drive', lesson: 'L', author: 'claude', source_url: 'javascript:alert(1)' } })).status, 400);
  const ok = await request('/knowledge', { method: 'POST', body: { title: 'Opening drive pullback', lesson: 'After a strong first 15 minutes, the first pullback to VWAP is bought.',
    hypothesis: '5m: first touch of VWAP after a 1% opening drive, long, stop under the low', tags: ['Intraday', 'vwap!'], author: 'claude',
    source_url: 'https://www.instagram.com/p/DgYd3r3NElY/', source_title: 'nextharion' } });
  assert.equal(ok.status, 200); assert.equal(ok.id, 'k-opening-drive-pullback');
  await request('/knowledge', { method: 'POST', body: { id: ok.id, title: 'Opening drive pullback', lesson: 'Edited.', status: 'tested', author: 'claude' } });
  conn.prepare("INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES ('od-pull', 1, 'h', 'OD', 'paper', ?, '{}', '[]', 1, 1)")
    .run(JSON.stringify({ v: 2, id: 'od-pull', sources: [ok.id] }));
  const list = await request('/knowledge');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].lesson, 'Edited.'); assert.equal(list.items[0].status, 'tested');
  assert.deepEqual(list.items[0].tags, []);   // the edit sent no tags
  assert.deepEqual(list.items[0].strategies, [{ id: 'od-pull', version: 1, stage: 'paper' }]);
  assert.equal((await request('/content/studied', { method: 'POST', body: { url: 'https://www.instagram.com/p/DgYd3r3NElY/', title: 'Reel', lessons: 1 } })).status, 200);
  assert.equal((await request('/content/studied', { method: 'POST', body: { url: 'nope' } })).status, 400);
  const studied = await request('/content/studied');
  assert.equal(studied.items.length, 1); assert.equal(studied.items[0].lessons, 1);
});

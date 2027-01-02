// Helios knowledge (2026-12-03): lessons from Tony's TradeHub Content, the videos already studied, and the
// strategies that name a lesson in `sources`. Real quant-bot schema in SQLite.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const worker = import('../workers3/quant-bot/worker.js');
const key = 'orca_sk_fixture_knowledge';

test('a source keeps what became of its latest ideas: capped, https links only, and a post without them changes nothing', async (t) => {
  const { request } = await fixture(t);
  const call = (method, body) => request('/sources', { method, body });
  const row = { id: 'alvarez', name: 'Alvarez', url: 'https://a.test/', terms: 'open', every: 7, studied: 2 };
  const done = Array.from({ length: 20 }, (_, i) => ({ title: 'Idea ' + i, url: i ? 'https://a.test/' + i : 'javascript:x', at: 5, why: 'No rule', lessons: i ? [] : ['k-a'] }));
  assert.equal((await call('POST', { sources: [{ ...row, done }] })).n, 1);
  const s = (await call('GET')).sources[0];
  assert.equal(s.done.length, 12);
  assert.deepEqual(s.done[0], { title: 'Idea 0', url: null, at: 5, why: 'No rule', lessons: ['k-a'] });
  await call('POST', { sources: [{ ...row, studied: 3 }] });
  const s2 = (await call('GET')).sources[0];
  assert.equal(s2.studied, 3); assert.equal(s2.done.length, 12, 'an older PC that sends none keeps them');
});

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

// Batch 11 E7: the internet sources the PC reads (A1-Priv tools/strat/sources.mjs) and what each one taught.
test('E7: /sources keeps each source\'s numbers, refuses bad rows, and counts the lessons and strategies it gave', async (t) => {
  const { conn, request } = await fixture(t);
  const row = (id, x = {}) => ({ id, name: id === 'arxiv-tr' ? 'arXiv q-fin.TR' : 'Quantocracy', url: 'https://quantocracy.com/', terms: 'open', every: 1, lastFetch: 1000, lastOk: 1000, lastStatus: 200, lastNew: 3, queued: 2, studied: 1, lessons: 0, error: null, ...x });
  assert.equal((await request('/sources', { method: 'POST', body: { sources: [] } })).status, 400);
  assert.equal((await request('/sources', { method: 'POST', body: { sources: [row('Bad Id')] } })).status, 400);
  assert.equal((await request('/sources', { method: 'POST', body: { sources: [row('quantocracy', { url: 'http://x.example' })] } })).status, 400, 'https only');
  assert.equal((await request('/sources', { method: 'POST', body: { sources: [row('quantocracy'), row('arxiv-tr', { lastStatus: 304, lastNew: 0, error: 'timed out', terms: 'weird' })] } })).status, 200);
  await request('/knowledge', { method: 'POST', body: { id: 'k-earnings-season-spy', title: 'Earnings season and SPY', lesson: 'Holding SPY only in the weeks of earnings season, as the source claims.', tags: ['web', 'web-quantocracy'], author: 'claude', source_url: 'https://quantpedia.com/x', source_title: 'Quantocracy: Earnings Season Timing' } });
  conn.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('earn-season', 1, 'h1', 'Earn', 'shadow', JSON.stringify({ id: 'earn-season', sources: ['k-earnings-season-spy'] }), '{}', '[]', '{}', 1, 1);
  const g = await request('/sources');
  const q = g.sources.find((s) => s.id === 'quantocracy'), a = g.sources.find((s) => s.id === 'arxiv-tr');
  assert.equal(g.sources.length, 2); assert.deepEqual(g.content, { instagram: null, youtube: null });
  for (const [url, at] of [['https://www.instagram.com/p/A/', 5], ['https://www.instagram.com/p/B/', 9], ['https://www.youtube.com/watch?v=C', 7]]) conn.prepare('INSERT INTO bot_content_studied (url, title, studied, lessons, note) VALUES (?, ?, ?, 0, ?)').run(url, 't', at, '');
  assert.deepEqual((await request('/sources')).content, { instagram: 9, youtube: 7 }, 'the newest studied post of each site');
  assert.equal(q.lessons, 1, 'counted from the lessons tagged web-quantocracy'); assert.deepEqual(q.strategies, [{ id: 'earn-season', version: 1, stage: 'shadow' }]);
  assert.equal(a.lastStatus, 304); assert.equal(a.error, 'timed out'); assert.equal(a.terms, null, 'an unknown terms word is not kept');
  await request('/sources', { method: 'POST', body: { sources: [row('quantocracy', { queued: 0, studied: 3 })] } });
  assert.equal((await request('/sources')).sources.find((s) => s.id === 'quantocracy').studied, 3, 'a write updates the row');
});

test('Batch 12 AQ10: each lesson says when it was last confirmed and whether it is stale (no new write)', async () => {
  const K = await import('../workers3/quant-bot/lib/knowledge.js');
  const DAY = 86_400_000, now = Date.parse('2026-12-12T12:00:00Z');
  const rows = [{ id: 'k-old', title: 'Old', lesson: 'L', status: 'active', author: 'claude', created: 1, updated: now - 200 * DAY },
    { id: 'k-kept', title: 'Kept', lesson: 'L', status: 'active', author: 'claude', created: 1, updated: now - 200 * DAY }];
  const specs = [{ id: 's1', version: 1, stage: 'paper', updated: now - 2 * DAY, src: JSON.stringify(['k-kept']) }];
  const DB = { prepare: (q) => ({ all: async () => ({ results: /FROM bot_knowledge/.test(q) ? rows : specs }) }) };
  const items = (await (await K.getKnowledge({ DB }, now)).json()).items;
  const by = Object.fromEntries(items.map((x) => [x.id, x]));
  assert.equal(by['k-old'].stale, true);
  assert.equal(by['k-old'].confirmed, now - 200 * DAY);
  assert.equal(by['k-kept'].stale, false);                 // a paper strategy built from it confirmed it 2 days ago
  assert.equal(by['k-kept'].confirmed, now - 2 * DAY);
  assert.deepEqual(by['k-kept'].strategies, [{ id: 's1', version: 1, stage: 'paper' }]);
});

test('a stale lesson revived (Tony\'s "Test again"): confirmed now, and one idea for its Scout that names the lesson', async (t) => {
  const { conn, request } = await fixture(t);
  const made = await request('/knowledge', { method: 'POST', body: { title: 'Opening range breakouts', lesson: 'Trade the first 15-minute range break with volume.', hypothesis: 'An ORB with 1.5x volume beats a plain ORB on day trades.', author: 'claude' } });
  assert.equal(made.ok, true);
  conn.prepare('UPDATE bot_knowledge SET updated = 1 WHERE id = ?').run(made.id);
  assert.equal((await request('/knowledge')).items[0].stale, true);
  assert.equal((await request('/knowledge/revive', { method: 'POST', body: { id: 'k-nope' } })).status, 404);
  assert.equal((await request('/knowledge/revive', { method: 'POST', body: { id: 'BAD' } })).status, 400);
  const r = await request('/knowledge/revive', { method: 'POST', body: { id: made.id } });
  assert.equal(r.ok, true);
  assert.ok(r.idea && r.idea.id > 0 && !r.idea.already);
  const k = (await request('/knowledge')).items[0];
  assert.equal(k.stale, false);                              // back in the Scouts' pack
  const idea = conn.prepare("SELECT note, kind, role FROM research_requests WHERE kind = 'idea'").all();
  assert.equal(idea.length, 1);
  assert.match(idea[0].note, new RegExp('cite ' + made.id + ' in sources'));
  assert.match(idea[0].note, /1\.5x volume/);              // the hypothesis is what gets tested
  const again = await request('/knowledge/revive', { method: 'POST', body: { id: made.id } });
  assert.equal(again.idea.already, true);                    // pressed twice: still one idea waiting
  assert.equal(conn.prepare("SELECT COUNT(*) n FROM research_requests WHERE kind = 'idea'").get().n, 1);
});

test('2026-12-16: a principle never goes stale and "Test again" queues nothing; the studied list is whole', async (t) => {
  const { conn, request } = await fixture(t);
  await request('/knowledge', { method: 'POST', body: { id: 'k-waiting', title: 'Waiting', lesson: 'Most of the job is waiting.', hypothesis: 'Propose nothing without a setup.', tags: ['principle', 'patience'], author: 'claude' } });
  conn.prepare('UPDATE bot_knowledge SET updated = 1').run();
  assert.equal((await request('/knowledge')).items[0].stale, false);
  const r = await request('/knowledge/revive', { method: 'POST', body: { id: 'k-waiting' } });
  assert.equal(r.ok, true); assert.equal(r.idea, null);
  const ins = conn.prepare('INSERT INTO bot_content_studied (url, studied, lessons) VALUES (?, ?, 0)');
  for (let i = 0; i < 620; i++) ins.run('https://www.instagram.com/p/POST' + i + '/', i);
  assert.equal((await request('/content/studied')).items.length, 620, 'an old post left off the list would be watched again');
});

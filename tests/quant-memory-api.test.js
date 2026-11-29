// quant-api, Phase 8 (A1-Priv docs/TradeHub/quant/phase-08.md): the file
// archive in its own D1 database (store, dedupe, chunks, gzip, list, read,
// delete, orphaned chunks; it replaced Google Drive 2026-11-29), memory cards (Neo proposes, Tony accepts,
// the 150 cap), conversation history (one row per turn), the archive
// primitives (export, the 30-day move, purge) and restore into an empty
// database. The worker runs against a REAL SQLite (node:sqlite) with every
// migration applied, so the SQL itself is tested.
//
// Run: node tests/quant-memory-api.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const MIG = path.join(__dirname, '..', 'workers2', 'quant-api', 'migrations');
const MIG_ARC = path.join(__dirname, '..', 'workers2', 'quant-api', 'migrations-archive');

/** D1's API over node:sqlite, every migration applied. `db.writes` counts rows changed. */
function realD1(dir = MIG) {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); db.writes += Number(r.changes) || 0; return { meta: { changes: r.changes } }; },
  });
  const db = { writes: 0, sql, prepare: (q) => stmt(q), async batch(list) { sql.exec('BEGIN'); try { for (const s of list) await s.run(); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; } return []; } };
  return db;
}

(async () => {
  const W = (await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'worker.js')).href)).default;
  const FL = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'files.js')).href);
  const KEY = 'orca_sk_test_memory_0123456789', OTHER = 'orca_sk_test_vedas_9876543210';
  const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');
  const mkEnv = () => ({ DB: realD1(), ARCHIVE: realD1(MIG_ARC), ALLOWED_KEYS: hash(KEY) });
  const call = async (env, p, { method = 'GET', body, key = KEY, raw = false, type, headers: extra = {}, bytes = false } = {}) => {
    const headers = { ...(key ? { authorization: 'Bearer ' + key } : {}), ...extra };
    let b = body;
    if (body != null && !raw) { headers['content-type'] = 'application/json'; b = JSON.stringify(body); }
    if (type) headers['content-type'] = type;
    const r = await W.fetch(new Request('https://quant-api.test' + p, { method, headers, body: b }), env, null);
    if (bytes) return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), headers: r.headers };
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch (e) {}
    return { status: r.status, body: j, text, headers: r.headers };
  };
  let env = mkEnv(), r;

  console.log('\nThe file archive');
  const zlib = require('zlib');
  r = await call(env, '/files/health');
  ok('health: set up, empty', r.status === 200 && r.body.configured && r.body.files === 0 && r.body.last === null);
  ok('a key quant-api does not accept is refused (another profile\'s)', (await call(env, '/files/health', { key: OTHER })).status === 403 && (await call(env, '/files/list', { key: OTHER })).status === 403);
  ok('no ARCHIVE binding: health says not set up, a write says why (503)', !(await call({ ...env, ARCHIVE: undefined }, '/files/health')).body.configured && (await call({ ...env, ARCHIVE: undefined }, '/files/f?path=a/b.json', { method: 'PUT', raw: true, body: '{}' })).status === 503);
  r = await call(env, '/files/f?path=ledger/2026-11.jsonl', { method: 'PUT', raw: true, body: '{"id":"s1"}\n' });
  ok('a file is stored at its path', r.status === 200 && r.body.path === 'ledger/2026-11.jsonl' && !r.body.skipped && /^f[0-9a-f]{20}$/.test(r.body.id), JSON.stringify(r.body));
  const fid = r.body.id, aw0 = env.ARCHIVE.writes;
  r = await call(env, '/files/f?path=TradeHub/ledger/2026-11.jsonl', { method: 'PUT', raw: true, body: '{"id":"s1"}\n' });
  ok('the same content again (an old TradeHub/ prefix dropped): skipped, nothing written', r.body.skipped && r.body.id === fid && env.ARCHIVE.writes === aw0);
  r = await call(env, '/files/f?path=ledger/2026-11.jsonl', { method: 'PUT', raw: true, body: '{"id":"s1"}\n{"id":"s2"}\n' });
  ok('new content at the same path: same id, the old chunks removed', !r.body.skipped && r.body.id === fid && (await env.ARCHIVE.prepare('SELECT COUNT(*) AS n FROM chunks').first()).n === 1);
  r = await call(env, '/files/f/' + fid);
  ok('read it back', r.status === 200 && r.text === '{"id":"s1"}\n{"id":"s2"}\n' && r.headers.get('x-path') === 'ledger/2026-11.jsonl' && !r.headers.get('x-encoding'));
  // Gzipped text from the runner: kept as sent, marked, handed back marked.
  const gz = zlib.gzipSync(Buffer.from('{"a":1}\n'.repeat(500)));
  r = await call(env, '/files/f?path=history/2026-10.jsonl', { method: 'PUT', raw: true, body: gz, type: 'application/x-ndjson', headers: { 'content-encoding': 'gzip' } });
  const gid = r.body.id;
  r = await call(env, '/files/f/' + gid, { bytes: true });
  ok('gzipped text: stored as sent (small), x-encoding: gzip on the way out', r.headers.get('x-encoding') === 'gzip' && zlib.gunzipSync(r.bytes).toString().length === 4000 && r.bytes.length < 200);
  // A file bigger than a chunk (1 MB) is split and joined again.
  const big = crypto.randomBytes(FL.CHUNK * 2 + 123);
  r = await call(env, '/files/f?path=backup/d1-2026-11-13.json.gz', { method: 'PUT', raw: true, body: big, type: 'application/gzip' });
  const bid = r.body.id;
  ok('a 2 MB file: three chunks', (await env.ARCHIVE.prepare('SELECT COUNT(*) AS n FROM chunks WHERE sha = ?').bind(r.body.sha).first()).n === 3);
  r = await call(env, '/files/f/' + bid, { bytes: true });
  ok('...joined back byte for byte', Buffer.compare(r.bytes, big) === 0);
  await call(env, '/files/f?path=backup/copy.json.gz', { method: 'PUT', raw: true, body: big, type: 'application/gzip' });
  ok('the same content under a second path is kept once', (await env.ARCHIVE.prepare('SELECT COUNT(*) AS n FROM chunks').first()).n === 5);
  ok('paths that climb or are odd are refused', (await call(env, '/files/f?path=../x', { method: 'PUT', raw: true, body: 'x' })).status === 400 && (await call(env, '/files/f?path=a/<b>', { method: 'PUT', raw: true, body: 'x' })).status === 400);
  r = await call(env, '/files/list?prefix=backup/');
  ok('list: by prefix, newest name first', r.body.files.map((f) => f.path).join() === 'backup/d1-2026-11-13.json.gz,backup/copy.json.gz');
  r = await call(env, '/files/health');
  ok('health: count, bytes, and the newest backup', r.body.files === 4 && r.body.last.path === 'backup/d1-2026-11-13.json.gz' && r.body.stored > FL.CHUNK * 2);
  r = await call(env, '/files/f/' + bid, { method: 'DELETE' });
  ok('delete one of two paths: its chunks stay (the other names them)', r.status === 200 && (await env.ARCHIVE.prepare('SELECT COUNT(*) AS n FROM chunks').first()).n === 5);
  await call(env, '/files/f/' + (await call(env, '/files/list?prefix=backup/')).body.files[0].id, { method: 'DELETE' });
  ok('...delete the last: the chunks go too', (await env.ARCHIVE.prepare('SELECT COUNT(*) AS n FROM chunks').first()).n === 2);
  ok('an unknown id: 404', (await call(env, '/files/f/fnosuchfile12345', {})).status === 404 && (await call(env, '/files/f/fnosuchfile12345', { method: 'DELETE' })).status === 404);
  ok('its own database: the main one has no chunks table', !(await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'chunks'").first()));

  console.log('\nMemory cards');
  env = mkEnv();
  r = await call(env, '/memory', { method: 'POST', body: { card: { kind: 'lesson', text: 'Do not chase a gap over 3% at the open', source: 'neo', evidence: 't123' } } });
  const proposed = r.body.id;
  ok('Neo\'s card is stored as PROPOSED', r.body.state === 'proposed');
  r = await call(env, '/memory/' + proposed, { method: 'PATCH', body: { state: 'active', by: 'neo' } });
  ok('Neo cannot make a card active (403)', r.status === 403);
  r = await call(env, '/memory/' + proposed, { method: 'PATCH', body: { state: 'active', by: 'tony' } });
  ok('Tony accepts it: active', r.status === 200 && (await call(env, '/memory?state=active')).body.cards.some((c) => c.id === proposed));
  await call(env, '/memory/' + proposed, { method: 'PATCH', body: { text: 'Do not chase a gap over 3% in the first 5 minutes', pinned: true } });
  r = await call(env, '/memory?state=active');
  ok('...he edits and pins it', r.body.cards[0].text === 'Do not chase a gap over 3% in the first 5 minutes' && r.body.cards[0].pinned);
  r = await call(env, '/memory', { method: 'POST', body: { card: { kind: 'preference', text: 'Swing trades only on Fridays', source: 'tony' } } });
  ok('Tony\'s own card is active at once', r.body.state === 'active');
  ok('a card over 240 characters or of an unknown kind is refused', (await call(env, '/memory', { method: 'POST', body: { card: { kind: 'fact', text: 'x'.repeat(241), source: 'tony' } } })).status === 400 && (await call(env, '/memory', { method: 'POST', body: { card: { kind: 'mood', text: 'x', source: 'tony' } } })).status === 400);
  ok('a card that does not say whose it is is refused (never taken as Tony\'s)', (await call(env, '/memory', { method: 'POST', body: { card: { kind: 'fact', text: 'who?' } } })).status === 400);
  r = await call(env, '/memory/' + proposed, { method: 'DELETE' });
  ok('he deletes one', r.status === 200 && !(await call(env, '/memory')).body.cards.some((c) => c.id === proposed));
  // The 150 cap: 150 active (one pinned, the oldest), then one more.
  env = mkEnv();
  const now = Date.now(), ins = env.DB.sql.prepare("INSERT INTO memory_cards (id, kind, text, source, created, last_used, pinned, state) VALUES (?, 'fact', 'x', 'tony', ?, ?, ?, 'active')");
  for (let i = 0; i < 150; i++) ins.run('mcard' + String(i).padStart(4, '0'), now - 1e6 + i, now - 1e6 + i, i === 0 ? 1 : 0);
  r = await call(env, '/memory', { method: 'POST', body: { card: { kind: 'fact', text: 'the 151st', source: 'tony' } } });
  const act = (await call(env, '/memory?state=active')).body.cards.map((c) => c.id), arch = (await call(env, '/memory?state=archived')).body.cards.map((c) => c.id);
  ok('at most 150 active: the least recently used UNPINNED one is archived (the pinned oldest stays)', act.length === 150 && arch.join() === 'mcard0001' && act.includes('mcard0000') && act.includes(r.body.id), arch.join());
  await call(env, '/memory/used', { method: 'POST', body: { ids: ['mcard0002'] } });
  await call(env, '/memory', { method: 'POST', body: { card: { kind: 'fact', text: 'the 152nd', source: 'tony' } } });
  ok('...a card just used is kept; the next least recently used goes', (await call(env, '/memory?state=archived')).body.cards.map((c) => c.id).sort().join() === 'mcard0001,mcard0003');
  // At the cap, accepting an old proposal (or restoring an archived card) keeps THAT card: it counts as just used.
  env.DB.sql.prepare("INSERT INTO memory_cards (id, kind, text, source, created, last_used, pinned, state) VALUES ('mproposal10d', 'lesson', 'old idea', 'neo', ?, NULL, 0, 'proposed')").run(now - 10 * 86400000);
  await call(env, '/memory/mproposal10d', { method: 'PATCH', body: { state: 'active', by: 'tony' } });
  await call(env, '/memory/mcard0001', { method: 'PATCH', body: { state: 'active', by: 'tony' } });
  const act2 = (await call(env, '/memory?state=active')).body.cards.map((c) => c.id);
  ok('at the cap, an accepted proposal and a restored card stay active (an older one is archived instead)', act2.length === 150 && act2.includes('mproposal10d') && act2.includes('mcard0001'));

  console.log('\nHistory');
  env = mkEnv();
  const w0 = env.DB.writes;
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'cabcdef1', turn: { role: 'q', text: 'Is NVDA a buy here?', tickers: ['nvda'], mode: 'voice' } } });
  const w1 = env.DB.writes;
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'cabcdef1', turn: { role: 'a', text: 'WATCH: base breakout not confirmed.', verdict: 'WATCH', tickers: ['NVDA'], facts: ['f1'], model: 'groq' } } });
  const w2 = env.DB.writes;
  ok('one row per turn (the conversation row only with the first)', w1 - w0 === 2 && w2 - w1 === 1, `${w1 - w0}, ${w2 - w1}`);
  r = await call(env, '/history');
  ok('the list: title from the first question, turns, tickers, verdicts', r.body.conversations.length === 1 && r.body.conversations[0].turns === 2 && r.body.conversations[0].title === 'Is NVDA a buy here?' && r.body.conversations[0].tickers.join() === 'NVDA' && r.body.conversations[0].verdicts.join() === 'WATCH');
  r = await call(env, '/history/cabcdef1');
  ok('a conversation\'s turns in order, with mode, model, facts', r.body.turns.length === 2 && r.body.turns[0].mode === 'voice' && r.body.turns[1].model === 'groq' && r.body.turns[1].facts[0] === 'f1');
  r = await call(env, '/history/turns?after=0');
  const seq2 = r.body.turns[1].seq;
  ok('turns after a cursor, in stored order, with their conversation (the search index reads these)', r.body.turns.length === 2 && r.body.turns[0].title === 'Is NVDA a buy here?' && r.body.turns[1].verdict === 'WATCH' && (await call(env, '/history/turns?after=' + seq2)).body.turns.length === 0);
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'cabcdef1', turn: { role: 'q', text: 'from a phone whose clock is behind', at: Date.now() - 3600000 } } });
  ok('...a turn stamped EARLIER (a clock behind) still comes after the cursor: the order is the database\'s, not the clock\'s', (await call(env, '/history/turns?after=' + seq2)).body.turns.map((t) => t.text).join() === 'from a phone whose clock is behind');
  await call(env, '/history/cabcdef1', { method: 'PATCH', body: { pinned: true } });
  ok('pin', (await call(env, '/history')).body.conversations[0].pinned);
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'cold00001', turn: { role: 'q', text: 'old question', at: Date.now() - 40 * 86400000 } } });
  env.DB.sql.prepare("UPDATE history SET created = ? WHERE id = 'cold00001'").run(Date.now() - 40 * 86400000);
  env.DB.sql.prepare("UPDATE history_turns SET at = ? WHERE conv = 'cabcdef1'").run(Date.now() - 50 * 86400000);
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'cold00002', turn: { role: 'q', text: 'another old one', at: Date.now() - 45 * 86400000 } } });
  env.DB.sql.prepare("UPDATE history SET created = ? WHERE id = 'cold00002'").run(Date.now() - 45 * 86400000);
  r = await call(env, '/history/old?days=30');
  const before = r.body.before;
  ok('the 30-day rule: only the unpinned old conversations, with their turns and the cut used', r.body.conversations.map((c) => c.id).sort().join() === 'cold00001,cold00002' && r.body.conversations[0].turns.length === 1 && before > 0);
  ok('purge needs the cut', (await call(env, '/history/purge', { method: 'POST', body: { ids: ['cold00001'] } })).status === 400);
  // While the archive was busy, Tony continued cold00002: its new turn must not be purged unarchived.
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'cold00002', turn: { role: 'q', text: 'continued just now' } } });
  r = await call(env, '/history/purge', { method: 'POST', body: { ids: ['cold00001', 'cold00002', 'cabcdef1'], before } });
  const left = (await call(env, '/history')).body.conversations.map((c) => c.id).sort();
  ok('purge removes only what is still old: the pinned one stays, the one continued since stays', left.join() === 'cabcdef1,cold00002' && r.body.ids.join() === 'cold00001' && !(await env.DB.prepare("SELECT 1 AS x FROM history_turns WHERE conv = 'cold00001'").first()));
  ok('delete all needs the confirmation', (await call(env, '/history', { method: 'DELETE' })).status === 400 && (await call(env, '/history?confirm=delete-all', { method: 'DELETE' })).status === 200 && !(await call(env, '/history')).body.conversations.length);

  console.log('\nBackup and restore');
  env = mkEnv();
  env.DB.sql.exec("INSERT INTO signals (id, symbol, setup, horizon, dir, at, expires, verdict, score, regime, by, created, body, status, done) VALUES ('sx1', 'NVDA', 'orb', 'day', 'long', 1, 2, 'GO', 80, 'On', 'page', 3, '{}', 'open', 0)");
  env.DB.sql.exec("INSERT INTO meta (k, v, at) VALUES ('watchlist', '[\"NVDA\"]', 1), ('drive:token', 'v1.secret', 1)");
  await call(env, '/memory', { method: 'POST', body: { card: { kind: 'fact', text: 'kept across a restore', source: 'tony' } } });
  await call(env, '/history/turn', { method: 'POST', body: { conv: 'crestore1', turn: { role: 'q', text: 'hello' } } });
  r = await call(env, '/export/tables');
  const tables = r.body.tables;
  ok('export lists every table (not Cloudflare\'s or SQLite\'s own)', tables.some((t) => t.table === 'signals' && t.rows === 1) && tables.some((t) => t.table === 'memory_cards') && !tables.some((t) => /^(_cf_KV|d1_migrations|sqlite_)/.test(t.table)));
  ok('...the Drive token is never in a backup', tables.find((t) => t.table === 'meta').rows === 1);
  const dump = {};
  for (const t of tables) { dump[t.table] = []; for (let off = 0; ; off += 500) { const p = await call(env, `/export?table=${t.table}&offset=${off}`); dump[t.table].push(...p.body.rows); if (!p.body.more) break; } }
  const env2 = mkEnv();
  // The new database is already alive: Drive connected (its token) and a usage row, as any worker call makes.
  env2.DB.sql.exec("INSERT INTO meta (k, v, at) VALUES ('drive:token', 'v1.new', 5); INSERT INTO usage (day, service, n) VALUES ('2026-11-14', 'yahoo', 3)");
  ok('restore needs the typed confirmation', (await call(env2, '/restore', { method: 'POST', body: { table: 'signals', rows: dump.signals } })).status === 400);
  const codes = [];
  for (const [t, rows] of Object.entries(dump)) for (let i = 0; i < Math.max(1, rows.length); i += 100) codes.push((await call(env2, '/restore', { method: 'POST', body: { confirm: 'restore into an empty database', table: t, rows: rows.slice(i, i + 100), offset: i } })).status);
  ok('...on a database already alive (Drive token, usage rows) every table restores (no false "not empty")', codes.every((s) => s === 200), codes.join());
  ok('...its own Drive token is kept, never replaced from a backup', (await env2.DB.prepare("SELECT v FROM meta WHERE k = 'drive:token'").first()).v === 'v1.new');
  ok('at most 100 rows a call', (await call(mkEnv(), '/restore', { method: 'POST', body: { confirm: 'restore into an empty database', table: 'signals', rows: Array(101).fill({ id: 'x' }), offset: 0 } })).status === 400);
  // Every table reproduced; usage, provider_health and meta also hold what the new worker wrote itself, so there every backed-up row must be present.
  const same = await (async () => { for (const t of tables) { const a = (await call(env, `/export?table=${t.table}`)).body.rows, b = (await call(env2, `/export?table=${t.table}`)).body.rows; if (t.volatile ? !a.every((x) => b.some((y) => JSON.stringify(y) === JSON.stringify(x))) : JSON.stringify(a) !== JSON.stringify(b)) return t.table; } return true; })();
  ok('a backup restored into an empty database reproduces every table', same === true, same);
  r = await call(env2, '/restore', { method: 'POST', body: { confirm: 'restore into an empty database', table: 'signals', rows: dump.signals, offset: 0 } });
  ok('...and a restore over live data is refused (409)', r.status === 409);
  ok('unknown tables are refused', (await call(env, '/export?table=sqlite_master')).status === 400 && (await call(env, '/export?table=drop%20table')).status === 400);

  console.log('\nFile rules');
  const src = ['drive.js', 'memory.js', 'archive.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', f), 'utf8')).join('\n');
  ok('no KV anywhere in Phase 8\'s worker code', !/env\.(KV|[A-Z_]*KV)\b|\.put\(.*kv/i.test(src.replace(/no KV|never KV|not KV/gi, '')));
  const mig = fs.readFileSync(path.join(MIG, '0008_memory.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('migration 0008 only adds', !/\b(DROP|ALTER|DELETE|UPDATE)\b/i.test(mig) && /CREATE TABLE IF NOT EXISTS memory_cards/.test(mig));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

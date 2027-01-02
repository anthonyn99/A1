// The one refresh broker (Batch 16 HR4; A1-Priv docs/TradeHub/helios-refine-6.md): workers3/quant-bot/lib/fresh.js and its
// rules in core/fresh.js, on a REAL SQLite D1 with every migration. Ask again and again, and all at once: one refresh
// starts, and no source ever passes its daily cap.
//
// Run: node --test tests/quant-bot-fresh.test.js
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('crypto');

const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
const load = (p) => import(pathToFileURL(path.join(WDIR, p)).href);
const KEY = 'orca_sk_test_tony_key_fresh';
const ny = (d, hm) => Date.parse(`${d}T${hm}:00-05:00`);
const THU = '2026-12-17', SAT = '2026-12-19', MIN = 60_000;
async function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? Number(v) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a.map(norm)), async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; }, async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } });
  const env = { DB: { prepare: (q) => stmt(q), batch: async (l) => { const out = []; for (const s of l) out.push(await s.run()); return out; } }, ALLOWED_KEYS: createHash('sha256').update(KEY).digest('hex') };
  const F = await load('lib/fresh.js'), S = await load('lib/state.js'), H = await load('lib/hosts.js');
  const j = async (p) => (await p).json();
  const ask = (source, at, now, o = {}) => j(F.postRefresh(env, { source, who: 'Day Scout', why: 'test', ...(at ? { at } : {}), ...o }, now));
  return { sql, env, F, S, H, j, ask, done: (id, now, o = {}) => j(F.doneRefresh(env, { id, ok: true, at: now, ...o }, now)), get: (now) => j(F.getRefresh(env, now)) };
}

test('how old is too old: in the session, outside it, and each report by its own due time', async () => {
  const { isOld } = await load('core/fresh.js');
  const noon = ny(THU, '12:20'), night = ny(THU, '21:00'), sat = ny(SAT, '12:00');
  assert.equal(isOld('market', ny(THU, '12:02'), noon), false);
  assert.equal(isOld('market', ny(THU, '11:32'), noon), true, 'a half-hour build never landed');
  assert.equal(isOld('market', ny(THU, '08:31'), ny(THU, '10:05')), false, 'before the first session build lands');
  assert.equal(isOld('market', ny(THU, '16:11'), night), false, 'the close is the last word of the day');
  assert.equal(isOld('market', ny('2026-12-18', '16:11'), sat), false, 'and of the weekend');
  assert.equal(isOld('scanner', ny(THU, '12:12'), noon), true);
  assert.equal(isOld('scanner', ny(THU, '15:58'), night), false);
  assert.equal(isOld('news', ny(THU, '11:20'), noon), true); assert.equal(isOld('news', ny(THU, '15:20'), night), false);
  assert.equal(isOld('daily', ny('2026-12-16', '08:06'), noon), true, 'yesterday\'s report');
  assert.equal(isOld('daily', ny('2026-12-16', '08:06'), ny(THU, '07:30')), false, 'before today\'s is due, yesterday\'s is the newest there is');
  assert.equal(isOld('movers', ny('2026-12-16', '17:05'), noon), false); assert.equal(isOld('movers', ny('2026-12-16', '17:05'), night), true);
  assert.equal(isOld('weekly', ny('2026-12-12', '10:05'), noon), false); assert.equal(isOld('weekly', ny('2026-12-12', '10:05'), sat), true);
  assert.equal(isOld('market', null, noon), true);
});

test('a fresh copy starts nothing; an old one starts once, however many ask', async () => {
  const f = await fixture(), now = ny(THU, '12:20'), old = now - 60 * MIN;
  assert.equal((await f.ask('market', now - 5 * MIN, now)).state, 'fresh');
  const all = await Promise.all(Array.from({ length: 12 }, () => f.ask('market', old, now)));
  assert.equal(all.filter((r) => r.state === 'start').length, 1); assert.equal(all.filter((r) => r.state === 'running').length, 11);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM refreshes').get().n, 1);
  const row = f.sql.prepare('SELECT who, why, state FROM refreshes').get();
  assert.deepEqual({ ...row }, { who: 'Day Scout', why: 'test', state: 'running' }, 'who asked and why are kept');
});

test('the caps hold through a whole day of asking every minute', async () => {
  const f = await fixture(), { SOURCES } = await load('core/fresh.js');
  for (let t = ny(THU, '00:05'); t < ny(THU, '23:55'); t += MIN) for (const id of Object.keys(SOURCES)) {
    const r = await f.ask(id, 1, t);                       // a copy that is always too old, the worst case
    if (r.state === 'start') await f.done(r.id, t, { ok: t % 2 === 0, at: undefined });   // failures count too
  }
  const n = Object.fromEntries(f.sql.prepare('SELECT source, COUNT(*) AS n FROM refreshes GROUP BY source').all().map((r) => [r.source, r.n]));
  for (const [id, s] of Object.entries(SOURCES)) assert.ok((n[id] || 0) <= s.cap && n[id] >= 1, `${id}: ${n[id]} of ${s.cap}`);
  assert.equal((await f.ask('news', 1, ny(THU, '23:56'))).why, "today's 2 refreshes are used");
  assert.equal((await f.ask('news', 1, ny('2026-12-18', '00:30'))).state, 'start', 'a new day, a new count');
});

test('Orca: no report before its grace, none on a weekend, one a day; a lost refresh frees its place', async () => {
  const f = await fixture();
  assert.match((await f.ask('daily', 1, ny(THU, '08:30'))).why, /starts by itself/);
  assert.match((await f.ask('daily', 1, ny(SAT, '12:00'))).why, /trading days only/);
  assert.equal((await f.ask('daily', 1, ny(THU, '10:00'), { force: true })).state, 'start');
  assert.equal((await f.ask('daily', 1, ny(THU, '10:20'))).state, 'running');
  assert.match((await f.ask('daily', 1, ny(THU, '13:00'))).why, /one refresh is used/, 'lost after 45 minutes, but it counted');
  assert.equal((await f.ask('daily', ny(THU, '08:12'), ny(THU, '13:00'), { force: true })).state, 'fresh', 'asking by name never rebuilds a current report');
  const g = await fixture();
  await g.ask('market', 1, ny(THU, '12:00'));   // its run dies
  assert.equal((await g.ask('market', 1, ny(THU, '12:10'))).state, 'running');
  assert.equal((await g.ask('market', 1, ny(THU, '12:13'))).state, 'start');
});

test('queued for the PC: the beat carries it, one host takes it, a copy that was current is not counted', async () => {
  const f = await fixture(), now = ny(THU, '12:20');
  const id = f.sql.prepare("INSERT INTO refreshes (day, source, who, why, state, asked) VALUES (?, 'news', 'Tony', 'asked Iris', 'queued', ?)").run(THU, now).lastInsertRowid;
  const beat = await f.j(f.H.postBeat(f.env, { host: 'pc', jobs: ['scan'], seen: { news: now - 9e6, junk: 5 } }, now));
  assert.equal(beat.refresh.length, 1); assert.equal(beat.refresh[0].source, 'news');
  assert.equal((await f.j(f.H.postBeat(f.env, { host: 'live' }, now))).refresh, undefined);
  assert.deepEqual([(await f.j(f.F.takeRefresh(f.env, { id: Number(id) }, now))).taken, (await f.j(f.F.takeRefresh(f.env, { id: Number(id) }, now))).taken], [true, false]);
  assert.equal((await f.get(now)).sources.find((x) => x.id === 'news').at, now - 9e6, 'the beat says how new the copy is');
  await f.done(Number(id), now, { unused: true, note: 'a News search is running' });
  const s = (await f.get(now)).sources.find((x) => x.id === 'news');
  assert.equal(s.used, 0); assert.equal(s.open, null); assert.equal(s.last.note, 'a News search is running', 'why it was not done is still shown');
});

test('the switch: off refuses and drops what waits; Claude may turn it off, never on', async () => {
  const f = await fixture(), now = ny(THU, '12:20');
  const put = (on, author, version) => f.j(f.S.putSettings(f.env, { settings: { refresh: { on } }, version, author, reason: 'test' }, now));
  assert.equal((await f.get(now)).on, true, 'on by default');
  const q = await f.ask('news', 1, now, { queue: true }); assert.equal(q.state, 'queued');
  const g = await fixture();   // the PC is off: what it never took lapses and is not counted
  for (const m of [0, 15, 30, 45]) assert.equal((await g.ask('news', 1, now + m * MIN, { queue: true })).state, 'queued');
  assert.equal((await put(false, 'claude', 0)).ok, true);
  assert.match((await f.ask('market', 1, now)).why, /switched off/);
  assert.equal((await f.j(f.F.takeRefresh(f.env, { id: q.id }, now))).taken, false);
  assert.match((await put(true, 'claude', 1)).error, /only Tony/); assert.equal((await put(true, 'tony', 1)).ok, true);
  assert.match((await f.j(f.S.putSettings(f.env, { settings: { refresh: { on: 'yes' } }, version: 2, author: 'tony', reason: 'x' }, now))).error, /refresh is/);
});

test('refused: an unknown source, no name, no reason, no key', async () => {
  const f = await fixture(), W = await load('worker.js');
  for (const b of [{ source: 'webull', who: 'a', why: 'b' }, { source: 'news', why: 'b' }, { source: 'news', who: 'a' }, null]) assert.equal((await f.F.postRefresh(f.env, b)).status, 400);
  assert.equal((await W.default.fetch(new Request('https://quant-bot.test/refresh'), f.env)).status, 401);
  const r = await W.default.fetch(new Request('https://quant-bot.test/refresh', { headers: { authorization: 'Bearer ' + KEY } }), f.env);
  assert.equal(r.status, 200); assert.equal((await r.json()).sources.length, 7);
});

test('a refresh nobody took, or that never reported, does not stay open forever (2027-01-02)', async () => {
  const f = await fixture(), now = ny(THU, '12:20'), old = now - 60 * MIN, row = (id) => f.sql.prepare('SELECT state, note FROM refreshes WHERE id = ?').get(id);
  const q = await f.ask('market', old, now, { queue: true }), r = await f.ask('scanner', old, now);
  assert.equal((await f.F.openRefreshes(f.env.DB, now + MIN)).length, 2);
  const later = now + 9 * 60 * MIN;
  assert.deepEqual(await f.F.openRefreshes(f.env.DB, later), []);
  assert.equal(row(q.id).state, 'void'); assert.match(row(q.id).note, /did not take it/);
  assert.equal(row(r.id).state, 'failed'); assert.match(row(r.id).note, /never reported back/);
  assert.equal((await f.done(r.id, later)).changed, true, 'a late report still counts'); assert.equal(row(r.id).state, 'done');
  assert.equal((await f.done(q.id, later)).changed, false);
});

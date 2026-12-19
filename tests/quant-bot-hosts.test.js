// Where Helios's jobs run (Batch 7 F7; A1-Priv docs/TradeHub/quant-roles.md): quant-bot's host table
// (workers3/quant-bot/lib/hosts.js: beats, leases, the cut-over list in bot_meta) on a REAL SQLite D1 with every migration.
//
// Run: node tests/quant-bot-hosts.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('crypto');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  let writes = 0;
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); writes += Number(r.changes); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), writes: () => writes };
}
const KEY = 'orca_sk_test_tony_key_hosts_1';
const env = () => ({ DB: realD1(), ALLOWED_KEYS: createHash('sha256').update(KEY).digest('hex') });
const call = (W, e, method, p, body) => W.default.fetch(new Request('https://quant-bot.test' + p, { method, headers: { authorization: 'Bearer ' + KEY }, body: body ? JSON.stringify(body) : undefined }), e);
const j = async (r) => ({ status: r.status, ...(await r.json()) });

(async () => {
  const W = await import(pathToFileURL(path.join(WDIR, 'worker.js')).href);
  const H = await import(pathToFileURL(path.join(WDIR, 'lib', 'hosts.js')).href);
  const e = env();

  console.log('\nThe table');
  let h = await j(await call(W, e, 'GET', '/host'));
  ok('empty: no beats, nothing cut over, no leases', h.ok && h.cutover.length === 0 && Object.keys(h.beats).length === 0 && Object.keys(h.leases).length === 0);
  ok('no key → 401', (await W.default.fetch(new Request('https://quant-bot.test/host'), e)).status === 401);

  console.log('\nBeats');
  ok('a beat from an unknown host is refused', (await call(W, e, 'POST', '/host/beat', { host: 'laptop' })).status === 400);
  const b = await j(await call(W, e, 'POST', '/host/beat', { host: 'vm', jobs: ['web', 'replay', 'nonsense'], version: 'abc1234' }));
  ok('a beat writes one row', b.ok && e.DB.writes() === 1);
  await call(W, e, 'POST', '/host/beat', { host: 'pc', jobs: ['study'] });
  h = await j(await call(W, e, 'GET', '/host'));
  ok('beats read back with their time and jobs (unknown jobs dropped)', h.beats.vm && h.beats.vm.jobs.join() === 'web,replay' && h.beats.vm.version === 'abc1234' && Number.isFinite(h.beats.vm.at) && h.beats.pc.jobs.join() === 'study');
  await call(W, e, 'POST', '/host/beat', { host: 'vm', jobs: ['web'] });
  ok('a second beat updates the same row (no growth)', e.DB.sql.prepare("SELECT COUNT(*) n FROM bot_meta WHERE k LIKE 'host:%'").get().n === 2);

  console.log('\nLeases');
  const t0 = Date.now() - 10 * 86400_000;   // in the past, so these leases are long expired for GET /host below
  let l = await j(await H.postLease(e.env || e, { host: 'vm', job: 'scout', ttl: 2700 }, t0));
  ok('the first host takes the lease', l.ok && l.granted === true && l.holder === 'vm' && l.until === t0 + 2700_000);
  l = await j(await H.postLease(e, { host: 'pc', job: 'scout', ttl: 2700 }, t0 + 60_000));
  ok('the other host is refused while it holds', l.granted === false && l.holder === 'vm');
  l = await j(await H.postLease(e, { host: 'vm', job: 'scout', ttl: 2700 }, t0 + 120_000));
  ok('the holder renews it', l.granted === true && l.until === t0 + 120_000 + 2700_000);
  l = await j(await H.postLease(e, { host: 'pc', job: 'scout', ttl: 2700 }, t0 + 120_000 + 2700_000));
  ok('an expired lease goes to the other host (a host that died never blocks forever)', l.granted === true && l.holder === 'pc');
  l = await j(await H.postLease(e, { host: 'cloud', job: 'study', ttl: 3600 }, t0));
  ok("Claude's cloud task may hold a lease (OC5), and the PC then waits", l.granted === true && (await j(await H.postLease(e, { host: 'pc', job: 'study', ttl: 3600 }, t0 + 1000))).granted === false);
  ok('...but is no host: it cannot beat', (await H.postBeat(e, { host: 'cloud', jobs: [] }, t0)).status === 400);
  await H.postLease(e, { host: 'vm', job: 'scout', release: true }, t0 + 120_000 + 2700_001);
  ok('a release by the wrong host does nothing', (await j(await H.postLease(e, { host: 'vm', job: 'scout', ttl: 60 }, t0 + 120_000 + 2700_002))).granted === false);
  await H.postLease(e, { host: 'pc', job: 'scout', release: true }, t0 + 120_000 + 2700_003);
  ok('the holder releases it; the other host takes it at once', (await j(await H.postLease(e, { host: 'vm', job: 'scout', ttl: 60 }, t0 + 120_000 + 2700_004))).granted === true);
  ok('bad job or ttl → 400', (await call(W, e, 'POST', '/host/lease', { host: 'pc', job: 'Scout Run', ttl: 60 })).status === 400
    && (await call(W, e, 'POST', '/host/lease', { host: 'pc', job: 'scout', ttl: 5 })).status === 400);
  const live = await j(await call(W, e, 'POST', '/host/lease', { host: 'pc', job: 'sweep', ttl: 600 }));
  h = await j(await call(W, e, 'GET', '/host'));
  ok('GET /host lists live leases only', live.granted && h.leases.sweep && h.leases.sweep.host === 'pc' && !h.leases.scout);

  console.log('\nCut-over');
  ok('Study can never move to the VM', (await call(W, e, 'POST', '/host/cutover', { jobs: ['web', 'study'] })).status === 400);
  const c = await j(await call(W, e, 'POST', '/host/cutover', { jobs: ['replay', 'web'] }));
  h = await j(await call(W, e, 'GET', '/host'));
  ok('the cut-over list is stored in job order and read back', c.ok && c.cutover.join() === 'replay,web' && h.cutover.join() === 'replay,web');

  console.log('MAGI\'s answers, mirrored for the VM');
  ok('GET /magi empty: both null', (await j(await call(W, e, 'GET', '/magi'))).movers === null);
  ok('a bad job or a missing time → 400', (await call(W, e, 'POST', '/magi', { job: 'diary', at: 1, data: {} })).status === 400
    && (await call(W, e, 'POST', '/magi', { job: 'movers', data: {} })).status === 400);
  ok('over 16 KB → 413', (await call(W, e, 'POST', '/magi', { job: 'movers', at: 5, data: { s: 'x'.repeat(17000) } })).status === 413);
  ok('a mirrored answer reads back with its time', (await j(await call(W, e, 'POST', '/magi', { job: 'movers', at: 1765000000000, data: { synthesis: 'NVDA led' } }))).ok
    && (await j(await call(W, e, 'GET', '/magi'))).movers.data.synthesis === 'NVDA led' && (await j(await call(W, e, 'GET', '/magi'))).movers.at === 1765000000000);

  console.log('\nThe runner\'s side (A1-Priv tools/strat/hosts.mjs), when A1-Priv sits beside A1');
  const hostsMjs = path.join(__dirname, '..', '..', 'A1-Priv', 'tools', 'strat', 'hosts.mjs');
  if (fs.existsSync(hostsMjs)) {
    const R = await import(pathToFileURL(hostsMjs).href);
    const now = Date.now();
    const st = (cut, vmAt) => R.hostState({ ok: true, cutover: cut, beats: vmAt == null ? {} : { vm: { at: vmAt } } });
    ok('the runner and the worker know the same jobs', R.JOBS && Object.keys(R.JOBS).join() === H.JOBS.join());
    ok('not cut over: the PC runs it, the VM does not', R.shouldRun('web', { host: 'pc', state: st([], now), now }).run && !R.shouldRun('web', { host: 'vm', state: st([], now), now }).run);
    ok('cut over, VM fresh: only the VM runs it', !R.shouldRun('web', { host: 'pc', state: st(['web'], now - 60_000), now }).run && R.shouldRun('web', { host: 'vm', state: st(['web'], now - 60_000), now }).run);
    ok('cut over, VM quiet over 20 minutes: the PC takes it back', R.shouldRun('web', { host: 'pc', state: st(['web'], now - 21 * 60_000), now }).run);
    ok('Study runs only on the PC, whatever the list says', R.shouldRun('study', { host: 'pc', state: st(['study'], now), now }).run && !R.shouldRun('study', { host: 'vm', state: st(['study'], now), now }).run);
    ok('quant-bot unreadable: the PC runs everything, the VM nothing', R.jobsFor('pc', R.hostState(null), now).length === 8 && R.jobsFor('vm', R.hostState(null), now).length === 0);
    const held = (needsPc, resume) => [{ outcome: 'failed', started: now - 60_000, usage: { limited: { pro: resume, free: null }, resume_at: resume, ...(needsPc ? { needs_pc: true } : {}) } }];
    ok('a VM run held on Pro\'s limit: the PC may take it with Claude Free', R.pcMayTakeHeldRun(held(true, now + 3600_000), now) && !R.pcMayTakeHeldRun(held(false, now + 3600_000), now) && !R.pcMayTakeHeldRun(held(true, now - 1), now));
  } else console.log('  (skipped: A1-Priv not beside A1)');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });

// Helios's issues history (Batch 11 E3; A1-Priv docs/TradeHub/cortex-evolve.md): workers3/quant-bot lib/issues.js on
// a REAL SQLite D1 with every migration. One open row per job (no duplicates), confirmed after two failures in a row,
// resolved by the job's next good run, alerted through the outbox only once confirmed (and its resolution only when its
// opening was), fed by the PC's beat, Scout runs and the cron's own steps; nothing written when nothing changed.
//
// Run: node tests/quant-bot-issues.test.js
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
  let writes = 0, reads = 0;
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { reads++; const r = sql.prepare(q).get(...args); if (/^\s*(INSERT|UPDATE|DELETE)/i.test(q)) writes++; return r ? { ...r } : null; },
    async all() { reads++; return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); writes += Number(r.changes); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { const out = []; for (const x of list) out.push(await x.run()); return out; }, writes: () => writes, reads: () => reads };
}
const KEY = 'orca_sk_test_tony_key_issues_1';
const mkEnv = () => ({ DB: realD1(), ALLOWED_KEYS: createHash('sha256').update(KEY).digest('hex'), CORTEX_SECRET: 's3cret' });
const call = (W, e, method, p, body) => W.default.fetch(new Request('https://quant-bot.test' + p, { method, headers: { authorization: 'Bearer ' + KEY }, body: body ? JSON.stringify(body) : undefined }), e);
const j = async (r) => ({ status: r.status, ...(await r.json()) });
const MIN = 60_000;
// Wednesday, December 9, 2026, 10:30 AM New York (a trading day; minute 630 is a multiple of 15).
const T0 = Date.UTC(2026, 11, 9, 15, 30);

(async () => {
  const I = await import(pathToFileURL(path.join(WDIR, 'lib', 'issues.js')).href);
  const W = await import(pathToFileURL(path.join(WDIR, 'worker.js')).href);
  const O = await import(pathToFileURL(path.join(WDIR, 'lib', 'outbox.js')).href);
  const rows = (e) => e.DB.sql.prepare('SELECT * FROM issues ORDER BY id').all().map((r) => ({ ...r }));

  console.log('\nThe cron\'s own steps');
  let e = mkEnv(); I._forgetOpen();
  let r = await I.noteSteps(e, { watchlist: null, outbox: null, desk: null }, T0);
  ok('every step fine and nothing open: nothing written', r.opened.length === 0 && e.DB.writes() === 0);
  r = await I.noteSteps(e, { outbox: 'quant-api 503', desk: null }, T0 + MIN);
  let all = rows(e);
  ok('a failed step opens ONE issue, with its agent, words and severity', r.opened.join() === 'outbox' && all.length === 1 && all[0].agent === 'reporter' && all[0].severity === 'error' && /^Alerts: /.test(all[0].title) && all[0].detail === 'quant-api 503' && all[0].hits === 1);
  await I.noteSteps(e, { outbox: 'quant-api 503' }, T0 + 2 * MIN);
  all = rows(e);
  ok('a second failure in a row counts a hit on the same row (confirmed), no duplicate', all.length === 1 && all[0].hits === 2 && all[0].seen === T0 + 2 * MIN);
  const w0 = e.DB.writes();
  await I.noteSteps(e, { outbox: 'quant-api 503' }, T0 + 3 * MIN);
  ok('once confirmed, a repeating failure rewrites its row at most every 5 minutes', e.DB.writes() === w0 && rows(e)[0].hits === 2);
  await I.noteSteps(e, { outbox: 'quant-api 503' }, T0 + 8 * MIN);
  ok('...and counts again after 5 minutes', rows(e)[0].hits === 3);
  r = await I.noteSteps(e, { outbox: null }, T0 + 9 * MIN);
  all = rows(e);
  ok('the step\'s next good run resolves it, with a line saying so', r.resolved.join() === 'outbox' && all[0].resolved === T0 + 9 * MIN && /ran fine again/.test(all[0].resolution));
  ok('...and it stays as history: the next failure opens a NEW row', (await I.noteSteps(e, { outbox: 'again' }, T0 + 10 * MIN)).opened.join() === 'outbox' && rows(e).length === 2);
  ok('an unknown step is ignored', (await I.noteSteps(e, { nonsense: 'x' }, T0 + 11 * MIN)).opened.length === 0 && rows(e).length === 2);

  console.log('\nAlerts: only confirmed issues, resolutions only of alerted ones');
  e = mkEnv(); I._forgetOpen();
  await I.noteSteps(e, { brief: 'boom' }, T0);
  let it = await I.issueItems(e.DB);
  ok('one failure is not alerted (it may fix itself next run)', it.items.length === 0);
  await I.noteSteps(e, { brief: null }, T0 + MIN);
  ok('a blip resolved before it was confirmed is never alerted (sent = 3)', rows(e)[0].sent === 3 && (await I.issueItems(e.DB)).items.length === 0);
  await I.noteSteps(e, { lifecycle: 'D1 busy' }, T0 + 2 * MIN);
  await I.noteSteps(e, { lifecycle: 'D1 busy' }, T0 + 3 * MIN);
  it = await I.issueItems(e.DB);
  ok('a confirmed issue makes one "issues" alert, routed to its row', it.items.length === 1 && it.items[0].type === 'issues' && /^iss:\d+:open$/.test(it.items[0].key) && /^Helios issue: Promotions and reviews/.test(it.items[0].title) && /failed 2 times in a row/.test(it.items[0].body) && /^cortex:issues:\d+$/.test(it.items[0].route));
  await I.markSent(e.DB, it.rows);
  ok('after it went out it is not sent again', (await I.issueItems(e.DB)).items.length === 0);
  await I.noteSteps(e, { lifecycle: null }, T0 + 4 * MIN);
  it = await I.issueItems(e.DB);
  ok('its resolution is alerted once', it.items.length === 1 && /:fixed$/.test(it.items[0].key) && /^Helios issue resolved: Promotions and reviews$/.test(it.items[0].title));
  await I.markSent(e.DB, it.rows);
  ok('...then nothing is left to send', (await I.issueItems(e.DB)).items.length === 0 && rows(e).find((x) => x.k === 'lifecycle').sent === 2);

  console.log('\nThe outbox carries them');
  e = mkEnv(); I._forgetOpen();
  await O.flushOutbox(e, T0);   // the first run learns where things are
  await I.noteSteps(e, { trading: 'clock' }, T0 + MIN);
  await I.noteSteps(e, { trading: 'clock' }, T0 + 2 * MIN);
  let posted = null;
  const fetchOk = async (url, o) => { posted = JSON.parse(o.body); return new Response(JSON.stringify({ ok: true, fired: posted.items.map((x) => x.key) }), { status: 200 }); };
  let out = await O.flushOutbox(e, T0 + 3 * MIN, { fetchFn: fetchOk });
  ok('a tick with only an issue sends it to quant-api', out.sent === 1 && posted.items.length === 1 && posted.items[0].type === 'issues');
  ok('...and marks it sent', rows(e)[0].sent === 1 && (await O.flushOutbox(e, T0 + 4 * MIN, { fetchFn: fetchOk })).items === 0);
  await I.noteSteps(e, { trading: null }, T0 + 5 * MIN);
  const fetch503 = async () => new Response('{}', { status: 503 });
  out = await O.flushOutbox(e, T0 + 6 * MIN, { fetchFn: fetch503 });
  ok('quant-api down: the resolution waits (not marked)', out.error === 'quant-api 503' && rows(e)[0].sent === 1);
  out = await O.flushOutbox(e, T0 + 7 * MIN, { fetchFn: fetchOk });
  ok('...and goes out on the next tick', out.sent === 1 && /:fixed$/.test(posted.items[0].key) && rows(e)[0].sent === 2);

  console.log('\nThe PC\'s beat');
  e = mkEnv(); I._forgetOpen();
  let b = await j(await call(W, e, 'POST', '/host/beat', { host: 'pc', jobs: ['shadow'], health: { shadow: { ok: true, at: T0 } } }));
  ok('a healthy beat writes only the beat row', b.ok && e.DB.writes() === 1 && rows(e).length === 0);
  const now = Date.now();
  b = await j(await call(W, e, 'POST', '/host/beat', { host: 'pc', health: { shadow: { ok: false, at: now - 4 * MIN, error: 'quant-bot /shadow/days: 500', fails: 1 }, nonsense: { ok: false, at: now } } }));
  all = rows(e);
  ok('a failed PC job opens its issue (unknown jobs ignored), named in the answer', b.issues && b.issues.opened.join() === 'shadow' && all.length === 1 && all[0].agent === 'shadow' && all[0].detail === 'quant-bot /shadow/days: 500');
  await call(W, e, 'POST', '/host/beat', { host: 'pc', health: { shadow: { ok: false, at: now - 4 * MIN, error: 'quant-bot /shadow/days: 500', fails: 1 } } });
  ok('the same result repeated by the next beat is not a new hit', rows(e)[0].hits === 1);
  await call(W, e, 'POST', '/host/beat', { host: 'pc', health: { shadow: { ok: false, at: now - MIN, error: 'again', fails: 2 } } });
  ok('the job\'s next failed run is (failures in a row = 2: confirmed)', rows(e)[0].hits === 2 && rows(e)[0].detail === 'again');
  b = await j(await call(W, e, 'POST', '/host/beat', { host: 'pc', health: { shadow: { ok: true, at: now } } }));
  ok('its next good run resolves it', b.issues.resolved.join() === 'shadow' && rows(e)[0].resolved === now);
  ok('a VM beat never touches issues', (await j(await call(W, e, 'POST', '/host/beat', { host: 'vm', health: { shadow: { ok: false, at: now } } }))).issues === undefined && rows(e).length === 1);
  b = await j(await call(W, e, 'POST', '/host/beat', { host: 'pc', claude: { fiveHour: { used: 0.97, resetsAt: now + 3600_000 }, sevenDay: { used: 'x' }, at: now } }));
  const beat = JSON.parse(e.DB.sql.prepare("SELECT v FROM bot_meta WHERE k = 'host:pc'").get().v);
  ok('the beat keeps MAGI\'s Claude reading (checked), for the Desk', beat.claude && beat.claude.fiveHour.used === 0.97 && beat.claude.fiveHour.resetsAt === now + 3600_000 && beat.claude.sevenDay === null);
  ok('...and a bad reading is dropped', !JSON.parse((await (async () => { await call(W, e, 'POST', '/host/beat', { host: 'pc', claude: { fiveHour: { used: 9 } } }); return e.DB.sql.prepare("SELECT v FROM bot_meta WHERE k = 'host:pc'").get().v; })())).claude);

  console.log('\nThe PC gone quiet');
  e = mkEnv(); I._forgetOpen();
  ok('no PC has ever beaten: nothing to miss', (await I.staleBeat(e, T0)) === undefined);
  e.DB.sql.prepare("INSERT INTO bot_meta (k, v, at) VALUES ('host:pc', '{}', ?)").run(T0 - 45 * MIN);
  ok('only every 15 minutes', (await I.staleBeat(e, T0 + MIN)) === undefined);
  ok('a beat 45 minutes old on a trading day is a failure, saying how old', /45 minutes ago/.test(await I.staleBeat(e, T0)));
  ok('not on a weekend', (await I.staleBeat(e, Date.UTC(2026, 11, 12, 15, 30))) === undefined);
  e.DB.sql.prepare("UPDATE bot_meta SET at = ? WHERE k = 'host:pc'").run(T0 - 5 * MIN);
  ok('a fresh beat is fine', (await I.staleBeat(e, T0)) === null);
  // 2027-01-02: a PC asleep overnight. Only minutes since 8 AM New York count; still quiet at 9 AM, it is told before the open.
  e.DB.sql.prepare("UPDATE bot_meta SET at = ? WHERE k = 'host:pc'").run(T0 - 12 * 60 * MIN);   // 10:30 PM the night before
  const eight = T0 - 150 * MIN;
  ok('a PC asleep since last night is no fault at 8:15 or 8:30 AM New York', (await I.staleBeat(e, eight + 15 * MIN)) === null && (await I.staleBeat(e, eight + 30 * MIN)) === null);
  ok('...and is one from 8:45, in hours', /^Its last report was about 10 hours ago\.$/.test(await I.staleBeat(e, eight + 45 * MIN)), await I.staleBeat(e, eight + 45 * MIN));
  ok('a wait in words', I.ago(MIN) === '1 minute' && I.ago(75 * MIN) === 'about an hour' && I.ago(120 * MIN) === 'about 2 hours' && I.ago(3 * 1440 * MIN) === 'about 3 days');
  { const e3 = mkEnv(); I._forgetOpen();
    await I.noteSteps(e3, { 'pc-beat': 'Its last report was about 9 hours ago.' }, T0); await I.noteSteps(e3, { 'pc-beat': 'Its last report was about 9 hours ago.' }, T0 + 15 * MIN);
    await I.noteSteps(e3, { brief: 'boom' }, T0); await I.noteSteps(e3, { brief: 'boom' }, T0 + 15 * MIN);
    const it = (await I.issueItems(e3.DB)).items.map((x) => x.body);
    ok('the PC\'s alert does not say it "failed 2 times"; a job\'s does', it.length === 2 && it[0] === 'Its last report was about 9 hours ago.' && it[1] === 'boom (failed 2 times in a row)', JSON.stringify(it)); I._forgetOpen(); }
  await I.noteSteps(e, { 'pc-beat': 'Its last report was 30 minutes ago.' }, T0);
  b = await j(await call(W, e, 'POST', '/host/beat', { host: 'pc' }));
  ok('the PC\'s next beat resolves "stopped reporting"', b.issues && b.issues.resolved.join() === 'pc-beat' && /reporting again/.test(rows(e)[0].resolution));

  console.log('\nScout runs');
  e = mkEnv(); I._forgetOpen();
  const run = (o) => call(W, e, 'POST', '/lab/runs', { id: 'run-2026-12-09-midday-' + Math.random().toString(36).slice(2, 8), session: 'midday', day: '2026-12-09', role: 'day', started: T0, ended: T0 + MIN, ...o });
  await run({ outcome: 'failed', summary: 'Strategist did not run: the lane timed out' });
  all = rows(e);
  ok('a failed Scout run opens its desk\'s issue', all.length === 1 && all[0].k === 'scout-day' && all[0].agent === 'scout-day' && all[0].desk === 'day' && all[0].detail === 'the lane timed out');
  await run({ outcome: 'failed', summary: 'Strategist did not run: limit', usage: { limited: { pro: T0 + 3600_000 }, resume_at: T0 + 3600_000 } });
  ok('a run held on Claude\'s limit is waiting, not failing', rows(e)[0].hits === 1);
  await run({ outcome: 'no-edge', ended: T0 + 30 * MIN });
  ok('its next finished run resolves it', rows(e)[0].resolved === T0 + 30 * MIN && /next research run finished/.test(rows(e)[0].resolution));
  await run({ outcome: 'failed', session: 'sweep', role: null });
  ok('a library sweep is not a Scout run', rows(e).length === 1);

  { const e2 = mkEnv(); I._forgetOpen();
    const run2 = (o) => call(W, e2, 'POST', '/lab/runs', { id: 'run-2026-12-15-premarket-' + Math.random().toString(36).slice(2, 8), session: 'premarket', day: '2026-12-15', started: T0, ended: T0 + MIN, ...o });
    await run2({ outcome: 'failed', summary: 'Strategist did not finish' });
    ok('a failure without a desk opens the general issue', rows(e2)[0].k === 'scout-run' && rows(e2)[0].resolved == null);
    await run2({ outcome: 'refused', role: 'day', ended: T0 + 30 * MIN });
    ok('...and any desk\'s finished run closes it (it stayed open after its retry worked, 2026-12-15)', rows(e2)[0].resolved === T0 + 30 * MIN);
    I._forgetOpen(); }

  console.log('\nGET /issues');
  const g = await j(await call(W, e, 'GET', '/issues'));
  ok('open and recent lists, and counts by agent (resolved = last 30 days)', g.ok && g.open.length === 0 && g.recent.length === 1 && g.recent[0].job === 'scout-day' && g.byAgent['scout-day'].resolved === 0 + (g.recent[0].resolved >= Date.now() - 30 * 86400_000 ? 1 : 0));
  ok('needs Tony\'s key', (await W.default.fetch(new Request('https://quant-bot.test/issues'), e)).status === 401);

  console.log('\nSelf-healing: the healer\'s queue (POST /issues/heal)');
  e = mkEnv(); I._forgetOpen();
  await I.noteSteps(e, { brief: 'a', desk: 'b' }, T0);            // two warns: brief (older), desk
  await I.noteSteps(e, { outbox: 'c' }, T0 + MIN);                // an error, newer
  const ids = Object.fromEntries(rows(e).map((r) => [r.k, r.id]));
  let h = await j(await call(W, e, 'POST', '/issues/heal', { items: [{ id: ids.brief, state: 'queued' }, { id: ids.desk, state: 'queued' }, { id: ids.outbox, state: 'queued' }] }));
  ok('a batch marks three issues queued in one call', h.ok && h.changed === 3, JSON.stringify(h));
  let g2 = await j(await call(W, e, 'GET', '/issues'));
  const pos = Object.fromEntries(g2.open.map((x) => [x.job, x.heal && x.heal.pos]));
  ok('the line: errors first, then the oldest (outbox 1, brief 2, desk 3)', pos.outbox === 1 && pos.brief === 2 && pos.desk === 3, JSON.stringify(pos));
  ok('...and the healer summary counts them', g2.healer.fixing === null && g2.healer.inLine === 3, JSON.stringify(g2.healer));
  h = await j(await call(W, e, 'POST', '/issues/heal', { items: [{ id: ids.brief, state: 'queued' }] }));
  ok('re-sending the same state writes nothing', h.ok && h.changed === 0, JSON.stringify(h));
  await call(W, e, 'POST', '/issues/heal', { items: [{ id: ids.outbox, state: 'fixing', note: 'Claude Code is on it' }] });
  g2 = await j(await call(W, e, 'GET', '/issues'));
  const by = Object.fromEntries(g2.open.map((x) => [x.job, x.heal]));
  ok('being fixed: out of the line, the others move up', by.outbox.state === 'fixing' && by.outbox.pos === 0 && by.brief.pos === 1 && by.desk.pos === 2 && g2.healer.fixing === ids.outbox && g2.healer.inLine === 2, JSON.stringify(by));
  const until = T0 + 3600_000;
  await call(W, e, 'POST', '/issues/heal', { items: [{ id: ids.brief, state: 'waiting', note: 'Claude usage', until }] });
  g2 = await j(await call(W, e, 'GET', '/issues'));
  const br = g2.open.find((x) => x.job === 'brief').heal;
  ok('waiting for Claude keeps its place and says until when', br.state === 'waiting' && br.until === until && br.pos === 1, JSON.stringify(br));
  await call(W, e, 'POST', '/issues/heal', { items: [{ id: ids.outbox, state: 'applied', note: 'Fixed the retry', ref: 'abc1234' }] });
  await I.noteSteps(e, { outbox: null }, T0 + 30 * MIN);
  g2 = await j(await call(W, e, 'GET', '/issues'));
  const fx = g2.recent.find((x) => x.job === 'outbox');
  ok('a shipped fix keeps its note and commit once the job runs fine', fx && fx.heal.state === 'applied' && fx.heal.ref === 'abc1234' && fx.resolved === T0 + 30 * MIN, JSON.stringify(fx && fx.heal));
  ok('a bad state or id is refused', (await call(W, e, 'POST', '/issues/heal', { items: [{ id: 'x', state: 'queued' }] })).status === 400 && (await call(W, e, 'POST', '/issues/heal', { items: [{ id: ids.desk, state: 'done' }] })).status === 400);
  ok('POST /issues/heal needs Tony\'s key', (await W.default.fetch(new Request('https://quant-bot.test/issues/heal', { method: 'POST', body: '{}' }), e)).status === 401);

  console.log('\nThe history is capped');
  e = mkEnv(); I._forgetOpen();
  const old = Date.now() - 100 * 86400_000;
  e.DB.sql.prepare("INSERT INTO issues (k, title, opened, seen, resolved, sent) VALUES ('tune', 'old', ?, ?, ?, 3)").run(old, old, old);
  await I.noteSteps(e, { brief: 'x' }, Date.now());
  ok('a new issue prunes resolved rows past 90 days', rows(e).length === 1 && rows(e)[0].k === 'brief');

  console.log('\nFile rules');
  const src = fs.readFileSync(path.join(WDIR, 'lib', 'issues.js'), 'utf8');
  ok('lib/issues.js is under 400 lines', src.split('\n').length <= 400);
  ok('no new schedule: wrangler crons unchanged by E3', /crons = \["\* 13-21 \* \* MON-FRI", "\*\/5 0-9,22 \* \* MON-FRI"\]/.test(fs.readFileSync(path.join(WDIR, 'wrangler.toml'), 'utf8')));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;   // exitCode, not exit(): exiting while sockets close trips a libuv assertion on Windows
})().catch((e) => { console.error(e); process.exit(1); });

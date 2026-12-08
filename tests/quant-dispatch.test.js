// quant-api lib/dispatch.js (2026-11-29): starts TradeHub Quant's GitHub runner at each job's New York time, because
// GitHub's own cron started it hours late or never. Once a job a trading day; a failed ask lets the claim go; off
// without the GH_DISPATCH_TOKEN secret. Run: node tests/quant-dispatch.test.js
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); } };

(async () => {
  const D = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'dispatch.js')).href);
  const rows = new Map(), calls = [];
  const db = { prepare: (sql) => ({ bind: (...a) => ({ run: async () => {
    if (/INSERT OR IGNORE/.test(sql)) { if (rows.has(a[0])) return { meta: { changes: 0 } }; rows.set(a[0], a[2]); return { meta: { changes: 1 } }; }
    if (/DELETE FROM meta WHERE k = /.test(sql)) rows.delete(a[0]);
    return { meta: { changes: 0 } };
  } }) }) };
  const env = { GH_DISPATCH_TOKEN: 'ghp_test', DB: db };
  const good = async (u, i) => { calls.push({ u, i, body: JSON.parse(i.body) }); return { status: 204 }; };
  const t = (s) => Date.parse(s);

  console.log('\nWhen');
  ok('Monday 08:31 New York: the premarket job is due', JSON.stringify(D.dueJob(t('2026-11-30T13:31:00Z'))) === JSON.stringify({ job: 'premarket', day: '2026-11-30' }));
  ok('a minute before: nothing', D.dueJob(t('2026-11-30T13:30:00Z')) === null);
  ok('a Sunday: nothing', D.dueJob(t('2026-11-29T13:31:00Z')) === null);
  ok('Thanksgiving: nothing', D.dueJob(t('2026-11-26T21:12:00Z')) === null);
  ok('a snapshot every half hour of the session, 10:01 to 15:31 (2026-12-08)', ['15:01', '15:31', '17:31', '20:31'].map((x) => D.dueJob(t('2026-11-30T' + x + ':00Z')).job).join() === 'open30,h1030,midday,h1530'
    && D.dueJob(t('2026-11-30T15:21:00Z')) === null);
  ok('a half day: no half-hour build after its 13:00 close', D.dueJob(t('2026-11-27T17:31:00Z')).job === 'midday' && D.dueJob(t('2026-11-27T18:31:00Z')) === null && D.dueJob(t('2026-11-27T21:12:00Z')).job === 'close');
  ok('the ideas at 20:32, the close at 16:12', D.dueJob(t('2026-12-01T01:32:00Z')).job === 'ideas' && D.dueJob(t('2026-11-30T21:12:00Z')).job === 'close');

  console.log('\nAsking GitHub');
  let r = await D.dispatch(env, t('2026-11-30T13:31:00Z'), good);
  ok('asks for the job: workflow_dispatch of quant-runner.yml on main, job premarket', r.sent === 'premarket' && /repos\/anthonyn99\/A1-Priv\/actions\/workflows\/quant-runner\.yml\/dispatches$/.test(calls[0].u) && calls[0].body.ref === 'main' && calls[0].body.inputs.job === 'premarket' && calls[0].i.headers.authorization === 'Bearer ghp_test', JSON.stringify(r));
  r = await D.dispatch(env, t('2026-11-30T13:40:00Z'), good);
  ok('...once a day: the next minutes leave it', r.skipped === 'already asked' && calls.length === 1);
  r = await D.dispatch(env, t('2026-11-30T17:31:00Z'), async () => ({ status: 503 }));
  ok('a failed ask lets the claim go, so the next minute tries again', !!r.error && !rows.has('dispatch:2026-11-30:midday'));
  r = await D.dispatch(env, t('2026-11-30T17:32:00Z'), good);
  ok('...and the next minute sends it', r.sent === 'midday');
  r = await D.dispatch({ DB: db }, t('2026-11-30T21:12:00Z'), good);
  ok('no token: off, nothing asked', r.skipped === 'no token' && calls.length === 2);
  r = await D.dispatch(env, t('2026-11-30T15:00:00Z'), good);
  ok('outside every window: no database call at all', r.skipped === 'nothing due');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

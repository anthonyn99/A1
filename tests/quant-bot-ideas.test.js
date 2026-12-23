// Tony's ideas (Batch 16 HR3; A1-Priv docs/TradeHub/helios-refine-6.md): workers3/quant-bot/lib/tony-ideas.js and its rules in
// core/tony-ideas.js, on a REAL SQLite D1 with every migration. An idea goes to the right desk, is settled only by a run
// that tested it, comes back after a failed run, and shows its whole path.
//
// Run: node --test tests/quant-bot-ideas.test.js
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
const KEY = 'orca_sk_test_tony_key_ideas';
async function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? Number(v) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a.map(norm)), async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; }, async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } });
  const env = { DB: { prepare: (q) => stmt(q), batch: async (l) => { const out = []; for (const s of l) out.push(await s.run()); return out; } }, ALLOWED_KEYS: createHash('sha256').update(KEY).digest('hex') };
  const W = await load('worker.js'), D = await load('lib/desk.js');
  const call = async (method, p, body) => { const r = await W.default.fetch(new Request('https://quant-bot.test' + p, { method, headers: { authorization: 'Bearer ' + KEY }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json()) }; };
  const task = async (id) => { D.dropDeskCache(); return (await call('GET', '/desk')).tasks.find((t) => t.id === 'idea:' + id); };
  return { sql, env, call, task, idea: async (id) => (await call('GET', '/desk/ideas?limit=50')).ideas.find((x) => x.id === id) };
}
const runRec = (id, o = {}) => ({ id, session: 'postclose', role: 'swing', day: '2026-12-17', started: 1, ended: 2, outcome: 'ok', summary: 'Tested.', trials: 3, results: [], ...o });
const pass = (idea, o = {}) => ({ id: 'soxx-dip', version: 1, name: 'SOXX dip', side: 'long', role: 'swing', pass: true, published: true, idea, report: { trades: 64, profitFactor: 1.42, winRate: 0.55, role: 'swing' }, ...o });

test('the words pick the desk, and say why; with no holding time the next Scout decides', async () => {
  const { readDesk } = await load('core/tony-ideas.js');
  const is = (t, desk, sure = true) => { const r = readDesk(t); assert.equal(r.desk, desk, t + ' → ' + JSON.stringify(r)); assert.equal(r.sure, sure, t); assert.ok(r.why.length > 10); return r; };
  is('scalp INTC off the open', 'scalp');
  is('1-minute burst after a volume spike, out in 10 minutes', 'scalp');
  assert.match(is('Semis gap-ups that hold VWAP for the first 30 minutes', 'day').why, /"vwap"/);
  is('Short INTC when SOXX breaks its morning low', 'day');
  is('swing NVDA for a few weeks', 'swing');
  is('Buy NVDA when it breaks its 3-month high and hold for 5 days', 'swing');   // the lookback is not the holding time
  is('Buy when RSI under 30 on the daily chart', 'swing');
  is('long-term dividend buys', 'invest');
  is('Buy stocks above the 200-day average and hold for years', 'invest');
  is('buy the dip in AMD', 'day', false);
  is('Short-term bounce in oversold chips', 'day', false);
  assert.match(is('Short weak banks for a week', 'day', false).why, /closes every short the same day/);
});

test('the next look of each desk: its own session, in New York time, over a weekend and a half day', async () => {
  const { nextLook } = await load('core/tony-ideas.js');
  const ny = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const thu = Date.parse('2026-12-17T18:40:00Z'), fri = Date.parse('2026-12-18T23:00:00Z'), eve = Date.parse('2026-12-24T11:00:00Z');
  assert.deepEqual(['day', 'scalp', 'swing', 'invest'].map((r) => ny(nextLook(r, thu))), ['Mon 8:40 AM', 'Sat 1:00 PM', 'Thu 4:25 PM', 'Sat 10:45 AM']);
  // 2026-12-23: the Day run is weekly, on the week's first trading day (Monday).
  // 2026-12-23: Swing looks at midday too, except on a Wednesday (the Invest run's day) and a half day.
  assert.equal(ny(nextLook('swing', Date.parse('2026-12-17T15:00:00Z'))), 'Thu 12:15 PM');
  assert.equal(ny(nextLook('swing', Date.parse('2026-12-16T15:00:00Z'))), 'Wed 4:25 PM');
  assert.equal(ny(nextLook('day', fri)), 'Mon 8:40 AM');
  assert.equal(ny(nextLook('swing', eve)), 'Thu 1:25 PM', 'a half day closes early');
});

test('an idea is queued with its desk, the reason and when; too short, too long, a bad desk and a repeat', async () => {
  const f = await fixture();
  const a = await f.call('POST', '/desk/idea', { text: 'Buy SOXX dips and hold for 5 days' });
  assert.equal(a.role, 'swing'); assert.equal(a.picked, 'words'); assert.ok(a.next > Date.now()); assert.match(a.why, /hold for 5 days/);
  assert.equal((await f.call('POST', '/desk/idea', { text: 'Buy SOXX dips and hold for 5 days' })).already, true);
  assert.equal((await f.call('POST', '/desk/idea', { text: 'buy' })).status, 400);
  assert.equal((await f.call('POST', '/desk/idea', { text: 'x'.repeat(1501) })).status, 400, 'never cut short without a word');
  assert.equal((await f.call('POST', '/desk/idea', { text: 'Buy crypto on Mondays', role: 'crypto' })).status, 400);
  const long = 'Buy the leaders. '.repeat(60).trim();
  const b = await f.call('POST', '/desk/idea', { text: long, role: 'invest' });
  assert.equal(b.picked, 'tony');
  assert.equal((await f.idea(b.id)).text, long, 'a long idea is kept whole');
  const open = (await f.call('GET', '/research/request')).ideas;
  assert.deepEqual(open.map((x) => [x.id, x.role, x.picked]), [[a.id, 'swing', 'words'], [b.id, 'invest', 'tony']]);
});

test('a tested idea: passed, with its numbers and where its strategy is now', async () => {
  const f = await fixture();
  const { id } = await f.call('POST', '/desk/idea', { text: 'Buy SOXX dips and hold for 5 days' });
  assert.deepEqual((await f.call('POST', '/research/claim', { ids: [id], run_id: 'run-a-00001' })).claimed, [id]);
  assert.deepEqual((await f.call('POST', '/research/claim', { ids: [id], run_id: 'run-b-00001' })).claimed, [], 'one run at a time');
  assert.equal((await f.idea(id)).status, 'running'); assert.equal((await f.task(id)).status, 'running');
  assert.equal((await f.call('GET', '/research/request')).ideas.length, 0);
  await f.call('POST', '/lab/runs', runRec('run-a-00001', { outcome: 'running' }));
  assert.equal((await f.idea(id)).status, 'running', 'the run starting settles nothing');
  f.sql.exec(`INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, created, updated) VALUES ('soxx-dip', 1, 'h', 'SOXX dip', 'shadow', '{}', '{}', '[]', 1, 1);
    INSERT INTO strategy_life (id, version, stage, since, why, updated) VALUES ('soxx-dip', 1, 'shadow', 1, 'Into shadow: it passed the Helios Gate', 1);
    INSERT INTO shadow_open (id, version, at, body, days, trades, pnl) VALUES ('soxx-dip', 1, 1, '[]', 3, 4, 6.5)`);
  await f.call('POST', '/lab/runs', runRec('run-a-00001', { ideas: [{ id, read: 'Buy a pullback in SOXX, sell after five days.', desk: 'swing', why: 'It holds for days.', verdict: 'It made money after costs.' }],
    results: [pass(id, { id: 'soxx-dip-2', pass: false, reasons: ['under the 30 trades'], published: true }), pass(id), { id: 'other', version: 1, pass: true, report: { trades: 40 } }] }));
  const x = await f.idea(id);
  assert.equal(x.status, 'passed'); assert.ok(x.done); assert.equal(x.next, null);
  assert.equal(x.path.read, 'Buy a pullback in SOXX, sell after five days.');
  assert.deepEqual(x.path.results.map((r) => [r.id, r.pass]), [['soxx-dip', true], ['soxx-dip-2', false]], 'only its own strategies, the pass first');
  assert.equal(x.path.results[0].now.stage, 'shadow'); assert.deepEqual(x.path.results[0].now.shadow, { trades: 4, pnl: 6.5, days: 3 });
  const t = await f.task(id);
  assert.equal(t.status, 'done'); assert.match(t.result, /^Passed the Gate: SOXX dip \(64 trades, PF 1\.42\)/);
  const before = JSON.stringify(f.sql.prepare('SELECT * FROM research_requests').all());
  await f.call('POST', '/lab/runs', runRec('run-a-00001', { outcome: 'failed', summary: 'a late repeat' }));
  assert.equal(JSON.stringify(f.sql.prepare('SELECT * FROM research_requests').all()), before, 'the same run posted again changes nothing');
});

test('the Scout moves an idea to the desk that fits, and a failed test says why', async () => {
  const f = await fixture();
  const { id } = await f.call('POST', '/desk/idea', { text: 'buy the dip in AMD' });
  await f.call('POST', '/research/claim', { ids: [id], run_id: 'run-a-00001' });
  await f.call('POST', '/lab/runs', runRec('run-a-00001', { role: 'day', outcome: 'refused', ideas: [{ id, read: 'Buy AMD after a fall.', desk: 'swing', why: 'A dip needs days to recover.', verdict: 'No edge.' }],
    results: [pass(id, { pass: false, reasons: ['profit factor 0.91 is under 1.15'], report: { trades: 80, profitFactor: 0.91 } })] }));
  const x = await f.idea(id), t = await f.task(id);
  assert.equal(x.status, 'refused'); assert.equal(x.role, 'swing'); assert.equal(x.path.from, 'day');
  assert.equal(t.role, 'swing'); assert.equal(t.agent, 'scout-swing');
  assert.match(t.result, /^Did not pass the Gate: profit factor 0\.91 is under 1\.15 \(80 trades, PF 0\.91\)\. It still runs in shadow/);
});

test('a failed run puts the idea back; three real failures end it, the limit, the budget and a cut never count', async () => {
  const f = await fixture();
  const { id } = await f.call('POST', '/desk/idea', { text: 'Buy SOXX dips and hold for 5 days' });
  let n = 0;
  const go = async (o) => { const run = 'run-x-0000' + ++n; assert.deepEqual((await f.call('POST', '/research/claim', { ids: [id], run_id: run })).claimed, [id]); await f.call('POST', '/lab/runs', runRec(run, o)); return f.idea(id); };
  for (const o of [{ outcome: 'failed', summary: 'Strategist did not run: x', usage: { limited: { pro: 5 } } }, { outcome: 'failed', summary: 'Strategist did not run: ORCA: Claude Code already ran 4 times today (the daily budget); it runs again tomorrow' },
    { outcome: 'failed', summary: 'Strategist did not finish: the run stopped before it answered (the PC slept, or it ran out of time).' }]) {
    const x = await go(o); assert.equal(x.status, 'queued'); assert.equal(x.tries, 0); assert.ok(x.next);
  }
  let x = await go({ outcome: 'failed', summary: 'Strategist did not run: boom' });
  assert.equal(x.tries, 1); assert.match(x.path.note, /boom/); assert.match((await f.task(id)).result, /^Back in the queue: .*boom/);
  x = await go({ outcome: 'no-edge' }); assert.equal(x.tries, 2); assert.match(x.path.note, /did not test it/);
  x = await go({ outcome: 'refused', results: [{ id: 'bad', pass: false, idea: id, reasons: ['entry is missing'], report: null }] });
  assert.equal(x.status, 'failed'); assert.match((await f.task(id)).result, /^Not tested after 3 tries: the strategy written for it could not run: entry is missing/);
  assert.equal((await f.call('GET', '/research/request')).ideas.length, 0);
  const again = await f.call('POST', '/desk/idea/set', { id, action: 'again' });
  assert.ok(again.ok); x = await f.idea(id); assert.equal(x.status, 'queued'); assert.equal(x.tries, 0); assert.equal((await f.task(id)).status, 'queued');
});

test('a run that died without a word lets its idea go after three hours', async () => {
  const f = await fixture(), M = await load('lib/tony-ideas.js'), now = Date.now();
  const { id } = await f.call('POST', '/desk/idea', { text: 'Buy SOXX dips and hold for 5 days' });
  await M.claimRequest(f.env, { ids: [id], run_id: 'dead' }, now);
  assert.equal((await (await M.getRequest(f.env, now + 60_000)).json()).ideas.length, 0);
  assert.equal((await (await M.getRequest(f.env, now + M.CLAIM_MS + 1)).json()).ideas.length, 1);
  assert.deepEqual((await (await M.claimRequest(f.env, { ids: [id], run_id: 'next' }, now + M.CLAIM_MS + 1)).json()).claimed, [id]);
});

test('untestable and a plain verdict both finish an idea honestly', async () => {
  const { settleIdea, ideaAnswers } = await load('core/tony-ideas.js');
  const idea = { id: 4, role: 'day', tries: 0, path: { words: 'w' } };
  const ans = ideaAnswers([{ id: 4, untestable: 'It needs options flow, which Helios does not have.', tickers: ['intc', 'INTC', 'not a ticker'] }, { id: 99, read: 'not asked' }], [4]);
  assert.equal(ans.length, 1); assert.deepEqual(ans[0].tickers, ['INTC']);
  const u = settleIdea(idea, { id: 'r', outcome: 'no-edge', ideas: ans });
  assert.equal(u.outcome, 'untestable'); assert.match(u.result, /^It cannot be tested: It needs options flow/);
  const v = settleIdea(idea, { id: 'r', outcome: 'no-edge', ideas: [{ id: 4, verdict: 'Three variants lost money after costs in every year.' }] });
  assert.equal(v.outcome, 'no-edge'); assert.equal(v.done, true);
  assert.equal(settleIdea(idea, { id: 'r', outcome: 'no-edge', ideas: [{ id: 4, verdict: 'ok' }] }).done, false, 'a shrug is not a test');
});

test('withdraw while it waits, bring it back, never while a Scout has it; no alert for a withdrawal', async () => {
  const f = await fixture();
  const { id } = await f.call('POST', '/desk/idea', { text: 'Buy SOXX dips and hold for 5 days' });
  assert.ok((await f.call('POST', '/desk/idea/set', { id, action: 'withdraw' })).ok);
  assert.equal((await f.idea(id)).status, 'withdrawn');
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM desk_tasks WHERE kind = 'idea' AND status IN ('done','failed') AND finished > 0").get().n, 0);
  assert.equal((await f.call('GET', '/research/request')).ideas.length, 0);
  assert.ok((await f.call('POST', '/desk/idea/set', { id, action: 'again' })).ok);
  await f.call('POST', '/research/claim', { ids: [id], run_id: 'run-a-00001' });
  assert.equal((await f.call('POST', '/desk/idea/set', { id, action: 'withdraw' })).status, 409);
  assert.equal((await f.call('POST', '/desk/idea/set', { id, action: 'again' })).status, 409);
  assert.equal((await f.call('POST', '/desk/idea/set', { id: 77, action: 'again' })).status, 404);
  assert.equal((await f.call('POST', '/desk/idea/set', { id, action: 'delete' })).status, 400);
});

test('a "Research now" that failed runs again; a spent day ends it', async () => {
  const f = await fixture();
  const { id } = await f.call('POST', '/research/request', { note: 'CPI' });
  await f.call('POST', '/research/claim', { id, run_id: 'run-a-00001' });
  await f.call('POST', '/lab/runs', runRec('run-a-00001', { session: 'now', outcome: 'failed', summary: 'Strategist did not run: boom' }));
  assert.equal((await f.call('GET', '/research/request')).request.id, id);
  await f.call('POST', '/research/claim', { id, run_id: 'run-b-00001' });
  await f.call('POST', '/lab/runs', runRec('run-b-00001', { session: 'now', outcome: 'failed', summary: 'Claude Code already ran 4 times today (the daily budget); it runs again tomorrow' }));
  assert.equal((await f.call('GET', '/research/request')).request, null);
});

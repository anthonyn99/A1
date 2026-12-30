/* Orca's cloud council: the clock that says a report is due (quant-api lib/council-clock.js) and the Workflow that
   walks a run (workers3/orca-council). Orca, Cloudflare's steps and Claude are faked; nothing leaves this PC. */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -> ' + JSON.stringify(d) : '')); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  // -- the clock ----------------------------------------------------------------------------------
  const { allDue, tellCouncil } = await import(pathToFileURL(path.join(ROOT, 'workers2/quant-api/lib/council-clock.js')).href);
  const day = (from, hours) => {           // every minute of a stretch → the distinct reports, and how often each was told
    const told = new Map();
    for (let t = Date.parse(from), end = t + hours * 3600000; t < end; t += 60000) {
      for (const r of allDue(t).filter((x) => !['scout', 'study', 'heal', 'news'].includes(x.what))) { const k = `${r.what} ${r.day} ${new Date(r.at).toISOString().slice(0, 16)}`; told.set(k, (told.get(k) || 0) + 1); }
    }
    return [...told];
  };
  ok('a trading day: the Daily Report at 6 AM Mountain, the movers an hour after the close, each told three times', same(day('2026-12-18T05:00:00Z', 24), [['daily 2026-12-18 2026-12-18T13:00', 3], ['movers 2026-12-18 2026-12-18T22:00', 3]]), day('2026-12-18T05:00:00Z', 24));
  ok('a weekend: only Saturday 10 AM in New York', same(day('2026-12-19T05:00:00Z', 48), [['weekly 2026-12-19 2026-12-19T15:00', 3]]), day('2026-12-19T05:00:00Z', 48));
  ok('the healer is asked about once an hour', (() => { let n = 0; for (let m = 0; m < 1440; m++) n += allDue(Date.parse('2026-12-18T05:00:00Z') + m * 60000).filter((x) => x.what === 'heal').length; return n; })() === 24);
  ok('summer time moves both with the clocks', same(day('2027-07-01T05:00:00Z', 24).map((x) => x[0]), ['daily 2027-07-01 2027-07-01T12:00', 'movers 2027-07-01 2027-07-01T21:00']), day('2027-07-01T05:00:00Z', 24));
  ok('the day the clocks change', same(day('2027-03-15T05:00:00Z', 24).map((x) => x[0]), ['daily 2027-03-15 2027-03-15T12:00', 'movers 2027-03-15 2027-03-15T21:00']), day('2027-03-15T05:00:00Z', 24));
  ok('a half day: the movers at 2 PM in New York', same(day('2026-12-24T05:00:00Z', 24).map((x) => x[0]), ['daily 2026-12-24 2026-12-24T13:00', 'movers 2026-12-24 2026-12-24T19:00']), day('2026-12-24T05:00:00Z', 24));
  ok('a holiday: nothing', day('2026-12-25T05:00:00Z', 24).length === 0, day('2026-12-25T05:00:00Z', 24));
  ok('a holiday Monday still has no Daily Report or movers', day('2027-01-18T05:00:00Z', 24).length === 0, day('2027-01-18T05:00:00Z', 24));

  const slots = (from) => { const out = new Map(); for (let t = Date.parse(from), end = t + 24 * 3600000; t < end; t += 60000) for (const r of allDue(t)) if (r.what === 'news') { const k = r.slot + ' ' + new Date(t).toISOString().slice(11, 16); out.set(r.slot, [...(out.get(r.slot) || []), k.slice(-5)]); } return [...out].map(([k, v]) => `${k} ${v[0]} x${v.length}`); };
  ok('News with the PC off: the PC\'s own four times on a trading day', same(slots('2026-12-18T05:00:00Z'), ['2026-12-18:morning 12:50 x3', '2026-12-18:0935 14:35 x3', '2026-12-18:1230 17:30 x3', '2026-12-18:1515 20:15 x3']), slots('2026-12-18T05:00:00Z'));
  ok('...the morning only on a weekend, no 3:15 PM on a half day', slots('2026-12-19T05:00:00Z').length === 1 && same(slots('2026-12-24T05:00:00Z').map((s) => s.slice(11, 18).trim()), ['morning', '0935 14', '1230 17']), slots('2026-12-24T05:00:00Z'));

  const realFetch = globalThis.fetch;
  let sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) }); return Response.json({ ok: true }); };
  const six = Date.parse('2026-12-18T13:00:20Z');
  await tellCouncil({ COUNCIL_SECRET: 's' }, six + 6 * 60000);
  await tellCouncil({}, six);
  ok('no call on other minutes, nor without the secret', sent.length === 0, sent);
  const jobs = (from) => { const out = new Set(); for (let t = Date.parse(from), end = t + 24 * 3600000; t < end; t += 60000) for (const r of allDue(t)) if (['scout', 'study'].includes(r.what)) out.add(`${r.session || r.what} ${new Date(r.at).toISOString().slice(11, 16)}`); return [...out]; };
  ok('Helios: three Scout runs on a trading day, and a Study every morning', same(jobs('2026-12-18T05:00:00Z'), ['premarket 14:00', 'study 14:00', 'midday 18:00', 'postclose 22:00']), jobs('2026-12-18T05:00:00Z'));
  ok('...Invest on a trading Wednesday and on Saturday', jobs('2026-12-16T05:00:00Z').at(-1) === 'invest 23:00' && same(jobs('2026-12-19T05:00:00Z'), ['study 14:00', 'invest 16:00']), jobs('2026-12-19T05:00:00Z'));
  ok('...no midday run on a half day, only the Study on a holiday', same(jobs('2026-12-24T05:00:00Z'), ['premarket 14:00', 'study 14:00', 'postclose 19:00']) && same(jobs('2026-12-25T05:00:00Z'), ['study 14:00']), jobs('2026-12-24T05:00:00Z'));
  sent = [];
  await tellCouncil({ COUNCIL_SECRET: 's' }, six);
  ok('one call when it is due', sent.length === 1 && sent[0].auth === 'Bearer s' && same(sent[0].body, { what: 'daily', day: '2026-12-18', at: Date.parse('2026-12-18T13:00:00Z') }), sent);

  // -- the runner ---------------------------------------------------------------------------------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-council-'));
  const file = path.join(dir, 'worker.mjs');
  fs.copyFileSync(path.join(ROOT, 'workers3/orca-council/helios.js'), path.join(dir, 'helios.mjs'));
  fs.writeFileSync(file, fs.readFileSync(path.join(ROOT, 'workers3/orca-council/worker.js'), 'utf8')
    .replace("import { WorkflowEntrypoint } from 'cloudflare:workers';", 'class WorkflowEntrypoint { constructor(ctx, env) { this.env = env; } }').replace('./helios.js', './helios.mjs'));
  const H = await import(pathToFileURL(path.join(dir, 'helios.mjs')).href);
  const { default: web, Council, ...others } = await import(pathToFileURL(file).href);
  fs.rmSync(dir, { recursive: true, force: true });
  const GUARD_CHECKS = 6, REPORT_CHECKS = 12;
  ok('it exports its handler and its Workflow only: Cloudflare starts no Worker that exports anything else', same(Object.keys(others), []), Object.keys(others));

  const ID = 'dl_0123456789abcdef', PASS = 'p'.repeat(43);
  let orca, steps, sleeps;                 // what Orca says to a step
  const env = { ORCA: 'https://orca.test', COUNCIL_SECRET: 's' };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ path: new URL(url).pathname, auth: init.headers.Authorization, body });
    const out = orca(new URL(url).pathname, body);
    return out instanceof Response ? out : new Response('   ' + JSON.stringify(out));
  };
  const workflow = (event) => ({
    do: async (name, opts, fn) => {
      steps.push(name);
      for (let i = 0; ; i++) { try { return JSON.parse(JSON.stringify(await fn())); } catch (e) { if (i >= opts.retries.limit) throw e; } }
    },
    sleep: async (name, t) => { sleeps.push(t); },
    waitForEvent: async () => { if (event === undefined) throw new Error('timed out'); return { payload: event }; },
  });
  const go = async (payload, says, event) => {
    sent = []; steps = []; sleeps = []; orca = says;
    return new Council({}, env).run({ payload }, workflow(event)).catch((e) => 'threw ' + e.message);
  };
  const run = { type: 'run', profile: 'tony', id: ID, seats: ['gemini-cloud', 'openrouter', 'gpt-oss'] };
  const says = (verdict) => (p, b) => (b.step === 'verdict' ? verdict : {});
  ok('a run: one look, each seat once, one verdict', await go(run, says({ over: true })) === 'done' && same(steps, ['look', 'seat gemini-cloud', 'seat openrouter', 'seat gpt-oss', 'verdict']), steps);
  ok('...always with the secret and the right person', sent.every((s) => s.auth === 'Bearer s' && s.body.profile === 'tony' && s.body.id === ID));
  ok('Claude answered: nothing more is asked', await go(run, says({ wait: 15 }), { said: 'kept' }) === 'claude' && steps.length === 5, steps);
  ok('Claude said nothing in time: the next writer, once', await go(run, says({ wait: 15 })) === 'done' && steps.at(-1) === 'verdict without claude' && steps.length === 6, steps);
  ok('...the same when what it sent was no answer', await go(run, says({ wait: 15 }), { said: 'unusable' }) === 'done' && steps.length === 6, steps);
  ok('a run that was stopped ends at the next step', await go(run, (p, b) => (b.step === 'look' ? { over: true } : {})) === 'over' && sent.length === 1, steps);
  const broke = await go(run, (p, b) => (b.seat === 'openrouter' ? new Response('{"error":"x"}', { status: 500 }) : b.step === 'verdict' ? { over: true } : {}));
  ok('a seat that cannot be asked is tried twice, then left out', broke === 'done' && sent.filter((s) => s.body.seat === 'openrouter').length === 2, [broke, sent.length]);
  const dead = await go(run, () => new Response('{"error":"down"}', { status: 500 }));
  ok('Orca down: a bounded number of calls, and the run is closed as failed', /^threw/.test(dead) && sent.length <= 4 && steps.at(-1) === 'fail', [dead, sent.length, steps]);

  ok('a guarded run is looked at every ten minutes, six times at most', await go({ type: 'guard', profile: 'tony', id: ID }, () => ({ watch: true })) === 'still going' && sent.length === GUARD_CHECKS && sleeps.every((s) => s === '10 minutes'), sleeps);
  ok('...and no more once it is over', await go({ type: 'guard', profile: 'tony', id: ID }, () => ({ watch: false })) === 'over' && sent.length === 1);
  // D-1053: a check that fails twice is skipped, not the end of the watch.
  const down500 = () => new Response('{"error":"down"}', { status: 500 }), vedaGuard = { type: 'guard', profile: 'veda', id: ID };
  let asked = 0;
  const blip = await go(vedaGuard, () => (++asked === 1 ? { watch: true } : asked <= 3 ? down500() : { watch: false }));
  ok('...a short Orca outage skips one check, and the next one still looks', blip === 'over' && sent.length === 4 && same(steps, ['check 1', 'check 2', 'check 3']), [blip, sent.length, steps]);
  const out = await go(vedaGuard, down500);
  ok('...Orca out all along: six checks, two tries each, then it ends', out === 'still going' && steps.length === GUARD_CHECKS && sent.length === GUARD_CHECKS * 2, [out, sent.length, steps]);
  const tonys = await go({ ...vedaGuard, profile: 'tony' }, down500);
  ok("...Tony's guard is as it was", /^threw/.test(tonys) && sent.length === 2, [tonys, sent.length]);
  const report = { type: 'report', what: 'daily', day: '2026-12-18', at: 1 };
  let n = 0;
  ok('a report is watched until it exists', await go(report, () => (++n < 3 ? { state: 'wait', minutes: 8 } : { state: 'done' })) === 'done' && sent.length === 3 && same(sleeps, ['8 minutes', '8 minutes']), sleeps);
  ok('...and given up on in the end', await go(report, () => ({ state: 'wait', minutes: 0 })) === 'gave up' && sent.length === REPORT_CHECKS && sleeps.every((s) => s === '2 minutes'), sleeps);

  ok('News: one step, and what it found', await go({ type: 'news', slot: '2026-12-18:0935' }, () => ({ state: 'done', found: 41 })) === 'done 41' && sent.length === 1 && same(sent[0].body, { slot: '2026-12-18:0935' }) && sent[0].path === '/cloud/news', sent);

  // -- its doors ----------------------------------------------------------------------------------
  const made = new Map(), events = [];
  env.COUNCIL = {
    create: async ({ id, params }) => { if (made.has(id)) throw new Error('instance already exists'); made.set(id, params); },
    get: async (id) => { if (!made.has(id)) throw new Error('not found'); return { status: async () => ({}), sendEvent: async (e) => events.push([id, e]) }; },
  };
  const call = async (p, { auth = 'Bearer s', body, method = 'POST' } = {}) => {
    const r = await web.fetch(new Request('https://c.test' + p, { method, headers: auth ? { authorization: auth } : {}, body: body && JSON.stringify(body) }), env);
    const text = await r.text();
    return { status: r.status, text, json: text.startsWith('{') ? JSON.parse(text) : null };
  };
  const ask = { profile: 'tony', id: ID, seats: ['openrouter'] };
  ok('no secret, no run', (await call('/run', { auth: 'Bearer wrong', body: ask })).status === 401 && (await call('/due', { auth: '', body: {} })).status === 401 && made.size === 0);
  ok('a run starts once however often it is sent', (await call('/run', { body: ask })).json.started === true && (await call('/run', { body: ask })).json.started === false && made.size === 1);
  ok('a report starts once a day', (await call('/due', { body: { what: 'daily', day: '2026-12-18', at: 1 } })).json.started === true && (await call('/due', { body: { what: 'daily', day: '2026-12-18', at: 1 } })).json.started === false);
  ok('a News round starts once a slot, and only for a real slot', (await call('/due', { body: { what: 'news', slot: '2026-12-18:0935' } })).json.started === true && (await call('/due', { body: { what: 'news', slot: '2026-12-18:0935' } })).json.started === false && (await call('/due', { body: { what: 'news', slot: 'now' } })).status === 400);
  ok('a malformed one starts nothing', (await call('/run', { body: { ...ask, id: 'x' } })).status === 400 && (await call('/run', { body: { ...ask, profile: 'other' } })).status === 400 && (await call('/due', { body: { what: 'hourly', day: '2026-12-18', at: 1 } })).status === 400);
  sent = []; orca = (p, b) => (b.read ? { text: 'the council' } : { said: 'kept' });
  ok('Claude reads its material as plain text', (await call(`/claude/tony/${ID}`, { method: 'GET', auth: 'Bearer ' + PASS })).text === 'the council' && sent[0].body.pass === PASS && sent[0].body.profile === 'tony');
  ok('...and posts its verdict, which wakes the run', (await call(`/claude/tony/${ID}`, { auth: 'Bearer ' + PASS, body: { text: 'v', usage: {}, profile: 'veda', id: 'other' } })).json.ok === true && same(events, [['run-' + ID, { type: 'claude', payload: { said: 'kept' } }]]), events);
  ok('...for the run in its address, whatever it sends', sent[1].body.profile === 'tony' && sent[1].body.id === ID, sent[1]);
  orca = () => new Response('{"error":"this run is over, or its pass was used"}', { status: 403 });
  ok('a used pass is refused and wakes nothing', (await call(`/claude/tony/${ID}`, { auth: 'Bearer ' + PASS, body: { text: 'v' } })).status === 403 && events.length === 1);
  ok('no pass, no call to Orca', (await call(`/claude/tony/${ID}`, { auth: '', method: 'GET' })).status === 401 && sent.length === 3, sent.length);

  // -- Helios's Claude jobs with the PC off ----------------------------------------------------------
  const NOW = Date.parse('2026-12-18T18:02:00Z'), hour = 3600000, job = { type: 'helios', job: 'scout', session: 'midday', day: '2026-12-18', at: Date.parse('2026-12-18T18:00:00Z') };
  Object.assign(env, { ORCA_KEY: 'tonys-key', A1_PASS: 'tonys-pass', AI: { run: async () => ({ text: ' hello ' }) } });
  let pcAgo, runs, codes, granted;
  const services = async (url, init = {}) => {
    const u = new URL(url), body = init.body ? JSON.parse(init.body) : null;
    sent.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body });
    if (u.pathname === '/host') return Response.json({ ok: true, beats: { pc: { at: NOW - pcAgo } }, cutover: [] });
    if (u.pathname === '/host/lease') return Response.json({ ok: true, granted });
    if (u.pathname === '/lab/runs') return Response.json({ ok: true, runs });
    if (u.pathname === '/content/studied') return Response.json({ ok: true, items: [{ url: 'https://www.instagram.com/reel/AAAAAA/' }] });
    if (u.pathname === '/ig/content/new') return Response.json({ ok: true, codes });
    return Response.json({ ok: true, from: u.pathname });
  };
  const reset = () => { sent = []; pcAgo = 3 * hour; runs = []; codes = ['BBBBBB']; granted = true; globalThis.fetch = services; };
  const look = (over = {}, p = job) => { reset(); if (over.pcAgo != null) pcAgo = over.pcAgo; if (over.runs) runs = over.runs; if (over.codes) codes = over.codes; if (over.granted === false) granted = false; return H.look(env, p, over.now || NOW); };
  const run1 = (o) => ({ session: 'midday', outcome: 'ok', started: NOW - hour, ...o });
  ok('the PC quiet and nothing done: start, with the lease', (await look()).go === true && sent.at(-1).body.host === 'cloud' && sent.at(-1).body.job === 'scout', sent.at(-1));
  ok('the PC on, or only busy with a long tick: wait', (await look({ pcAgo: 60000 })).wait === 45 && (await look({ pcAgo: 38 * 60000 })).wait === 45 && !sent.some((s) => /lease/.test(s.url)));
  ok('already done: over, even with the PC on', (await look({ pcAgo: 60000, runs: [run1()] })).over === 'done');
  ok('another session being done does not count', (await look({ runs: [run1({ session: 'premarket' })] })).go === true);
  ok('a run under way anywhere: wait', (await look({ runs: [run1({ session: 'now', outcome: 'running', started: NOW - 60000 })] })).wait === 30);
  ok("held on Claude's limit: wait until it is back, and it is no failed try", (await look({ runs: [run1({ outcome: 'failed', usage: { limited: { pro: 1 }, resume_at: NOW + 50 * 60000 } })] })).wait === 51);
  ok('three failures, or four Scout runs already: over', /three/.test((await look({ runs: [1, 2, 3].map(() => run1({ outcome: 'failed' })) })).over) && /used/.test((await look({ runs: [1, 2, 3, 4].map(() => run1({ session: 'now' })) })).over));
  ok('too late to help: over, nothing asked', /late/.test((await look({ now: job.at + 3 * hour })).over) && sent.length === 0);
  ok('the lease is elsewhere: wait', (await look({ granted: false })).wait === 20);
  const study = { type: 'helios', job: 'study', day: '2026-12-18', at: NOW - 60000 };
  ok('a Study with nothing new starts no Claude', /nothing new/.test((await look({ codes: [] }, study)).over) && same(sent.at(-1).body.skip, ['AAAAAA']) && sent.at(-1).headers['x-a1-pass'] === 'tonys-pass', sent.at(-1));
  ok('...and one with a new post does', (await look({}, study)).go === true);
  ok('...while the PC is on, Instagram is not asked', (await look({ pcAgo: 1 }, study)).wait === 90 && sent.length === 1);

  const JOB = 'scout-midday-2026-12-18', good = await H.passFor(env, JOB);
  ok('a pass: this job only, an hour only, and not made up', await H.readPass(env, JOB, good) && !(await H.readPass(env, 'study-2026-12-18', good)) && !(await H.readPass(env, JOB, good, Date.now() + 61 * 60000))
    && !(await H.readPass(env, JOB, String(Number(good.split('.')[0]) + 9) + '.' + good.split('.')[1])) && !(await H.readPass(env, JOB, '')) && !(await H.readPass({}, JOB, good)));

  // The Workflow, start to end.
  const orcaSays = (answer) => async (url, init) => (/orca\.test/.test(url) ? (sent.push({ path: new URL(url).pathname, body: JSON.parse(init.body) }), answer instanceof Response ? answer.clone() : Response.json(answer)) : services(url, init));
  const walkJob = async (answer, event) => { reset(); steps = []; sleeps = []; const at = Date.now(); globalThis.fetch = async (u, i) => { const r = await orcaSays(answer)(u, i); return r; }; pcAgo = 1e12; return new Council({}, env).run({ payload: { ...job, at } }, workflow(event)).catch((e) => 'threw ' + e.message); };
  const started = () => sent.filter((s) => s.path === '/cloud/helios'), freed = () => sent.filter((s) => /lease/.test(s.url || '') && s.body.release);
  ok('a job: looked at, started once, waited for, the lease let go', await walkJob({ ok: true }, { ok: true, say: 'midday: refused' }) === 'midday: refused' && started().length === 1 && freed().length === 1, [steps, sleeps]);
  ok('...Orca is told the job, its address and a pass that works', started()[0].body.id === JOB && await H.readPass(env, JOB, started()[0].body.pass));
  ok('...never heard from: once more, then no more', await walkJob({ ok: true }) === 'it did not finish' && started().length === 2 && freed().length === 2, steps);
  ok('...switched off: nothing more is asked', await walkJob({ ok: false, why: 'switched off in Helios Settings' }) === 'switched off in Helios Settings' && started().length === 1 && freed().length === 1);
  ok('...past a stop point: it waits for the reset, a bounded number of times', await walkJob({ ok: false, why: 'past', minutes: 30 }) === 'gave up' && sleeps.every((s) => s === '30 minutes') && started().length === 8, [sleeps.length, started().length]);
  ok('...Orca down: not asked again, nothing left held', /Orca/.test(await walkJob(new Response('{"error":"x"}', { status: 500 }))) && started().length === 1 && freed().length === 1);

  // Its doors.
  let state = 'waiting';
  const had = env.COUNCIL.get;
  env.COUNCIL.get = async (id) => { const i = await had(id); return { ...i, status: async () => ({ status: state }) }; };
  reset();
  const go1 = (rest, o = {}) => call(`/helios/${o.id || JOB}/${rest}`, { auth: 'Bearer ' + (o.pass || good), method: 'GET', ...o });
  ok('before its Workflow exists a pass opens nothing', (await go1('x/bot/settings')).status === 401 && sent.length === 0);
  ok('a job starts once a day', (await call('/due', { body: { what: 'scout', session: 'midday', day: '2026-12-18', at: 1 } })).json.started === true && (await call('/due', { body: { what: 'scout', session: 'midday', day: '2026-12-18', at: 1 } })).json.started === false);
  ok('...and only a known one', (await call('/due', { body: { what: 'scout', session: 'constructor', day: '2026-12-18', at: 1 } })).status === 400 && (await call('/due', { body: { what: 'scan', day: '2026-12-18', at: 1 } })).status === 400);
  const clock = Date.now; Date.now = () => clock() + 61000;   // the "is it going" answer is kept a minute
  ok('the session reads through it, with the key added here', (await go1('x/bot/lab/runs?day=2026-12-18')).status === 200 && sent[0].url === H.BOT + '/lab/runs?day=2026-12-18' && sent[0].headers.authorization === 'Bearer tonys-key' && !JSON.stringify(sent[0]).includes(good), sent[0]);
  sent = [];
  const shut = [['PUT', 'x/bot/settings'], ['POST', 'x/bot/settings'], ['POST', 'x/bot/host/cutover'], ['POST', 'x/bot/live/enroll'], ['GET', 'x/api/export'], ['GET', 'x/api/files/f'], ['GET', 'x/api/stream-keys'], ['POST', 'x/api/paper/orders'], ['GET', 'x/bot/../settings'], ['GET', 'x/other/a'],
    ['GET', 'x/constructor/a'], ['PUT', 'x/orca/v1/claude/settings'], ['PUT', 'x/orca/v1/cloud/keys'], ['POST', 'x/orca/v1/deliberations'], ['GET', 'media?u=' + encodeURIComponent('https://example.com/a')], ['GET', 'media?u=' + encodeURIComponent('http://a.cdninstagram.com/')], ['GET', 'media?u=' + encodeURIComponent('https://cdninstagram.com.evil.dev/a')]];
  const open = [];
  for (const [method, rest] of shut) if ((await go1(rest, { method, body: method === 'GET' ? undefined : { a: 1 } })).status < 400) open.push(method + ' ' + rest);
  ok('settings, orders, keys, exports, files and other sites stay shut', open.length === 0 && sent.length === 0, [open, sent.length]);
  ok('a picture from Instagram comes through without the key', (await go1('media?u=' + encodeURIComponent('https://s.cdninstagram.com/a.jpg'))).status === 200 && !sent[0].headers.authorization, sent[0]);
  ok('speech is written down, and only speech', (await go1('hear', { method: 'POST', body: { audio: 'AAAA' } })).json.text === 'hello' && (await go1('hear', { method: 'POST', body: { audio: '<x>' } })).status === 400);
  events.length = 0;
  ok('its last word wakes the Workflow', (await go1('done', { method: 'POST', body: { ok: true, say: 'midday: ok' } })).json.ok === true && same(events, [['helios-' + JOB, { type: 'helios', payload: { ok: true, say: 'midday: ok' } }]]), events);
  ok('another job\'s pass opens nothing', (await go1('x/bot/settings', { pass: await H.passFor(env, 'study-2026-12-18') })).status === 401);
  state = 'complete'; Date.now = () => clock() + 130000;
  ok('once the Workflow has ended its pass is void', (await go1('x/bot/settings')).status === 401);
  Date.now = clock;

  // -- the healer with the PC off (OC6) ----------------------------------------------------------------
  const bug = (id, o = {}) => ({ id, job: 'study', severity: 'error', confirmed: true, opened: id, heal: null, title: 't', detail: 'boom', hits: 3, ...o });
  let open1 = [], marks = [];
  const bots = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === '/issues') { sent.push({ url: String(url), headers: init.headers }); return Response.json({ ok: true, open: open1 }); }
    if (u.pathname === '/issues/heal') { marks.push(JSON.parse(init.body).items[0]); return Response.json({ ok: true }); }
    return services(url, init);
  };
  const N = Date.now(), pick = async (open, quiet = 3 * hour) => { reset(); open1 = open; globalThis.fetch = async (u, i) => (new URL(u).pathname === '/host' ? (sent.push({ url: u }), Response.json({ ok: true, beats: { pc: { at: N - quiet } } })) : bots(u, i)); return H.toHeal(env, N); };
  ok('with the PC on nothing is looked at', (await pick([bug(1)], 60000)) === null && sent.length === 1);
  ok('errors first, then the oldest', (await pick([bug(3, { severity: 'warn', opened: 1 }), bug(2), bug(5)])).id === 2);
  ok('unconfirmed, the PC itself, and one already tried are left alone', (await pick([bug(1, { confirmed: false }), bug(2, { job: 'pc-beat' }), bug(3, { heal: { state: 'failed', at: 1 } }), bug(4, { heal: { state: 'applied', at: 1 } }), bug(5, { heal: { state: 'skipped', at: 1 } })])) === null);
  ok('one at a time; a fix that died an hour ago may go again', (await pick([bug(1), bug(2, { heal: { state: 'fixing', at: N - 60000 } })])) === null && (await pick([bug(2, { heal: { state: 'fixing', at: N - 2 * hour } })])).id === 2);
  ok('waiting for Claude: not before its time', (await pick([bug(1, { heal: { state: 'waiting', at: 1, until: N + 60000 } })])) === null && (await pick([bug(1, { heal: { state: 'waiting', at: 1, until: N - 1 } })])).id === 1);
  const FIX = { type: 'helios', job: 'healer', issue: 42, hour: '2026121907' }, HID = 'heal-42-2026121907';
  const fix = async (answer, event, p = FIX) => { reset(); steps = []; marks = []; globalThis.fetch = async (u, i) => (/orca\.test/.test(u) ? (sent.push({ path: new URL(u).pathname, body: JSON.parse(i.body) }), answer instanceof Response ? answer.clone() : Response.json(answer)) : bots(u, i)); return new Council({}, env).run({ payload: p }, workflow(event)).catch((e) => 'threw ' + e.message); };
  ok('a fix: marked, started once, and its end written with its commit', /^applied/.test(await fix({ ok: true }, { ok: true, state: 'applied', say: 'It reads the right hour now.', ref: 'abc1234' })) && same(marks.map((m) => [m.id, m.state, m.ref || '']), [[42, 'fixing', ''], [42, 'applied', 'abc1234']]) && started().length === 1 && started()[0].body.id === HID, marks);
  ok('...never heard from: failed, and not tried again', /^failed: .*did not finish/.test(await fix({ ok: true })) && marks.at(-1).state === 'failed' && started().length === 1, marks);
  ok('...past a stop point: back in line until then', /past/.test(await fix({ ok: false, why: 'past your stop point', minutes: 30 })) && marks.at(-1).state === 'waiting' && Math.abs(marks.at(-1).until - Date.now() - 30 * 60000) < 5000, marks);
  ok('...a try-out writes nothing on any issue', /ready|failed/.test(await fix({ ok: true }, { ok: true, say: 'x' }, { ...FIX, test: true })) && marks.length === 0 && started()[0].body.id === 'test-' + HID && started()[0].body.test === true, marks);
  state = 'waiting'; Date.now = () => clock() + 300000;
  await env.COUNCIL.create({ id: 'helios-' + HID, params: {} });
  const hp = await H.passFor(env, HID), dr = (rest, o = {}) => go1(rest, { id: HID, pass: hp, ...o });
  reset(); globalThis.fetch = bots; open1 = [bug(42)];
  ok('the session reads its own issue and nothing else', (await dr('issue')).json.issue.detail === 'boom' && (await dr('x/bot/settings')).status === 403 && (await dr('x/bot/issues/heal', { method: 'POST', body: {} })).status === 403 && (await dr('x/orca/v1/claude/may', { method: 'POST', body: { a: 1 } })).status === 200 && (await dr('x/orca/v1/deliberations')).status === 403);
  open1 = []; ok('...gone once it is closed', (await dr('issue')).status === 404);
  events.length = 0; await dr('done', { method: 'POST', body: { ok: true, state: 'applied', say: 'ok', ref: 'abc1234', until: 5, x: 1 } });
  ok('its end carries only what is known', same(events[0][1].payload, { ok: true, say: 'ok', state: 'applied', ref: 'abc1234', until: 5 }), events);
  reset(); pcAgo = -1e15; open1 = [bug(7)]; globalThis.fetch = async (u, i) => (new URL(u).pathname === '/host' ? Response.json({ ok: true, beats: {} }) : bots(u, i));
  ok('asked again in the same hour, one Workflow', (await call('/due', { body: { what: 'heal' } })).json.started === true && (await call('/due', { body: { what: 'heal' } })).json.started === false);
  Date.now = clock;
  globalThis.fetch = async () => { throw new Error('The operation was aborted due to timeout'); };
  const down = await call(`/claude/tony/${ID}`, { method: 'GET', auth: 'Bearer ' + PASS });
  ok('Orca not answering comes back as JSON, not an error page', down.status === 500 && down.json && down.json.error === 'server error', down);

  globalThis.fetch = realFetch;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

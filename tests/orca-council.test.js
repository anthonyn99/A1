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
  const { reportDue, tellCouncil } = await import(pathToFileURL(path.join(ROOT, 'workers2/quant-api/lib/council-clock.js')).href);
  const day = (from, hours) => {           // every minute of a stretch → the distinct reports, and how often each was told
    const told = new Map();
    for (let t = Date.parse(from), end = t + hours * 3600000; t < end; t += 60000) {
      const r = reportDue(t);
      if (r) { const k = `${r.what} ${r.day} ${new Date(r.at).toISOString().slice(0, 16)}`; told.set(k, (told.get(k) || 0) + 1); }
    }
    return [...told];
  };
  ok('a trading day: the Daily Report at 6 AM Mountain, the movers an hour after the close, each told three times', same(day('2026-12-18T05:00:00Z', 24), [['daily 2026-12-18 2026-12-18T13:00', 3], ['movers 2026-12-18 2026-12-18T22:00', 3]]), day('2026-12-18T05:00:00Z', 24));
  ok('a weekend: only Saturday 10 AM in New York', same(day('2026-12-19T05:00:00Z', 48), [['weekly 2026-12-19 2026-12-19T15:00', 3]]), day('2026-12-19T05:00:00Z', 48));
  ok('summer time moves both with the clocks', same(day('2027-07-01T05:00:00Z', 24).map((x) => x[0]), ['daily 2027-07-01 2027-07-01T12:00', 'movers 2027-07-01 2027-07-01T21:00']), day('2027-07-01T05:00:00Z', 24));
  ok('the day the clocks change', same(day('2027-03-15T05:00:00Z', 24).map((x) => x[0]), ['daily 2027-03-15 2027-03-15T12:00', 'movers 2027-03-15 2027-03-15T21:00']), day('2027-03-15T05:00:00Z', 24));
  ok('a half day: the movers at 2 PM in New York', same(day('2026-12-24T05:00:00Z', 24).map((x) => x[0]), ['daily 2026-12-24 2026-12-24T13:00', 'movers 2026-12-24 2026-12-24T19:00']), day('2026-12-24T05:00:00Z', 24));
  ok('a holiday: nothing', day('2026-12-25T05:00:00Z', 24).length === 0, day('2026-12-25T05:00:00Z', 24));
  ok('a holiday Monday still has no Daily Report or movers', day('2027-01-18T05:00:00Z', 24).length === 0, day('2027-01-18T05:00:00Z', 24));

  const realFetch = globalThis.fetch;
  let sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) }); return Response.json({ ok: true }); };
  const six = Date.parse('2026-12-18T13:00:20Z');
  await tellCouncil({ COUNCIL_SECRET: 's' }, six + 5 * 60000);
  await tellCouncil({}, six);
  ok('no call on other minutes, nor without the secret', sent.length === 0, sent);
  await tellCouncil({ COUNCIL_SECRET: 's' }, six);
  ok('one call when it is due', sent.length === 1 && sent[0].auth === 'Bearer s' && same(sent[0].body, { what: 'daily', day: '2026-12-18', at: Date.parse('2026-12-18T13:00:00Z') }), sent);

  // -- the runner ---------------------------------------------------------------------------------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-council-'));
  const file = path.join(dir, 'worker.mjs');
  fs.writeFileSync(file, fs.readFileSync(path.join(ROOT, 'workers3/orca-council/worker.js'), 'utf8')
    .replace("import { WorkflowEntrypoint } from 'cloudflare:workers';", 'class WorkflowEntrypoint { constructor(ctx, env) { this.env = env; } }'));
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
  const report = { type: 'report', what: 'daily', day: '2026-12-18', at: 1 };
  let n = 0;
  ok('a report is watched until it exists', await go(report, () => (++n < 3 ? { state: 'wait', minutes: 8 } : { state: 'done' })) === 'done' && sent.length === 3 && same(sleeps, ['8 minutes', '8 minutes']), sleeps);
  ok('...and given up on in the end', await go(report, () => ({ state: 'wait', minutes: 0 })) === 'gave up' && sent.length === REPORT_CHECKS && sleeps.every((s) => s === '2 minutes'), sleeps);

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
  ok('a malformed one starts nothing', (await call('/run', { body: { ...ask, id: 'x' } })).status === 400 && (await call('/run', { body: { ...ask, profile: 'other' } })).status === 400 && (await call('/due', { body: { what: 'hourly', day: '2026-12-18', at: 1 } })).status === 400);
  sent = []; orca = (p, b) => (b.read ? { text: 'the council' } : { said: 'kept' });
  ok('Claude reads its material as plain text', (await call(`/claude/tony/${ID}`, { method: 'GET', auth: 'Bearer ' + PASS })).text === 'the council' && sent[0].body.pass === PASS && sent[0].body.profile === 'tony');
  ok('...and posts its verdict, which wakes the run', (await call(`/claude/tony/${ID}`, { auth: 'Bearer ' + PASS, body: { text: 'v', usage: {}, profile: 'veda', id: 'other' } })).json.ok === true && same(events, [['run-' + ID, { type: 'claude', payload: { said: 'kept' } }]]), events);
  ok('...for the run in its address, whatever it sends', sent[1].body.profile === 'tony' && sent[1].body.id === ID, sent[1]);
  orca = () => new Response('{"error":"this run is over, or its pass was used"}', { status: 403 });
  ok('a used pass is refused and wakes nothing', (await call(`/claude/tony/${ID}`, { auth: 'Bearer ' + PASS, body: { text: 'v' } })).status === 403 && events.length === 1);
  ok('no pass, no call to Orca', (await call(`/claude/tony/${ID}`, { auth: '', method: 'GET' })).status === 401 && sent.length === 3, sent.length);

  globalThis.fetch = realFetch;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

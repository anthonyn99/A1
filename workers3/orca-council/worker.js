// Orca's cloud council, step by step (A1-Priv docs/TradeHub/orca-cloud.md, OC2). Nothing is decided or stored here:
// each step is one request to Orca's worker (ORCA worker/src/cloud), which holds the runs and the keys.
//
//   POST /run    { profile, id, seats }   one council run         from Orca
//   POST /guard  { profile, id }          watch a run on the PC   from Orca
//   POST /due    { what, day, at }        a scheduled report      from quant-api's clock
//   POST /due    { what: 'news', slot }   News's searches with the PC off (OC4), the same way
//   GET, POST /helios/<job>/...           Helios's jobs with the PC off (helios.js), the same way
//   GET, POST /claude/<profile>/<id>      Claude's cloud task reads its material and posts its verdict. Its network
//                                         allows no address but this account's, so this passes them on. The pass it
//                                         carries works for that run only and is checked by Orca.
// Waiting is a sleep or an event, never a loop of requests: a sleeping Workflow costs nothing.
import { WorkflowEntrypoint } from 'cloudflare:workers';
import { BOT, JOB_ID, SESSIONS, hear, idOf, lease, look, markIssue, media, passFor, readPass, relay, toHeal } from './helios.js';

const PROFILES = ['tony', 'veda'], REPORTS = ['daily', 'movers', 'weekly'];
const RUN_ID = /^dl_[0-9a-f]{16}$/, DAY = /^\d{4}-\d\d-\d\d$/, SEAT = /^[\w-]{1,30}$/, SLOT = /^\d{4}-\d\d-\d\d:[a-z0-9]{4,8}$/;
const MAX_BODY = 600_000;
// Not exported: a Worker may export nothing but its handlers and classes.
const GUARD_CHECKS = 6, REPORT_CHECKS = 12, HELIOS_CHECKS = 8, HELIOS_STARTS = 2;

const json = (o, status = 200) => Response.json(o, { status });

/** One request to Orca. A failure throws, so the step is tried once more. */
async function orca(env, path, body, ms = 60_000) {
  const r = await fetch(env.ORCA + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.COUNCIL_SECRET, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  const out = await r.json();   // a slow answer opens with spaces, which JSON allows
  if (!r.ok || out.error) throw new Error(`Orca ${path}: ${r.status} ${String((out.error && out.error.message) || out.error || '').slice(0, 200)}`);
  return out;
}

const ONCE_MORE = (timeout) => ({ retries: { limit: 1, delay: '10 seconds', backoff: 'constant' }, timeout });

export class Council extends WorkflowEntrypoint {
  async run(event, step) {
    const p = event.payload;
    return p.type === 'run' ? this.council(p, step) : p.type === 'guard' ? this.guard(p, step) : p.type === 'helios' ? (p.job === 'healer' ? this.heal(p, step) : this.helios(p, step)) : p.type === 'news' ? this.news(p, step) : this.report(p, step);
  }

  /** One round of news searches. Orca makes it only while the PC is off, and only once. */
  async news(p, step) {
    const r = await step.do('search', ONCE_MORE('3 minutes'), () => orca(this.env, '/cloud/news', { slot: p.slot }, 120_000));
    return r.state + (r.found ? ' ' + r.found : '') + (r.why ? ': ' + r.why : '');
  }

  async council(p, step) {
    const who = { profile: p.profile, id: p.id };
    const ask = (name, body, minutes) => step.do(name, ONCE_MORE(minutes + 1 + ' minutes'), () => orca(this.env, '/cloud/step', { ...who, ...body }, minutes * 60_000));
    try {
      if ((await ask('look', { step: 'look' }, 3)).over) return 'over';
      // A seat that cannot even be asked is missing from the verdict, not the end of the run.
      await Promise.all(p.seats.map((seat) => ask('seat ' + seat, { step: 'seat', seat }, 10).catch(() => null)));
      const v = await ask('verdict', { step: 'verdict' }, 14);
      if (!v.wait) return 'done';
      let said = null;
      try { said = (await step.waitForEvent('claude', { type: 'claude', timeout: v.wait + ' minutes' })).payload.said; } catch (e) { /* it never came */ }
      if (said !== 'kept') await ask('verdict without claude', { step: 'no-claude' }, 14);
      return said === 'kept' ? 'claude' : 'done';
    } catch (e) {
      await ask('fail', { step: 'fail' }, 1).catch(() => null);
      throw e;
    }
  }

  /** A run on the PC: after ten minutes of silence with the PC gone, Orca takes it over as a council of its own. */
  async guard(p, step) {
    for (let i = 1; i <= GUARD_CHECKS; i++) {
      await step.sleep('wait ' + i, '10 minutes');
      const r = await step.do('check ' + i, ONCE_MORE('2 minutes'), () => orca(this.env, '/cloud/quiet', { profile: p.profile, id: p.id })).catch((e) => {
        if (p.profile !== 'veda') throw e;   // Tony's side is unchanged (D-1053)
        console.error('guard:', String((e && e.message) || e));
        return { watch: true };   // Orca was out for a moment: the next check asks again
      });
      if (!r.watch) return 'over';
    }
    return 'still going';
  }

  /** A scheduled report: look until it exists. Orca leaves it to the PC while the PC is on. */
  async report(p, step) {
    for (let i = 1; i <= REPORT_CHECKS; i++) {
      const r = await step.do('check ' + i, ONCE_MORE('2 minutes'), () => orca(this.env, '/cloud/report', { what: p.what, day: p.day, at: p.at }));
      if (r.state !== 'wait') return r.state;
      await step.sleep('wait ' + i, Math.min(Math.max(r.minutes, 2), 60) + ' minutes');
    }
    return 'gave up';
  }

  /** A Scout run or a Study: looked at from its hour on, started here only while the PC is quiet and it is still to do. */
  async helios(p, step) {
    const id = idOf(p);
    let starts = 0;
    for (let i = 1; i <= HELIOS_CHECKS; i++) {
      const r = await step.do('look ' + i, ONCE_MORE('3 minutes'), () => look(this.env, p));
      if (r.over) return r.over;
      if (r.wait) { await step.sleep('wait ' + i, Math.min(Math.ceil(r.wait), 360) + ' minutes'); continue; }
      const free = () => step.do('let go ' + i, ONCE_MORE('1 minutes'), () => lease(this.env, p.job, true).then(() => true)).catch(() => null);
      // Never asked twice: a lost reply may still have started it.
      const s = await step.do('start ' + i, { retries: { limit: 0, delay: '1 second' }, timeout: '1 minutes' }, async () => orca(this.env, '/cloud/helios', { job: p.job, session: p.session || null, id, ...(p.test ? { test: true } : {}), pass: await passFor(this.env, id) })).catch((e) => ({ why: String(e.message || e).slice(0, 200) }));
      if (!s.ok) {
        await free();
        if (!s.minutes) return s.why || 'not started';
        await step.sleep('wait ' + i, Math.min(Math.max(s.minutes, 5), 360) + ' minutes');
        continue;
      }
      let said = null;
      try { said = (await step.waitForEvent('helios ' + i, { type: 'helios', timeout: '55 minutes' })).payload; } catch (e) { /* it never came */ }
      await free();
      if (said && said.ok) return said.say || 'done';
      if (++starts >= (p.test ? 1 : HELIOS_STARTS)) return (said && said.say) || 'it did not finish';
      await step.sleep('again ' + i, '10 minutes');
    }
    return 'gave up';
  }

  /** One Helios issue, one attempt: marked as under way, fixed by the session, and its end written where the PC's healer
   *  writes its own (quant-bot), so either goes on from where the other left it. */
  async heal(p, step) {
    const id = idOf(p), mark = (name, ...a) => (p.test ? null : step.do(name, ONCE_MORE('1 minutes'), () => markIssue(this.env, p.issue, ...a).then(() => true)));
    await mark('mark fixing', 'fixing', 'Claude Code is working on it in the cloud.');
    const s = await step.do('start', { retries: { limit: 0, delay: '1 second' }, timeout: '1 minutes' }, async () => orca(this.env, '/cloud/helios', { job: 'healer', id, ...(p.test ? { test: true } : {}), pass: await passFor(this.env, id) })).catch((e) => ({ why: String(e.message || e).slice(0, 200) }));
    if (!s.ok) {
      const why = String(s.why || 'It could not start in the cloud').slice(0, 300);
      await mark('back in line', 'waiting', why, { until: Date.now() + (s.minutes || 12 * 60) * 60_000 });
      return why;
    }
    let said = null;
    try { said = (await step.waitForEvent('heal', { type: 'helios', timeout: '58 minutes' })).payload; } catch (e) { /* it never came */ }
    const state = said && ['applied', 'failed', 'waiting'].includes(said.state) ? said.state : 'failed', note = (said && said.say) || 'The fix run in the cloud did not finish.';
    await mark('write its end', state, note, { until: said && said.until, ref: said && said.ref });
    return state + ': ' + note;
  }
}

/** Start one, or leave the one already going under that name: a call sent twice starts nothing twice. */
async function start(env, id, params) {
  try { await env.COUNCIL.create({ id, params }); return true; }
  catch (e) {
    const known = await env.COUNCIL.get(id).then((i) => i.status(), () => null);
    if (known) return false;
    throw e;
  }
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function bodyOf(request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return null;
  const b = await request.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
}

/** Is this job's Workflow still going? Kept a minute: a Scout run sends hundreds of requests. */
const going = new Map();
async function isGoing(env, id) {
  const had = going.get(id);
  if (had && Date.now() - had.at < 60_000) return had.on;
  const st = await env.COUNCIL.get('helios-' + id).then((i) => i.status(), () => null), on = !!st && !['complete', 'errored', 'terminated'].includes(st.status);
  if (going.size > 20) going.clear();
  going.set(id, { on, at: Date.now() });
  return on;
}
/** What a fix starts from: the issue as quant-bot keeps it. */
async function theIssue(env, id) {
  const n = Number((/^heal-(\d+)-/.exec(id) || [])[1]);
  if (!n) return json({ error: 'not found' }, 404);
  const r = await fetch(BOT + '/issues?limit=1', { headers: { authorization: 'Bearer ' + env.ORCA_KEY }, signal: AbortSignal.timeout(30_000) }).then((x) => x.json(), () => null);
  const x = r && (r.open || []).find((i) => i.id === n);
  return x ? json({ ok: true, issue: { id: x.id, job: x.job, agent: x.agent, title: x.title, severity: x.severity, detail: x.detail, hits: x.hits, opened: x.opened, seen: x.seen } }) : json({ ok: false, error: 'that issue is closed' }, 404);
}
async function helios(request, env, id, rest) {
  const pass = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  if (!(await readPass(env, id, pass)) || !(await isGoing(env, id))) return json({ ok: false, error: 'this job is over' }, 401);
  const x = /^x\/([a-z]+)(\/[\w./-]*)$/.exec(rest);
  if (x && !x[2].includes('..')) return relay(request, env, x[1], x[2], id);
  if (rest === 'issue' && request.method === 'GET') return theIssue(env, id);
  if (rest === 'media' && request.method === 'GET') return media(new URL(request.url).searchParams.get('u'));
  if (request.method !== 'POST') return json({ error: 'not found' }, 404);
  if (rest === 'hear') return hear(env, await request.json().catch(() => null));
  if (rest === 'done') {
    const b = (await bodyOf(request)) || {};
    await (await env.COUNCIL.get('helios-' + id)).sendEvent({ type: 'helios', payload: { ok: b.ok === true, say: String(b.say || '').slice(0, 400), ...(b.state ? { state: String(b.state).slice(0, 12) } : {}), ...(/^[0-9a-f]{7,40}$/.test(b.ref) ? { ref: b.ref } : {}), ...(Number(b.until) > 0 ? { until: Number(b.until) } : {}) } });
    return json({ ok: true });
  }
  return json({ error: 'not found' }, 404);
}

async function claude(request, env, profile, id) {
  const pass = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  if (!/^[\w-]{30,80}$/.test(pass)) return json({ error: 'no pass' }, 401);
  const read = request.method === 'GET';
  const b = read ? { read: true } : await bodyOf(request);
  if (!b) return json({ error: 'send { text, usage }' }, 400);
  const r = await fetch(env.ORCA + '/cloud/claude', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.COUNCIL_SECRET, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(read ? { read: true } : { text: b.text, usage: b.usage }), profile, id, pass }), signal: AbortSignal.timeout(60_000),
  });
  const out = await r.json().catch(() => ({ error: 'Orca did not answer' }));
  if (!r.ok) return json(out, r.status);
  if (read) return new Response(out.text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  try { await (await env.COUNCIL.get('run-' + id)).sendEvent({ type: 'claude', payload: { said: out.said } }); } catch (e) { console.error('event:', String(e)); }
  return json({ ok: out.said === 'kept' });
}

export default {
  // Anything that throws (Orca not answering inside its timeout, a Workflow
  // already gone) answers JSON, never Cloudflare's HTML error page.
  async fetch(request, env) {
    try { return await route(request, env); }
    catch (e) { console.error('orca-council:', String((e && e.message) || e)); return json({ error: 'server error' }, 500); }
  },
};

async function route(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/health') return json({ ok: true, ready: !!env.COUNCIL_SECRET, helios: !!(env.COUNCIL_SECRET && env.ORCA_KEY && env.A1_PASS && env.AI) });
    const c = /^\/claude\/(tony|veda)\/(dl_[0-9a-f]{16})$/.exec(path);
    if (c && (request.method === 'GET' || request.method === 'POST')) return claude(request, env, c[1], c[2]);
    const h = /^\/helios\/([a-z0-9-]{10,40})\/(.+)$/.exec(path);
    if (h && JOB_ID.test(h[1])) return helios(request, env, h[1], h[2]);
    if (request.method !== 'POST') return json({ error: 'not found' }, 404);
    if (!env.COUNCIL_SECRET || !same(request.headers.get('authorization') || '', 'Bearer ' + env.COUNCIL_SECRET)) return json({ error: 'no' }, 401);
    const b = (await bodyOf(request)) || {};
    const run = PROFILES.includes(b.profile) && RUN_ID.test(b.id);
    if (path === '/run' && run && Array.isArray(b.seats) && b.seats.length <= 6 && b.seats.every((s) => SEAT.test(s)))
      return json({ ok: true, started: await start(env, 'run-' + b.id, { type: 'run', profile: b.profile, id: b.id, seats: b.seats }) });
    if (path === '/guard' && run) return json({ ok: true, started: await start(env, 'guard-' + b.id, { type: 'guard', profile: b.profile, id: b.id }) });
    if (path === '/due' && REPORTS.includes(b.what) && DAY.test(b.day) && Number.isFinite(b.at))
      return json({ ok: true, started: await start(env, `report-${b.what}-${b.day}`, { type: 'report', what: b.what, day: b.day, at: b.at }) });
    if (path === '/due' && b.what === 'news' && SLOT.test(b.slot)) return json({ ok: true, started: await start(env, 'news-' + b.slot.replace(':', '-'), { type: 'news', slot: b.slot }) });
    // Asked once an hour; a Workflow starts only when there is something to fix and the PC is away.
    if (path === '/due' && b.what === 'heal') {
      const x = await toHeal(env);
      if (!x) return json({ ok: true, started: false });
      const p = { type: 'helios', job: 'healer', issue: x.id, hour: new Date().toISOString().slice(0, 13).replace(/\D/g, '') };
      return json({ ok: true, started: await start(env, 'helios-' + idOf(p), p) });
    }
    if (path === '/due' && (b.what === 'scout' ? Object.hasOwn(SESSIONS, b.session) : b.what === 'study') && DAY.test(b.day) && Number.isFinite(b.at)) {
      if (!env.ORCA_KEY || !env.A1_PASS) return json({ ok: false, error: 'Helios\'s keys are not set here' }, 503);
      const p = { type: 'helios', job: b.what, day: b.day, at: b.at, ...(b.what === 'scout' ? { session: b.session } : {}) };
      return json({ ok: true, started: await start(env, 'helios-' + idOf(p), p) });
    }
    return json({ error: 'bad request' }, 400);
}

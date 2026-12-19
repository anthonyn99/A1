// Helios's Claude jobs with the PC off (A1-Priv docs/TradeHub/orca-cloud.md, OC5, OC6): a Scout run, a Study or a fix, carried out by
// Claude's cloud task with the same code the PC and the VM run (A1-Priv tools/strat/cloud.mjs). This file decides whether
// one is needed at all, and is that session's only way out: its network allows no address but this account's.
//
//   look(env, job)        is it due here? PC on, done already, nothing new → no Claude is started
//   passFor / readPass    the session's pass: signed, for one job, for an hour; void once the job's Workflow has ended
//   relay(...)            the session's requests, for exactly the addresses in ROUTES, with Tony's key added here: the
//                         session never holds a key. Anything else is refused.
//   media(...)            a reel or picture from Instagram's own file servers
//   hear(...)             up to 45 seconds of speech → text (Workers AI, this account's free allowance)
export const BOT = 'https://quant-bot.anthony-account-3.workers.dev';
const API = 'https://quant-api.av1-2.workers.dev', NEWS = 'https://newshub-api.av1.workers.dev', DASH = 'https://trade-dashboard.av1-2.workers.dev';
const AI = 'https://personal-ai.av1.workers.dev', ORCA = 'https://orca.vedapatel05.workers.dev';
const MIN = 60_000, HOUR = 60 * MIN;

export const SESSIONS = { premarket: 3 * HOUR, midday: 2 * HOUR, postclose: 6 * HOUR, invest: 8 * HOUR };   // how long after its hour a Scout run still helps
export const STUDY_FOR = 12 * HOUR;
/** Scout runs a day on either side together (ORCA's own budget). */
export const SCOUTS_A_DAY = 4;
/** A long tick (a re-test, a Scout) keeps the PC from beating for up to 38 minutes; only past that is it off. */
export const PC_QUIET = 40 * MIN, PASS_FOR = HOUR, LEASE_S = 60 * 60;
export const JOB_ID = /^(?:test-)?(?:(?:scout-(?:premarket|midday|postclose|invest)|study)-\d{4}-\d\d-\d\d|heal-\d{1,9}-\d{10})$/;
export const idOf = (p) => (p.test ? 'test-' : '') + (p.job === 'healer' ? `heal-${p.issue}-${p.hour}` : (p.job === 'study' ? 'study' : 'scout-' + p.session) + '-' + p.day);

// -- is it needed? -------------------------------------------------------------------------------
async function ask(env, url, { method = 'GET', body, pass = false } = {}) {
  const r = await fetch(url, { method, headers: { authorization: 'Bearer ' + env.ORCA_KEY, ...(pass ? { 'x-a1-pass': env.A1_PASS } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90_000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.ok === false) throw new Error(`${new URL(url).pathname}: ${(j && j.error) || r.status}`);
  return j;
}
export const lease = (env, job, release = false) => ask(env, BOT + '/host/lease', { method: 'POST', body: { host: 'cloud', job, ttl: LEASE_S, ...(release ? { release: true } : {}) } });

const postOf = (url) => (/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,40})/.exec(String(url || '')) || [])[1];
/** Tony's collections, as tools/strat/study.mjs reads them (MATCH). */
export const MATCH = ['trading', 'strat'];

/** → { over: why } | { wait: minutes } | { go: true }, the lease taken. */
export async function look(env, p, now = Date.now()) {
  // A try-out (started by hand, `wrangler workflows trigger`): runs with the PC on and saves nothing (cloud.mjs).
  if (p.test) return (await lease(env, p.job)).granted ? { go: true } : { over: 'another one is under way' };
  const study = p.job === 'study', ends = p.at + (study ? STUDY_FOR : SESSIONS[p.session]);
  if (now > ends) return { over: 'too late to help' };
  const host = await ask(env, BOT + '/host'), beat = (h) => !!(host.beats && host.beats[h] && now - host.beats[h].at < PC_QUIET);
  const away = !beat('pc') && !(beat('vm') && (host.cutover || []).includes(p.job));
  const wait = (m) => ({ wait: Math.max(2, Math.min(m, Math.ceil((ends - now) / MIN) + 1)) });
  if (study) {
    if (!away) return wait(90);
    const known = (await ask(env, BOT + '/content/studied')).items || [];
    const fresh = await ask(env, AI + '/ig/content/new', { method: 'POST', pass: true, body: { match: MATCH, peek: true, skip: known.map((x) => postOf(x.url)).filter(Boolean) } });
    if (!(fresh.codes || []).length) return { over: 'nothing new to study' };
  } else {
    const runs = (await ask(env, `${BOT}/lab/runs?day=${p.day}&limit=20`)).runs || [];
    const limited = (r) => !!(r.usage && (r.usage.limited || r.usage.resume_at)), mine = runs.filter((r) => r.session === p.session);
    if (runs.some((r) => r.outcome === 'running' && now - r.started < 45 * MIN)) return wait(30);
    if (mine.some((r) => r.outcome !== 'failed' && r.outcome !== 'running')) return { over: 'done' };
    if (mine.filter((r) => r.outcome === 'failed' && !limited(r)).length >= 3) return { over: 'it failed three times' };
    if (runs.filter((r) => !limited(r) && r.session !== 'study').length >= SCOUTS_A_DAY) return { over: "the day's Scout runs are used" };
    const held = Math.max(0, ...runs.filter(limited).map((r) => Number(r.usage.resume_at) || 0));
    if (held > now) return wait(Math.ceil((held - now) / MIN) + 1);
    if (!away) return wait(45);
  }
  return (await lease(env, p.job)).granted ? { go: true } : wait(20);
}

// -- the healer --------------------------------------------------------------------------------------
/** Failures no code can fix (ORCA app/fixer/tradehub.py NOT_CODE). */
const NOT_CODE = ['pc-beat'];
/** A `fixing` mark this old is a run that died. */
const FIXING_OLD = HOUR;
/** Open issues a fix may start on, in quant-bot's order: one attempt each here, so a failed or shipped one is left alone. */
export const fixable = (open, now = Date.now()) => (open || []).filter((x) => x.confirmed && !NOT_CODE.includes(x.job)
  && (!x.heal || ['queued', 'waiting'].includes(x.heal.state) || (x.heal.state === 'fixing' && now - x.heal.at > FIXING_OLD)))
  .sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1) || a.opened - b.opened || a.id - b.id);
/** The one to fix now → the issue, or null: the PC on (its own healer works them), one under way, or none. */
export async function toHeal(env, now = Date.now()) {
  const host = await ask(env, BOT + '/host');
  if (host.beats && host.beats.pc && now - host.beats.pc.at < PC_QUIET) return null;
  const open = (await ask(env, BOT + '/issues?limit=1')).open || [];
  if (open.some((x) => x.heal && x.heal.state === 'fixing' && now - x.heal.at <= FIXING_OLD)) return null;
  const x = fixable(open, now)[0];
  return x && !(x.heal && x.heal.state === 'waiting' && x.heal.until > now) ? x : null;
}
export const markIssue = (env, id, state, note = '', more = {}) => ask(env, BOT + '/issues/heal', { method: 'POST', body: { items: [{ id, state, note: String(note).slice(0, 400), until: more.until || null, ...(more.ref ? { ref: more.ref } : {}) }] } });

// -- the session's pass ----------------------------------------------------------------------------
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sign(env, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode('helios:' + env.COUNCIL_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
export const passFor = async (env, id, now = Date.now()) => { const until = now + PASS_FOR; return `${until}.${await sign(env, id + '.' + until)}`; };
export async function readPass(env, id, pass, now = Date.now()) {
  const [until, sig = ''] = String(pass || '').split('.');
  if (!env.COUNCIL_SECRET || !(Number(until) > now) || sig.length !== 43) return false;
  const want = await sign(env, id + '.' + until);
  let d = want.length ^ sig.length;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return d === 0;
}

// -- its requests ------------------------------------------------------------------------------------
/** Exactly what a Scout run or a Study asks for (tools/strat). No settings, orders, exports or files. */
export const ROUTES = {
  bot: { base: BOT, key: true, allow: [
    /^GET \/(?:host|settings|strategies|knowledge|desk|lifecycle|brain|magi|lab\/runs|content\/studied|research\/request)$/,
    /^POST \/(?:lab\/runs|strategies|strategies\/stage|knowledge|content\/studied|research\/claim|desk\/handoff|host\/lease|refresh|refresh\/done)$/,
    /^PUT \/market\/context$/] },
  api: { base: API, key: true, allow: [/^GET \/(?:bars|bars\/many|dossier|signals|brief|macro|filings|snapshot|drawings|paper\/positions|outlook|forecasts)$/, /^POST \/debrief\/search$/] },
  news: { base: NEWS, key: false, allow: [/^GET \/(?:news|calendar|market|summary)$/] },
  dash: { base: DASH, key: false, allow: [/^GET \/(?:analysis-config|daily-reminder)$/] },
  ai: { base: AI, key: true, pass: true, allow: [/^POST \/ig\/content\/new$/] },
  orca: { base: ORCA, key: true, allow: [/^GET \/v1\/deliberations(?:\/dl_[0-9a-f]{16})?$/, /^POST \/v1\/claude\/(?:may|run)$/] },
};
const no = (error, status = 403) => Response.json({ ok: false, error }, { status });

export async function relay(request, env, service, path, id = '') {
  // A fix reaches nothing but the usage gate: what it needs is in the issue and the code.
  const s = Object.hasOwn(ROUTES, service) && (!/^(?:test-)?heal-/.test(id) || (service === 'orca' && path.startsWith('/v1/claude/'))) ? ROUTES[service] : null;
  if (!s || !s.allow.some((re) => re.test(request.method + ' ' + path))) return no('not one of this job\'s addresses');
  const sent = request.method === 'GET' ? undefined : await request.text();
  if (sent && sent.length > 2_000_000) return no('too large', 413);
  const r = await fetch(s.base + path + new URL(request.url).search, { method: request.method, body: sent, redirect: 'manual', signal: AbortSignal.timeout(100_000),
    headers: { ...(sent ? { 'content-type': 'application/json' } : {}), ...(s.key ? { authorization: 'Bearer ' + env.ORCA_KEY } : {}), ...(s.pass ? { 'x-a1-pass': env.A1_PASS } : {}) } });
  const headers = new Headers({ 'content-type': r.headers.get('content-type') || 'application/json' });
  if (r.headers.get('retry-after')) headers.set('retry-after', r.headers.get('retry-after'));
  return new Response(r.body, { status: r.status, headers });
}

const FILES = /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/;
export async function media(url) {
  let u; try { u = new URL(url); } catch { return no('not an address', 400); }
  if (u.protocol !== 'https:' || !FILES.test(u.hostname)) return no('only Instagram\'s own files');
  const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(100_000) });
  return new Response(r.body, { status: r.ok ? 200 : 502, headers: { 'content-type': r.headers.get('content-type') || 'application/octet-stream' } });
}

const HEAR = '@cf/openai/whisper-large-v3-turbo', AUDIO_MAX = 1_500_000;
export async function hear(env, b) {
  const audio = b && typeof b.audio === 'string' ? b.audio : '';
  if (!audio || audio.length > AUDIO_MAX || !/^[A-Za-z0-9+/=]+$/.test(audio)) return no('audio (base64, at most 45 seconds) is needed', 400);
  try { return Response.json({ ok: true, text: String((await env.AI.run(HEAR, { audio, vad_filter: true })).text || '').trim() }); }
  catch (e) { return no(String((e && e.message) || e).slice(0, 200), 502); }
}

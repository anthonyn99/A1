// Where Helios's jobs run (Batch 7 F7): Tony's PC and the Oracle VM run the same tick (A1-Priv tools/strat/hosts.mjs);
// this file keeps their shared table in bot_meta (no new table):
//   host:<pc|vm|live>  { jobs, version }  at = the host's last beat (each host beats once a tick, every 5 minutes;
//                                          the Live Desk once a minute in session, F8)
//   lease:<job>        { host, until }    one runner per long job (a Scout run); taken atomically, released at the end
//   hosts:cutover      [job]              the jobs moved to the VM so far (one by one, F7)
// Usage (rulebook 22): a beat is one upsert (and one small read of the open issues, lib/issues.js); GET /host is one indexed range read; nothing polls.

import { noteBeat } from './issues.js';
import { openRefreshes, seenOf } from './fresh.js';
import { batchStatements, dropDeskCache } from './desk.js';

export const HOSTS = ['pc', 'vm', 'live'];
/** Who may take a lease: the hosts, and Claude's cloud task while the PC is off (workers3/orca-council/helios.js). It
 *  never beats, so the Desk shows no host that is only there for one job. */
export const LEASERS = [...HOSTS, 'cloud'];
export const JOBS = ['scan', 'replay', 'shadow', 'retest', 'tune', 'web', 'scout', 'study'];
const PC_ONLY = ['study'];
const UPSERT = 'INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at';
const json = (o, status = 200) => Response.json(o, { status });
const bad = (error) => json({ ok: false, error }, 400);
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

/** GET /host → { ok, cutover, beats: { pc: { at, jobs, version, claude? }, ... }, leases: { job: { host, until } }, issues: { open, confirmed } }. */
export async function getHosts(env, now = Date.now()) {
  const { results = [] } = await env.DB.prepare("SELECT k, v, at FROM bot_meta WHERE k >= 'host' AND k < 'hosu' OR k >= 'lease:' AND k < 'lease;'").all();
  const beats = {}, leases = {};
  let cutover = [];
  for (const r of results) {
    if (r.k === 'hosts:cutover') cutover = parse(r.v, []);
    else if (r.k.startsWith('host:')) beats[r.k.slice(5)] = { at: Number(r.at), ...parse(r.v, {}) };
    else if (r.k.startsWith('lease:')) { const l = parse(r.v, {}); if (l.until > now) leases[r.k.slice(6)] = l; }
  }
  // Batch 11 E4: how many issues are open (the Helios strip's count; lib/issues.js), one count on the partial index.
  const iss = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN hits >= 2 THEN 1 ELSE 0 END) AS c FROM issues WHERE resolved IS NULL').first().catch(() => null);
  return json({ ok: true, cutover: Array.isArray(cutover) ? cutover.filter((j) => JOBS.includes(j)) : [], beats, leases, issues: { open: Number(iss && iss.n) || 0, confirmed: Number(iss && iss.c) || 0 } });
}

/** POST /host/beat { host, jobs?, version?, health?, claude? }: the host is alive and runs `jobs`. Batch 11 E3: `health` =
 *  each job's last result (lib/issues.js opens and resolves issues from it); `claude` = what MAGI last read of Claude's
 *  usage windows ({ fiveHour, sevenDay: { used, resetsAt }, at }), kept with the beat so the Desk shows when the Scouts'
 *  Claude resets. Batch 16 HR4: `seen` = how new each source's copy is; the answer's `refresh` = the open refreshes. */
/** Audit 2026-12-22 (finding 7): the Live Desk's own word on its minute (A1-Priv tools/strat/live-desk.mjs minuteTick). */
function deskOf(d) {
  if (!d || typeof d !== 'object') return null;
  const n = (x) => (Number.isFinite(x) ? x : null);
  return { ok: d.ok !== false, readFailed: d.readFailed === true, intentFailed: d.intentFailed === true, newestBar: n(d.newestBar), symbols: n(d.symbols), freshSymbols: n(d.freshSymbols) };
}

export async function postBeat(env, b, now = Date.now()) {
  if (!b || !HOSTS.includes(b.host)) return bad('host must be one of ' + HOSTS.join(', '));
  const jobs = Array.isArray(b.jobs) ? b.jobs.filter((j) => JOBS.includes(j) || j === 'live-desk').slice(0, 12) : [];
  const claude = claudeOf(b.claude), seen = seenOf(b.seen);
  const desk = deskOf(b.desk);
  const v = { jobs, ...(typeof b.version === 'string' ? { version: b.version.slice(0, 40) } : {}), ...(claude ? { claude } : {}), ...(Object.keys(seen).length ? { seen } : {}), ...(desk ? { desk } : {}) };
  await env.DB.prepare(UPSERT).bind('host:' + b.host, JSON.stringify(v), now).run();
  let issues = null;
  try { issues = await noteBeat(env, b.host, b.health, now); } catch (e) { console.warn('Helios issues (beat):', e.message); }
  try { await noteScan(env.DB, b.health && b.health.scan, now); } catch (e) { console.warn('Helios Scanner agent:', e.message); }
  const refresh = b.host === 'live' ? [] : await openRefreshes(env.DB, now).catch(() => []);
  return json({ ok: true, at: now, ...(refresh.length ? { refresh } : {}), ...(issues && (issues.opened.length || issues.resolved.length) ? { issues } : {}) });
}

const SCAN_GAP_MS = 15 * 60_000, words = (x, n) => String(x ?? '').replace(/[^\w .:|-]/g, '').slice(0, n);
/** Batch 16 HR7: the Scanner agent's report, from the scan's last result on the beat: its line on the Desk (written at most
 *  every 15 minutes), and a board task for each new setup a Trader could take. A beat that repeats a scan writes nothing new. */
export function scanBatch(scan) {
  if (!scan || !Number.isFinite(scan.at)) return null;
  if (scan.ok === false) return { agents: [{ id: 'scanner', status: 'failed', msg: 'The last scan failed: ' + String(scan.error || 'no reason given').slice(0, 200) }], tasks: [] };
  const i = scan.info, n = (x) => Math.max(0, Math.round(Number(x)) || 0);
  if (!i || typeof i !== 'object') return null;
  const tasks = (Array.isArray(i.lead) ? i.lead : []).slice(0, 3).filter((s) => s && /^s[0-9a-z]{4,16}$/.test(s.id) && /^[A-Z0-9.\-]{1,10}$/.test(s.symbol) && ['GO', 'WATCH'].includes(s.verdict))
    .map((s) => ({ id: 'scan:' + s.id, agent: 'scanner', kind: 'scan', source: 'self', status: 'done', created: scan.at, role: s.horizon === 'swing' ? 'swing' : 'day', link: s.id,
      subject: `${s.verdict}: ${s.symbol} ${s.dir === 'short' ? 'short' : 'long'}, ${words(s.name || s.setup, s.name ? 48 : 24).replace(/-/g, ' ')}`, result: 'Its stop is wide enough to pay for the trade. Handed to the Traders.' }));
  return { agents: [{ id: 'scanner', status: 'ok', gapMs: SCAN_GAP_MS, msg: `${n(i.tickers)} stocks, ${n(i.found)} setups today: ${n(i.go)} GO, ${n(i.watch)} WATCH${n(i.helios) ? `. ${n(i.helios)} setups are Helios's strategies` : ''}${i.learned ? '. It ' + String(i.learned).replace(/\s+/g, ' ').slice(0, 240) : ''}` }], tasks };
}
let scanSeen = 0;
async function noteScan(db, scan, now) {
  const b = scanBatch(scan);
  if (!b || scan.at === scanSeen || now - scan.at > 3_600_000) return;
  await db.batch(batchStatements(db, b, scan.at));
  scanSeen = scan.at; dropDeskCache();
}

/** A beat's Claude reading, checked: each window's share used (0 to 1) and reset time (ms), or null. */
export function claudeOf(c) {
  if (!c || typeof c !== 'object') return null;
  const win = (w) => (w && Number.isFinite(w.used) && w.used >= 0 && w.used <= 1.5 ? { used: Math.round(w.used * 1000) / 1000, resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt : null } : null);
  const out = { fiveHour: win(c.fiveHour), sevenDay: win(c.sevenDay), at: Number.isFinite(c.at) ? c.at : null };
  return out.fiveHour || out.sevenDay ? out : null;
}

/** POST /host/lease { host, job, ttl (s), release? } → { ok, granted, holder, until }. Taken when free, expired, or
 *  already this host's (renewed); one SQL statement, so two hosts asking together never both get it. */
export async function postLease(env, b, now = Date.now()) {
  if (!b || !LEASERS.includes(b.host)) return bad('host must be one of ' + LEASERS.join(', '));
  if (typeof b.job !== 'string' || !/^[a-z][a-z-]{1,23}$/.test(b.job)) return bad('job must be a short lowercase name');
  const k = 'lease:' + b.job;
  if (b.release === true) {
    await env.DB.prepare("DELETE FROM bot_meta WHERE k = ? AND json_extract(v, '$.host') = ?").bind(k, b.host).run();
    return json({ ok: true, granted: false, released: true });
  }
  const ttl = Number(b.ttl);
  if (!Number.isFinite(ttl) || ttl < 60 || ttl > 4 * 3600) return bad('ttl must be 60 to 14400 seconds');
  const until = now + ttl * 1000;
  await env.DB.prepare(UPSERT + " WHERE json_extract(bot_meta.v, '$.until') <= ? OR json_extract(bot_meta.v, '$.host') = ?")
    .bind(k, JSON.stringify({ host: b.host, until }), now, now, b.host).run();
  const row = await env.DB.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(k).first();
  const l = parse(row && row.v, {});
  return json({ ok: true, granted: l.host === b.host, holder: l.host || null, until: l.until || null });
}

/** POST /host/cutover { jobs }: the jobs that run on the VM (PC-only jobs are refused). */
export async function postCutover(env, b, now = Date.now()) {
  if (!b || !Array.isArray(b.jobs)) return bad('jobs must be a list');
  const wrong = b.jobs.filter((j) => !JOBS.includes(j) || PC_ONLY.includes(j));
  if (wrong.length) return bad('cannot move to the VM: ' + wrong.join(', '));
  const jobs = JOBS.filter((j) => b.jobs.includes(j));
  await env.DB.prepare(UPSERT).bind('hosts:cutover', JSON.stringify(jobs), now).run();
  return json({ ok: true, cutover: jobs });
}

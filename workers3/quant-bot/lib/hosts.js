// Where Neo Cortex's jobs run (Batch 7 F7): Tony's PC and the Oracle VM run the same tick (A1-Priv tools/strat/hosts.mjs);
// this file keeps their shared table in bot_meta (no new table):
//   host:<pc|vm|live>  { jobs, version }  at = the host's last beat (each host beats once a tick, every 5 minutes;
//                                          the Live Desk once a minute in session, F8)
//   lease:<job>        { host, until }    one runner per long job (a Scout run); taken atomically, released at the end
//   hosts:cutover      [job]              the jobs moved to the VM so far (one by one, F7)
// Usage (rulebook 22): a beat is one upsert; GET /host is one indexed range read; nothing polls.

export const HOSTS = ['pc', 'vm', 'live'];
export const JOBS = ['scan', 'replay', 'shadow', 'retest', 'tune', 'web', 'scout', 'study'];
const PC_ONLY = ['study'];
const UPSERT = 'INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at';
const json = (o, status = 200) => Response.json(o, { status });
const bad = (error) => json({ ok: false, error }, 400);
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

/** GET /host → { ok, cutover, beats: { pc: { at, jobs, version }, ... }, leases: { job: { host, until } } }. */
export async function getHosts(env, now = Date.now()) {
  const { results = [] } = await env.DB.prepare("SELECT k, v, at FROM bot_meta WHERE k >= 'host' AND k < 'hosu' OR k >= 'lease:' AND k < 'lease;'").all();
  const beats = {}, leases = {};
  let cutover = [];
  for (const r of results) {
    if (r.k === 'hosts:cutover') cutover = parse(r.v, []);
    else if (r.k.startsWith('host:')) beats[r.k.slice(5)] = { at: Number(r.at), ...parse(r.v, {}) };
    else if (r.k.startsWith('lease:')) { const l = parse(r.v, {}); if (l.until > now) leases[r.k.slice(6)] = l; }
  }
  return json({ ok: true, cutover: Array.isArray(cutover) ? cutover.filter((j) => JOBS.includes(j)) : [], beats, leases });
}

/** POST /host/beat { host, jobs?, version? }: the host is alive and runs `jobs`. */
export async function postBeat(env, b, now = Date.now()) {
  if (!b || !HOSTS.includes(b.host)) return bad('host must be one of ' + HOSTS.join(', '));
  const jobs = Array.isArray(b.jobs) ? b.jobs.filter((j) => JOBS.includes(j) || j === 'live-desk').slice(0, 12) : [];
  const v = { jobs, ...(typeof b.version === 'string' ? { version: b.version.slice(0, 40) } : {}) };
  await env.DB.prepare(UPSERT).bind('host:' + b.host, JSON.stringify(v), now).run();
  return json({ ok: true, at: now });
}

/** POST /host/lease { host, job, ttl (s), release? } → { ok, granted, holder, until }. Taken when free, expired, or
 *  already this host's (renewed); one SQL statement, so two hosts asking together never both get it. */
export async function postLease(env, b, now = Date.now()) {
  if (!b || !HOSTS.includes(b.host)) return bad('host must be one of ' + HOSTS.join(', '));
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

// The one refresh broker (Batch 16 HR4; A1-Priv docs/TradeHub/helios-refine-6.md; its rules are core/fresh.js). Every refresh
// Helios, Iris or a Scout wants passes here: the caps hold because only this file writes a row, and one SQL statement
// checks the cap and writes it. It starts nothing itself: whoever is told `start` does the work (a run on Tony's PC), or
// asks for it to be queued and the PC's next tick does it (hosts.js hands the open rows to its beat).
//   GET  /refresh                                { ok, on, day, sources: [{ id, name, what, cap, used, at, old, open, last }] }
//   POST /refresh { source, who, why, at?, queue?, force? }   { ok, state: fresh | running | start | queued | refused, why, id? }
//   POST /refresh/take { id }                    the PC takes a queued one → { ok, taken }
//   POST /refresh/done { id, ok, at?, note?, unused? }   unused: the copy was current after all (not counted)
// Usage: at most 17 rows a day, kept 30 days; the PC's beat reads the open ones with one indexed read.
import { SOURCES, SOURCE_IDS, decide, isOld } from '../core/fresh.js';
import { nyClock } from '../core/clock.js';
import { readSettings } from './state.js';
import { json } from './lab.js';

const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const clip = (s, n) => (typeof s === 'string' && s.trim() ? s.trim().replace(/\s+/g, ' ').slice(0, n) : null);
const time = (x, now) => (Number.isFinite(Number(x)) && Number(x) > 0 && Number(x) <= now + 60_000 ? Math.round(Number(x)) : null);
const COLS = 'id, source, who, why, state, asked, started, ended, data_at, note';
const KEEP = 30 * 86_400_000;

async function dayRows(db, now, source = null, all = false) {
  const q = `SELECT ${COLS} FROM refreshes WHERE day = ?${source ? ' AND source = ?' : ''}${all ? '' : " AND state != 'void'"} ORDER BY id DESC LIMIT 60`;
  const rows = (await db.prepare(q).bind(...(source ? [nyClock(now).date, source] : [nyClock(now).date])).all()).results || [];
  // One the PC never took (it was off) lapses with its lease and does not use the day's count.
  return rows.filter((r) => !lapsed(r, now));
}
const SILENT = 'It started and never reported back.';
const lapsed = (r, now) => r.state === 'queued' && !!SOURCES[r.source] && now - r.asked >= SOURCES[r.source].lease * 60_000;
/** 2027-01-02: what lapsed is written down as not run (`void`: not counted), and a run that never reported as failed, so the
 *  history never holds one that looks as if it were still waiting. Run on the PC's beat, which reads these rows anyway. */
async function closeLapsed(db, rows, now) {
  const over = rows.filter((r) => SOURCES[r.source] && now - (r.started || r.asked) >= SOURCES[r.source].lease * 60_000);
  for (const r of over) await db.prepare("UPDATE refreshes SET state = ?, ended = ?, note = ? WHERE id = ? AND state = ?")
    .bind(r.state === 'queued' ? 'void' : 'failed', now, r.state === 'queued' ? 'The PC did not take it in time.' : SILENT, r.id, r.state).run();
}

/** The rows the PC should work on or finish: queued, and running ones whose report may have landed. */
export async function openRefreshes(db, now = Date.now()) {
  const { results = [] } = await db.prepare(`SELECT ${COLS} FROM refreshes WHERE state IN ('queued', 'running') ORDER BY id LIMIT 20`).all();
  await closeLapsed(db, results, now);
  return results.filter((r) => SOURCES[r.source] && now - (r.started || r.asked) < SOURCES[r.source].lease * 60_000);
}

export async function postRefresh(env, b, now = Date.now()) {
  if (!b || !SOURCES[b.source]) return bad('source is one of ' + SOURCE_IDS.join(', '));
  const who = clip(b.who, 40), why = clip(b.why, 200);
  if (!who || !why) return bad('say who asks and why');
  const s = SOURCES[b.source], on = (await readSettings(env.DB)).settings.refresh.on !== false;
  const d = decide({ id: b.source, at: time(b.at, now), now, on, day: await dayRows(env.DB, now, b.source), force: b.force === true });
  if (d.state !== 'start') return json({ ok: true, source: b.source, ...d });
  const day = nyClock(now).date, state = b.queue === true ? 'queued' : 'running';
  const r = await env.DB.prepare("INSERT INTO refreshes (day, source, who, why, state, asked, started) SELECT ?, ?, ?, ?, ?, ?, ? "
    + "WHERE (SELECT COUNT(*) FROM refreshes WHERE day = ? AND source = ? AND state != 'void' AND NOT (state = 'queued' AND asked <= ?)) < ? "
    + "AND NOT EXISTS (SELECT 1 FROM refreshes WHERE day = ? AND source = ? AND state IN ('queued', 'running') AND COALESCE(started, asked) > ?)")
    .bind(day, b.source, who, why, state, now, state === 'running' ? now : null, day, b.source, now - s.lease * 60_000, s.cap, day, b.source, now - s.lease * 60_000).run();
  if (!r.meta.changes) return json({ ok: true, source: b.source, state: 'running', why: 'another refresh started at the same moment' });
  const id = Number(r.meta.last_row_id);
  if (id % 20 === 0) await env.DB.prepare('DELETE FROM refreshes WHERE asked < ?').bind(now - KEEP).run();
  return json({ ok: true, source: b.source, id, state: state === 'queued' ? 'queued' : 'start', why: d.why });
}

export async function takeRefresh(env, b, now = Date.now()) {
  if (!b || !Number.isInteger(b.id)) return bad('id is the refresh');
  if ((await readSettings(env.DB)).settings.refresh.on === false) {
    await env.DB.prepare("UPDATE refreshes SET state = 'void', ended = ?, note = 'switched off before it started' WHERE id = ? AND state = 'queued'").bind(now, b.id).run();
    return json({ ok: true, taken: false });
  }
  const r = await env.DB.prepare("UPDATE refreshes SET state = 'running', started = ? WHERE id = ? AND state = 'queued'").bind(now, b.id).run();
  return json({ ok: true, taken: r.meta.changes === 1 });
}

export async function doneRefresh(env, b, now = Date.now()) {
  if (!b || !Number.isInteger(b.id) || typeof b.ok !== 'boolean') return bad('id and ok (true or false)');
  const state = b.unused === true ? 'void' : b.ok ? 'done' : 'failed';
  const r = await env.DB.prepare("UPDATE refreshes SET state = ?, ended = ?, data_at = ?, note = ? WHERE id = ? AND (state IN ('queued', 'running') OR (state = 'failed' AND note = ?))")   // a report after its lease still counts
    .bind(state, now, time(b.at, now), clip(b.note, 300), b.id, SILENT).run();
  return json({ ok: true, changed: r.meta.changes === 1 });
}

/** GET /refresh: every source's newest known copy (what the hosts last saw, or a refresh brought) and the day's count. */
export async function getRefresh(env, now = Date.now()) {
  const [cfg, rows, hosts] = await Promise.all([readSettings(env.DB), dayRows(env.DB, now, null, true),
    env.DB.prepare("SELECT json_extract(v, '$.seen') AS seen FROM bot_meta WHERE k IN ('host:pc', 'host:vm')").all()]);
  const seen = {};
  for (const h of hosts.results || []) for (const [k, v] of Object.entries(seenOf(JSON.parse(h.seen || 'null')))) seen[k] = Math.max(seen[k] || 0, v);
  return json({ ok: true, on: cfg.settings.refresh.on !== false, day: nyClock(now).date, sources: SOURCE_IDS.map((id) => {
    const s = SOURCES[id], mine = rows.filter((r) => r.source === id), at = Math.max(seen[id] || 0, ...mine.map((r) => r.data_at || 0)) || null;
    const going = mine.find((r) => ['queued', 'running'].includes(r.state) && now - (r.started || r.asked) < s.lease * 60_000) || null;
    return { id, name: s.name, what: s.what, cap: s.cap, used: mine.filter((r) => r.state !== 'void').length, at, old: at ? isOld(id, at, now) : null, open: going, last: mine[0] || null };
  }) });
}

/** A beat's `seen` ({ source: the time of its newest copy }), checked. */
export function seenOf(x) {
  const out = {};
  if (x && typeof x === 'object') for (const id of SOURCE_IDS) if (Number.isFinite(x[id]) && x[id] > 0) out[id] = Math.round(x[id]);
  return out;
}

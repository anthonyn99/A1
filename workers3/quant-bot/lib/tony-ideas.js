// Tony's ideas for the Scouts (Batch 16 HR3, A1-Priv docs/TradeHub/helios-refine-6.md; rules in core/tony-ideas.js). An idea is a
// research_requests row of kind 'idea': a Scout's run claims it, and only that run's end settles it (done with what the test
// found, or back in the queue). "Research now" (kind 'run') settles the same way, so a run that failed is not a lost press.
//   POST /desk/idea { text, role? }      queued for a desk's Scout (none = read from the words) and a Board task tagged tony
//   GET  /desk/ideas?limit               Tony's ideas, newest first, each with its whole path and its strategies' stage now
//   POST /desk/idea/set { id, action }   withdraw (while it waits) | again (any finished or withdrawn one, from the start)
//   GET  /research/request               the open "Research now" and the open ideas (the PC's tick)
//   POST /research/claim { id | ids, run_id }
import { json } from './lab.js';
import { scoutOf, deskChanged } from './desk.js';
import { ROLES } from '../core/roles.js';
import { IDEA_MIN, IDEA_MAX, IDEA_TRIES, readDesk, settleIdea, notTheIdea, nextLook } from '../core/tony-ideas.js';

const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
/** A claim this old belongs to a run that died without saying so (a run ends within 40 minutes). */
export const CLAIM_MS = 3 * 3_600_000;
const OPEN = 'done_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?)';

export async function postIdea(env, b, now = Date.now()) {
  const raw = b && typeof b.text === 'string' ? b.text.trim() : '';
  if (raw.length < IDEA_MIN || raw.length > IDEA_MAX) return bad(`an idea is ${IDEA_MIN} to ${IDEA_MAX} characters`);
  if (b.role != null && !ROLES.includes(b.role)) return bad(`the desk is one of ${ROLES.join(', ')}`);
  const read = b.role ? { desk: b.role, sure: true, why: 'You picked this desk.' } : readDesk(raw);
  const role = read.desk, picked = b.role ? 'tony' : read.sure ? 'words' : 'open';
  const dup = await env.DB.prepare("SELECT id, role FROM research_requests WHERE kind = 'idea' AND done_at IS NULL AND note = ?").bind(raw).first();
  if (dup) return json({ ok: true, id: dup.id, role: dup.role || role, already: true });
  const r = await env.DB.prepare("INSERT INTO research_requests (at, note, kind, role, picked, path) VALUES (?, ?, 'idea', ?, ?, ?)").bind(now, raw, role, picked, JSON.stringify({ words: read.why })).run();
  const id = Number(r.meta && (r.meta.last_row_id ?? r.meta.lastInsertRowid));
  await env.DB.prepare("INSERT INTO desk_tasks (id, agent, kind, subject, source, status, created, role) VALUES (?, ?, 'idea', ?, 'tony', 'queued', ?, ?) ON CONFLICT(id) DO NOTHING")
    .bind('idea:' + id, scoutOf(role), raw.slice(0, 200), now, role).run();
  deskChanged();
  return json({ ok: true, id, role, picked, why: read.why, next: nextLook(role, now) });
}

/** The open ideas as the runner takes them, oldest first. */
const openIdea = (r) => { const p = parse(r.path) || {}; return { id: r.id, at: r.at, text: r.note, role: r.role || 'day', picked: r.picked || 'words', tries: r.tries || 0, note: p.note || null }; };
export async function getRequest(env, now = Date.now()) {
  const { results } = await env.DB.prepare(`SELECT * FROM research_requests WHERE ${OPEN} ORDER BY at LIMIT 40`).bind(now - CLAIM_MS).all();
  const rows = results || [];
  return json({ ok: true, request: rows.find((r) => r.kind !== 'idea') || null, ideas: rows.filter((r) => r.kind === 'idea').slice(0, 12).map(openIdea) });
}

/** A run takes a request (`id` → claimed: true | false) or ideas (`ids` → claimed: [the ones it got]). */
export async function claimRequest(env, b, now = Date.now()) {
  const many = b && Array.isArray(b.ids), ids = many ? b.ids.slice(0, 6) : [b && b.id];
  if (!ids.length || !ids.every(Number.isInteger)) return bad('claim needs the request id');
  const run = String((b && b.run_id) || ''), got = [];
  for (const id of ids) {
    const r = await env.DB.prepare(`UPDATE research_requests SET claimed_at = ?, run_id = ? WHERE id = ? AND ${OPEN}`).bind(now, run, id, now - CLAIM_MS).run();
    if ((r.meta && r.meta.changes) === 1) got.push(id);
  }
  if (many && got.length) {
    await env.DB.batch(got.map((id) => env.DB.prepare("UPDATE desk_tasks SET status = 'running', link = ?, result = NULL WHERE id = ?").bind(run, 'idea:' + id)));
    deskChanged();
  }
  return json({ ok: true, claimed: many ? got : got.length === 1 });
}

/** A "Research now" whose run ended → { done, outcome, tries }. A failure runs again (three tries; a spent day's budget ends it). */
export function settleNow(row, rec) {
  if (rec.outcome !== 'failed') return { done: true, outcome: rec.outcome, tries: row.tries || 0 };
  if (/already ran \d+ times today/i.test(String(rec.summary || ''))) return { done: true, outcome: 'failed', tries: row.tries || 0 };
  const held = !!(rec.usage && (rec.usage.limited || rec.usage.resume_at)), tries = (row.tries || 0) + (held ? 0 : 1);
  return { done: tries >= IDEA_TRIES, outcome: tries >= IDEA_TRIES ? 'failed' : null, tries };
}

/** A run ended (POST /lab/runs): what it took is settled. A run posted twice finds nothing left to settle. */
export async function settleRun(env, rec, now = Date.now()) {
  if (!rec || rec.outcome === 'running') return [];
  const { results } = await env.DB.prepare('SELECT * FROM research_requests WHERE run_id = ? AND claimed_at IS NOT NULL AND done_at IS NULL').bind(rec.id).all();
  const out = [], st = [];
  for (const r of results || []) {
    const s = r.kind === 'idea' ? settleIdea({ ...r, path: parse(r.path) }, rec) : settleNow(r, rec);
    out.push({ id: r.id, kind: r.kind, ...s });
    st.push(env.DB.prepare('UPDATE research_requests SET claimed_at = ?, done_at = ?, outcome = ?, tries = ?, role = ?, path = ? WHERE id = ?')
      .bind(s.done ? r.claimed_at : null, s.done ? now : null, s.outcome, s.tries, s.role ?? r.role ?? null, s.path ? JSON.stringify(s.path) : r.path ?? null, r.id));
    if (r.kind === 'idea') st.push(env.DB.prepare('UPDATE desk_tasks SET status = ?, result = ?, finished = ?, role = ?, agent = ?, link = ? WHERE id = ?')
      .bind(s.status, s.result, s.done ? now : null, s.role, scoutOf(s.role), rec.id, 'idea:' + r.id));
  }
  if (st.length) { await env.DB.batch(st); deskChanged(); }
  return out;
}

export async function getIdeas(env, url, now = Date.now()) {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 10, 1), 50);
  const { results } = await env.DB.prepare("SELECT * FROM research_requests WHERE kind = 'idea' ORDER BY at DESC, id DESC LIMIT ?").bind(limit).all();
  const rows = (results || []).map((r) => ({ r, path: parse(r.path) || {} }));
  const ids = [...new Set(rows.flatMap((x) => (x.path.results || []).map((s) => s.id)))].slice(0, 80);
  const now2 = new Map();
  if (ids.length) {   // where each strategy is today: its stage and why, and its shadow record so far
    const q = await env.DB.prepare(`SELECT s.id, s.version, s.stage, l.why, o.trades, o.pnl, o.days FROM strategies s LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version
      LEFT JOIN shadow_open o ON o.id = s.id AND o.version = s.version WHERE s.id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    for (const s of q.results || []) now2.set(s.id + ':' + s.version, { stage: s.stage, why: s.why || null, shadow: s.trades == null ? null : { trades: s.trades, pnl: s.pnl, days: s.days } });
  }
  return json({ ok: true, at: now, ideas: rows.map(({ r, path }) => {
    const waiting = !r.done_at && !(r.claimed_at && r.claimed_at >= now - CLAIM_MS);
    return { id: r.id, at: r.at, text: r.note, role: r.role || 'day', picked: r.picked || 'words', tries: r.tries || 0, done: r.done_at || null, run: r.run_id || null,
      status: r.done_at ? r.outcome || 'done' : waiting ? 'queued' : 'running', next: waiting ? nextLook(r.role || 'day', now) : null,
      path: { ...path, results: (path.results || []).map((s) => ({ ...s, now: now2.get(s.id + ':' + s.version) || null })) } };
  }) });
}

export async function setIdea(env, b, now = Date.now()) {
  const id = b && b.id, action = b && b.action;
  if (!Number.isInteger(id)) return bad('name the idea by its id');
  if (!['withdraw', 'again'].includes(action)) return bad('action is withdraw or again');
  const r = await env.DB.prepare("SELECT * FROM research_requests WHERE id = ? AND kind = 'idea'").bind(id).first();
  if (!r) return bad('no such idea', 404);
  if (action === 'withdraw') {
    const u = await env.DB.prepare(`UPDATE research_requests SET done_at = ?, outcome = 'withdrawn' WHERE id = ? AND ${OPEN}`).bind(now, id, now - CLAIM_MS).run();
    if ((u.meta && u.meta.changes) !== 1) return bad(r.done_at ? 'that idea is already finished' : 'a Scout is testing it now', 409);
    // `finished` stays empty: the alert "your idea was tested" reads it.
    await env.DB.prepare("UPDATE desk_tasks SET status = 'done', result = 'Withdrawn by you before it was tested', finished = NULL WHERE id = ?").bind('idea:' + id).run();
  } else {
    if (!r.done_at) return bad('that idea is still waiting for its Scout', 409);
    const words = (parse(r.path) || {}).words || null;
    await env.DB.prepare('UPDATE research_requests SET done_at = NULL, claimed_at = NULL, outcome = NULL, tries = 0, at = ?, path = ? WHERE id = ?').bind(now, JSON.stringify({ words }), id).run();
    await env.DB.prepare("INSERT INTO desk_tasks (id, agent, kind, subject, source, status, created, role) VALUES (?, ?, 'idea', ?, 'tony', 'queued', ?, ?) ON CONFLICT(id) DO UPDATE SET status = 'queued', result = NULL, finished = NULL, link = NULL, created = excluded.created")
      .bind('idea:' + id, scoutOf(r.role || 'day'), String(r.note || '').slice(0, 200), now, r.role || 'day').run();
  }
  deskChanged();
  return json({ ok: true, id, action, role: r.role || 'day', next: action === 'again' ? nextLook(r.role || 'day', now) : null });
}

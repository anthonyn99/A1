// TradeHub's automatic catalyst debriefs (Batch 17): which card is debriefed when, with what prompt and units.
// TradeHub works it out (A1 Shared/catdebrief.js `plan`) and sends it when it changed; Orca on Tony's PC reads it
// (ORCA app/deliberation/debriefs.py) and starts each one. Behind the Orca key, since earnings dates say what is on
// the watchlist. One meta row, `debrief-plan`, whose `at` is the version: it moves only when the plan does.
//
//   GET  /debrief/plan[?have=<at>]   { ok, at, items }, or { ok, at, same: true } when `have` is the current one
//   POST /debrief/plan { items }     { ok, changed }   one write, none when nothing changed
import { fail, json } from './http.js';

const KEY = 'debrief-plan';
export const PLAN_MAX = 400;                 // cards
export const PLAN_BYTES = 900_000;
const TAG = /^\d{4}-\d{2}-\d{2}_[a-z0-9.]{1,180}$/;
const UNIT = /^[a-z0-9][a-z0-9@-]{0,47}$/;

/** The items worth keeping, in the order they come due. Throws on a malformed one: half a plan would drop debriefs. */
export function cleanPlan(items) {
  if (!Array.isArray(items)) throw fail(400, 'items is needed');
  if (items.length > PLAN_MAX) throw fail(413, `a plan may hold at most ${PLAN_MAX} debriefs`);
  const seen = new Set();
  return items.map((x) => {
    if (!x || !TAG.test(x.tag || '') || seen.has(x.tag)) throw fail(400, 'every debrief needs its own tag');
    seen.add(x.tag);
    if (!Number.isFinite(x.dueAt) || x.dueAt <= 0) throw fail(400, 'dueAt must be a time in ms');
    const prompt = String(x.prompt || '').trim();
    if (!prompt) throw fail(400, 'every debrief needs a prompt');
    const units = (Array.isArray(x.units) ? x.units : []).filter((u) => typeof u === 'string' && UNIT.test(u)).slice(0, 12);
    return { tag: x.tag, title: String(x.title || '').slice(0, 200), dueAt: Math.round(x.dueAt), prompt: prompt.slice(0, 40_000), units };
  }).sort((a, b) => a.dueAt - b.dueAt || (a.tag < b.tag ? -1 : 1));
}

export async function getPlan(env, url) {
  const row = await env.DB.prepare("SELECT v, at FROM meta WHERE k = 'debrief-plan'").first();
  if (!row) return json({ ok: true, at: 0, items: [] });
  if (url.searchParams.get('have') === String(row.at)) return json({ ok: true, at: row.at, same: true });
  let items = [];
  try { items = JSON.parse(row.v); } catch (e) {}
  return json({ ok: true, at: row.at, items });
}

export async function putPlan(env, req, now = Date.now()) {
  let body;
  try { body = await req.json(); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  const v = JSON.stringify(cleanPlan(body && body.items));
  if (v.length > PLAN_BYTES) throw fail(413, `a plan may be at most ${PLAN_BYTES} bytes`);
  const row = await env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at '
    + 'WHERE meta.v <> excluded.v RETURNING at').bind(KEY, v, now).first();
  return json({ ok: true, changed: !!row });
}

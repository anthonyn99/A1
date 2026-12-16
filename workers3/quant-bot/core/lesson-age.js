// COPY of A1-Priv TradeHub/core/lesson-age.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Batch 12 AQ10 (docs/TradeHub/helios-alle-quant.md): lesson hygiene, from the open Vibe-Trading agent's memory rules
// (MIT): recalled memory is labeled as memory, not evidence, and a fact nobody has seen again goes stale.
//
// A lesson's "last confirmed" is the latest of: its own update (the Study job or Tony wrote it again) and the last
// update of a strategy built from it that is still alive (shadow, paper or active). No new write: both are already
// stored. A lesson not confirmed for LESSON_STALE_DAYS leaves the Scouts' context (knowledge.json, mistakes.json, the
// knowledge pack) but stays in Brain, marked stale; a principle never does (isPrinciple below). Shared by the bot (lib/knowledge.js) and the PC (tools/strat).
export const LESSON_STALE_DAYS = 90;
export const MEMORY_LABEL = 'memory, not evidence';
const DAY = 86_400_000;
const ALIVE = new Set(['shadow', 'paper', 'active']);

/** A lesson's last-confirmed time: max(its own updated, the updated of each alive strategy citing it). */
export function confirmedOf(lesson, strategies = []) {
  let t = Number(lesson && (lesson.updated ?? lesson.at)) || 0;
  for (const s of strategies || []) if (s && ALIVE.has(s.stage) && Number(s.updated) > t) t = Number(s.updated);
  return t || null;
}

/** Is a lesson confirmed at `confirmed` stale at `now`? (No date at all is stale.) */
export function isStale(confirmed, now = Date.now(), days = LESSON_STALE_DAYS) {
  return !(confirmed > 0) || now - confirmed > days * DAY;
}

/** A principle (2026-12-16): a durable trading truth from Tony's Content (risk, patience, discipline, how markets work),
 *  tagged `principle`. It guides how the Scouts choose and design; no strategy has to cite it, so it never goes stale. */
export const PRINCIPLE = 'principle';
/** Is a lesson (its tags a list, or the stored comma text) a principle? */
export function isPrinciple(lesson) {
  const t = lesson && lesson.tags;
  return (Array.isArray(t) ? t : String(t || '').split(',')).includes(PRINCIPLE);
}

/** Only the lessons still fresh at `now` → { fresh, stale: how many were left out }. `at(x)` gives each one's confirmed time. */
export function freshOnly(items, now = Date.now(), at = (x) => x.confirmed) {
  const fresh = (items || []).filter((x) => !isStale(at(x), now));
  return { fresh, stale: (items || []).length - fresh.length };
}

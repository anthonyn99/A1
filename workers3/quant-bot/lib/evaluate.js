// 2026-12-31: the size and the entry check are core/entry-check.js, shared with the Scanner's cards.
export { checkCandidate, splitShares } from '../core/entry-check.js';

const SHARD = 10;
// Batch 7 F8: the pure live signal (candidate, exits, trails, freshness) moved to core/live-signal.js, shared with the
// Live Desk on the Oracle VM; re-exported here so every caller keeps its import.
export { DAILY_BAND, exitDue, usesDaySetup, htfOf, candidate, riskPctOf, trailFor, exitReason, scaleFor } from '../core/live-signal.js';

/** Symbols in shards of ten, held positions first (their exits must never fall past the tick's 4-shard cap). */
export function shardsFor(strategies, held = []) {
  const own = [...new Set(held.map(({ sym }) => sym))].sort();
  const symbols = [...new Set([...own, ...[...new Set(strategies.flatMap(({ spec }) => spec.universe.symbols))].sort()])];
  const out = [];
  for (let i = 0; i < symbols.length; i += SHARD) out.push(symbols.slice(i, i + SHARD));
  return out;
}

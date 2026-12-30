import { checkEntry, riskPct, size, LIMITS, floorFraction } from '../core/risk-book.js';
import { scaleShares } from '../core/size-learn.js';

const SHARD = 10;
// Batch 7 F8: the pure live signal (candidate, exits, trails, freshness) moved to core/live-signal.js, shared with the
// Live Desk on the Oracle VM; re-exported here so every caller keeps its import.
export { DAILY_BAND, usesDaySetup, htfOf, candidate, riskPctOf, trailFor, exitReason, scaleFor } from '../core/live-signal.js';

/** Symbols in shards of ten, held positions first (their exits must never fall past the tick's 4-shard cap). */
export function shardsFor(strategies, held = []) {
  const own = [...new Set(held.map(({ sym }) => sym))].sort();
  const symbols = [...new Set([...own, ...[...new Set(strategies.flatMap(({ spec }) => spec.universe.symbols))].sort()])];
  const out = [];
  for (let i = 0; i < symbols.length; i += SHARD) out.push(symbols.slice(i, i + SHARD));
  return out;
}

export function checkCandidate(p, exposure, limits = LIMITS, { session, earningsSoon = false, fractional = false } = {}) {
  const count = exposure.positions.filter((pos) => pos.strategy === p.strategy).length;
  if (count >= p.maxPositions) return { ok: false, why: 'Strategy position cap of ' + p.maxPositions };
  const riskPctOverride = Number.isFinite(p.riskPct) ? p.riskPct : null;
  // D8b: after a losing streak the review set a size factor under 1 (core/size-learn.js): fewer shares, never under one.
  // 2026-12-22 `fractional` (lib/orders.js decides it: a Day or Scalp long on a fractionable stock, in the regular
  // session, that whole shares cannot size): the same risk in thousandths of a share; the size factor still applies.
  // 2026-12-30 `oneShare` (the Invest lane, lib/scanner.js): one share where the risk band gives none. Never for Live (mock).
  const oneShare = p.oneShare === true && p.step == null;
  const sized = size({ ...p, riskPctOverride, fractional, oneShare }, exposure, limits);
  const qty = fractional ? +floorFraction(sized.shares * (Number.isFinite(p.sizeX) && p.sizeX < 1 ? p.sizeX : 1)).toFixed(3)
    : splitShares(scaleShares(sized.shares, p.sizeX), p, limits);
  const result = checkEntry({ ...p, sym: p.symbol, qty, fractional, oneShare }, exposure, limits, {
    nyMinutes: session.minutes, half: session.half, window: p.window, flattenBy: p.flattenBy, earningsSoon, liquidity: p.liquidity || null,
  });
  // 2026-12-01: AMZN was journaled "not a whole number of shares" when the stop was wider than the risk allows.
  if (!result.ok && !fractional && qty < 1 && sized.capped.length) return { ok: false, qty, why: underOneShare(p, sized, riskPctOverride, limits), underOne: true };
  return { ...result, qty, ...(fractional ? { fractional: true } : {}) };
}

/** Batch 16 HR1: a candidate with `split` (the Scanner's day lanes, lib/scanner.js DAY_SPLIT) takes at most that fraction of
 *  its style's share of the money, so one trade cannot use all of it. Only ever shrinks, never under one share. */
export function splitShares(shares, p, limits = LIMITS) {
  const part = limits.styleShare?.[p.style];
  if (!(p.split > 1) || !(part > 0) || !(shares > 1)) return shares;
  return Math.min(shares, Math.max(1, Math.floor(part * limits.maxDeployed / p.split / p.price)));
}

function underOneShare(p, sized, riskPctOverride, limits) {
  const why = sized.capped[0];
  if (why !== 'under one share at this risk') return why === 'no valid stop' ? why : 'under one share: ' + why;
  const pct = riskPctOverride != null ? Math.min(Math.max(riskPctOverride, limits.riskMinPct), limits.riskMaxPct) : riskPct(p.conviction, limits);
  return `under one share: the stop is $${Math.abs(p.price - p.stop).toFixed(2)} away and ${+pct.toFixed(2)}% of the $${limits.book} book risks $${(limits.book * pct / 100).toFixed(2)}`;
}


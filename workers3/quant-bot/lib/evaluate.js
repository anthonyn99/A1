import { nyClock } from '../core/clock.js';
import { RULE_DAY_SETUPS as DAY_SETUPS } from '../core/detect-day.js';
import { evalLast, warmupOf } from '../core/live-eval.js';
import { entryPrices } from '../core/pilot.js';
import { liquidityOf } from '../core/costs.js';
import { checkEntry, flattenDue, riskPct, size, LIMITS } from '../core/risk-book.js';
import { isStop, isTarget, isTime, riskValueOf, ruleText, rulesOf, timeframesOf } from '../core/strategy.js';
import { isIntraday } from '../core/timeframes.js';
import { styleOf } from '../core/scalp.js';
import { scaleShares } from '../core/size-learn.js';
import { leaderOf } from '../core/leader.js';
import { evalRule, series } from '../core/strategy-rules.js';
import { isFresh, withVolume } from './market.js';
import { atr } from '../core/indicators.js';
import { replayTrail, extremes, minMove } from '../core/trail.js';

const SHARD = 10;
// Batch 7 F8: the pure live signal (candidate, exits, trails, freshness) moved to core/live-signal.js, shared with the
// Live Desk on the Oracle VM; re-exported here so every caller keeps its import.
export { DAILY_BAND, usesDaySetup, htfOf, candidate, riskPctOf, trailFor, exitReason } from '../core/live-signal.js';

/** Symbols in shards of ten, held positions first (their exits must never fall past the tick's 4-shard cap). */
export function shardsFor(strategies, held = []) {
  const own = [...new Set(held.map(({ sym }) => sym))].sort();
  const symbols = [...new Set([...own, ...[...new Set(strategies.flatMap(({ spec }) => spec.universe.symbols))].sort()])];
  const out = [];
  for (let i = 0; i < symbols.length; i += SHARD) out.push(symbols.slice(i, i + SHARD));
  return out;
}

export function checkCandidate(p, exposure, limits = LIMITS, { session, earningsSoon = false } = {}) {
  const count = exposure.positions.filter((pos) => pos.strategy === p.strategy).length;
  if (count >= p.maxPositions) return { ok: false, why: 'Strategy position cap of ' + p.maxPositions };
  const riskPctOverride = Number.isFinite(p.riskPct) ? p.riskPct : null;
  // D8b: after a losing streak the review set a size factor under 1 (core/size-learn.js): fewer shares, never under one.
  const sized = size({ ...p, riskPctOverride }, exposure, limits), qty = scaleShares(sized.shares, p.sizeX);
  const result = checkEntry({ ...p, sym: p.symbol, qty }, exposure, limits, {
    nyMinutes: session.minutes, half: session.half, window: p.window, flattenBy: p.flattenBy, earningsSoon, liquidity: p.liquidity || null,
  });
  // 2026-12-01: AMZN was journaled "not a whole number of shares" when the stop was wider than the risk allows.
  if (!result.ok && qty < 1 && sized.capped.length) return { ok: false, qty, why: underOneShare(p, sized, riskPctOverride, limits) };
  return { ...result, qty };
}

function underOneShare(p, sized, riskPctOverride, limits) {
  const why = sized.capped[0];
  if (why !== 'under one share at this risk') return why === 'no valid stop' ? why : 'under one share: ' + why;
  const pct = riskPctOverride != null ? Math.min(Math.max(riskPctOverride, limits.riskMinPct), limits.riskMaxPct) : riskPct(p.conviction, limits);
  return `under one share: the stop is $${Math.abs(p.price - p.stop).toFixed(2)} away and ${+pct.toFixed(2)}% of the $${limits.book} book risks $${(limits.book * pct / 100).toFixed(2)}`;
}


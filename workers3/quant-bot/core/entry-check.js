// COPY of A1-Priv TradeHub/core/entry-check.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: an entry's size and whether it may go out, against Helios's risk book (2026-12-31; it was quant-bot's
// lib/evaluate.js). Pure. The bot runs it on every entry and the Scanner runs it for the size on its cards
// (core/scan-size.js), so a card shows what Helios would trade under Tony's own limits, by the same code.
import { checkEntry, riskPct, size, LIMITS, floorFraction } from './risk-book.js';
import { scaleShares } from './size-learn.js';

/** One day trade of the Scanner's takes at most a third of the Day share (one share always allowed): over a year replayed
 *  the drawdown fell from $511 to $249, and held back from $292 to $111 (docs/TradeHub/helios-refine-6.md §5). */
export const DAY_SPLIT = 3;

/** Every check a new Scanner entry passes before Helios takes it: { ok, why, qty, ... } (the bot and the Scanner page share it). */
export function checkCandidate(p, exposure, limits = LIMITS, { session, earningsSoon = false, fractional = false } = {}) {
  const count = exposure.positions.filter((pos) => pos.strategy === p.strategy).length;
  if (count >= p.maxPositions) return { ok: false, why: 'Strategy position cap of ' + p.maxPositions };
  const riskPctOverride = Number.isFinite(p.riskPct) ? p.riskPct : null;
  // D8b: after a losing streak the review set a size factor under 1 (core/size-learn.js): fewer shares, never under one.
  // 2026-12-22 `fractional` (lib/orders.js decides it: a Day or Scalp long on a fractionable stock, in the regular
  // session, that whole shares cannot size): the same risk in thousandths of a share; the size factor still applies.
  // 2026-12-30 `oneShare` (the Invest lane, lib/scanner.js): one share where the risk band gives none. Never for Live.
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

/** Batch 16 HR1: a candidate with `split` (the Scanner's day lanes, DAY_SPLIT) takes at most that fraction of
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

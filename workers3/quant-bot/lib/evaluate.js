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
/** How far past the signal close a daily entry's limit may fill (1%: matches the backtest's next-open fill on most gaps). */
export const DAILY_BAND = 0.01;
const r2 = (value) => Math.round(value * 100) / 100;
const leaves = (block) => (block?.all || block?.any) ? [...(block.all || []), ...(block.any || [])].flatMap(leaves) : block ? [block] : [];

/** Symbols in shards of ten, held positions first (their exits must never fall past the tick's 4-shard cap). */
export function shardsFor(strategies, held = []) {
  const own = [...new Set(held.map(({ sym }) => sym))].sort();
  const symbols = [...new Set([...own, ...[...new Set(strategies.flatMap(({ spec }) => spec.universe.symbols))].sort()])];
  const out = [];
  for (let i = 0; i < symbols.length; i += SHARD) out.push(symbols.slice(i, i + SHARD));
  return out;
}

export const usesDaySetup = (spec) => spec.timeframe === '5m' && rulesOf(spec).some((r) => DAY_SETUPS.includes(r.setup));

function explain(context, spec, bar, session) {
  const i = context.bars.length - 1;
  const trueRules = leaves(spec.entry).filter((r) => evalRule(context, r, spec.side)[i]).map((r) => {
    if (r.setup === 'orb') {
      const range = context.bars.filter((b) => {
        const { date, minutes } = nyClock(b.t);
        return date === session.date && minutes < session.openMin + 15;
      });
      if (range.length) {
        const short = spec.side === 'short';
        const edge = (short ? Math.min(...range.map((b) => b.l)) : Math.max(...range.map((b) => b.h))).toFixed(2);
        return 'opening range ' + (short ? 'low ' : 'high ') + edge + (bar.closedRvol == null ? '' : ' on ' + bar.closedRvol.toFixed(2) + '× volume');
      }
    }
    const value = r.ind && series(context, r.ind, r.args)[i];
    return ruleText(r) + (Number.isFinite(value) ? ' (observed ' + r2(value) + ')' : '');
  });
  return (trueRules.length ? trueRules.join(', ') + ' at ' : 'Entry conditions met at ') + '$' + bar.c.toFixed(2);
}

/** The higher timeframes a spec's rules read, from the shard's bars (Batch 5 D6): { tf: Bar[] }, null when none. */
export function htfOf(spec, sym, data) {
  const tfs = timeframesOf(spec);
  return tfs.length ? Object.fromEntries(tfs.map((x) => [x, data.bars?.[x]?.[sym] || []])) : null;
}

/** Evaluation is pure. The coordinator owns broker access and reconciles caps before acting. */
export function candidate(row, sym, data, { now, session }) {
  const { spec } = row;
  const tf = spec.timeframe;
  const raw = data.bars?.[tf]?.[sym] || [];
  const last = raw.at(-1);
  if (!isFresh(last, tf, now, session)) return { skip: 'No fresh closed ' + tf + ' bar', barTime: last?.t ?? null };
  const dayVolume = usesDaySetup(spec);
  const previous = data.volume?.[sym];
  const bars = dayVolume && previous ? withVolume(raw, session.date, previous) : raw;
  const bar = bars.at(-1);
  if (dayVolume && bar.closedRvol == null) return { skip: 'No same-minute volume baseline', barTime: bar.t };
  const need = warmupOf(spec, { dayVolume });
  if (bars.length < need) return { skip: 'Needs ' + (Number.isFinite(need) ? need : 'unbounded') + ' bars for this strategy', barTime: bar.t };
  const daily = data.bars?.['1d']?.[sym];
  const bench = data.bars?.[tf]?.SPY;
  const lead = leaderOf(spec) ? data.bars?.[tf]?.[leaderOf(spec)] || [] : null;   // D6: the leader, same timeframe
  const result = evalLast(spec, bars, { dayVolume, side: spec.side, daily, bench, htf: htfOf(spec, sym, data), lead, withContext: true });
  if (!result.fire) return null;
  const context = result.context, exits = spec.exit.any;
  const stopX = exits.find(isStop), targetX = exits.find(isTarget);
  const plan = entryPrices(context, context.bars.length - 1, spec.side, { stopX, targetX, entry: spec.entry });
  if (!(plan.stop > 0)) return { skip: 'The rule fired, but the stop price is unavailable', barTime: bar.t };
  const stop = r2(plan.stop), target = plan.target == null ? null : r2(plan.target);
  // Tony 2026-12-04: the backtest fills a daily signal at the next OPEN, but a limit at the signal close never fills on a
  // gap up (NET). A daily entry's limit sits DAILY_BAND past the close; size and R read this price, so the risk stays
  // inside the budget at the worst fill. Not when the band would reach a target.
  const sgn = spec.side === 'short' ? -1 : 1, banded = r2(plan.price * (1 + sgn * (isIntraday(tf) ? 0 : DAILY_BAND)));
  const price = target != null && sgn * (target - banded) < 0.01 ? r2(plan.price) : banded;
  const why = explain(context, spec, bar, session) + ', stop $' + stop.toFixed(2) +
    (target == null ? '' : ', target 
  return { symbol: sym, strategy: row.id, version: row.version, stage: row.stage, side: spec.side, style: styleOf(spec),
    price, stop, target, why, thesis: spec.thesis || null, barTime: bar.t, window: spec.window, flattenBy: spec.flattenBy,
    maxPositions: spec.maxPositions, riskPct: riskPctOf(spec, row.conviction), ...(row.sizeX < 1 ? { sizeX: row.sizeX } : {}),
    // Skills Q7: the stock's liquidity from its daily bars, so risk-book refuses a stop inside the estimated spread.
    liquidity: liquidityOf(daily) };
}

/** The % of the book this trade risks (N5): a conviction sizing reads the strategy's measured conviction inside the
 *  spec's own band; risk-book.size then keeps it inside Tony's band and every cap. */
export function riskPctOf(spec, conviction) {
  const sizing = spec.sizing || {};
  if (sizing.kind !== 'conviction' && sizing.kind !== 'fixedRisk') return null;
  const value = riskValueOf({ ...sizing, conviction: Number.isFinite(conviction) ? conviction : 0 });
  return Number.isFinite(value) ? value : null;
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

/** D5: where a held position's stop should be now → { stop, why } or null. The trail is replayed over the bars since the
 *  entry bar exactly as the backtest moves it (core/trail.js), from the stop the order opened with (stop0); a move under
 *  max(a cent, 0.1 ATR) is not worth a broker replace. position = { side, entry, stop, stop0, opened }. */
export function trailFor(position, spec, bars, { now, session } = {}) {
  const trail = spec && spec.exit && spec.exit.trail;
  if (!Array.isArray(trail) || !trail.length || !(position.entry > 0) || !(position.stop > 0)) return null;
  const raw = bars || [], last = raw.at(-1);
  if (!isFresh(last, spec.timeframe, now, session)) return null;
  let i0 = -1;
  for (let i = 0; i < raw.length; i++) if (raw[i].t <= position.opened) i0 = i;
  if (i0 < 0) return null;
  const A = atr(raw, 14), ch = trail.find((t) => t.kind === 'chandelier'), x = ch ? extremes(raw, ch.length || 22) : null;
  const r = replayTrail(raw.slice(i0), { side: position.side, entry: position.entry, stop: position.stop0 > 0 ? position.stop0 : position.stop }, trail,
    { atrs: A.slice(i0), hiN: x ? x.hi.slice(i0) : [], loN: x ? x.lo.slice(i0) : [] });
  if (r.stopped != null || !r.why) return null;   // already through its stop (the broker's stop handles it), or nothing to move
  const long = position.side !== 'short', better = long ? r.stop - position.stop : position.stop - r.stop;
  return better >= minMove(A.at(-1)) - 1e-9 ? { stop: r.stop, why: r.why } : null;
}

export function exitReason(position, spec, bars, { now, session, daily, bench, volume, htf = null, lead = null } = {}) {
  if (flattenDue(position, session.minutes, { half: session.half, flattenBy: spec.flattenBy })) return 'Session flatten due';
  const raw = bars || [], last = raw.at(-1);
  if (!isFresh(last, spec.timeframe, now, session) || last.t < position.opened) return null;
  const maxBars = spec.exit.any.find(isTime)?.bars;
  if (maxBars && raw.filter((bar) => bar.t >= position.opened).length >= maxBars) return 'Maximum hold of ' + maxBars + ' bars reached';
  const dayVolume = usesDaySetup(spec), input = dayVolume && volume ? withVolume(raw, session.date, volume) : raw;
  if (input.length < warmupOf(spec, { dayVolume }) || (dayVolume && input.at(-1).closedRvol == null)) return null;
  const result = evalLast(spec, input, { side: position.side, daily, bench, htf, lead, dayVolume, rules: 'exit' });
  return result.fire ? 'Exit rule fired at $' + last.c.toFixed(2) : null;
}
 + target.toFixed(2)) + '.' + (row.sizeX < 1 ? ` Size x${row.sizeX} after a losing streak.` : '');
  return { symbol: sym, strategy: row.id, version: row.version, stage: row.stage, side: spec.side, style: styleOf(spec),
    price, stop, target, why, thesis: spec.thesis || null, barTime: bar.t, window: spec.window, flattenBy: spec.flattenBy,
    maxPositions: spec.maxPositions, riskPct: riskPctOf(spec, row.conviction), ...(row.sizeX < 1 ? { sizeX: row.sizeX } : {}),
    // Skills Q7: the stock's liquidity from its daily bars, so risk-book refuses a stop inside the estimated spread.
    liquidity: liquidityOf(daily) };
}

/** The % of the book this trade risks (N5): a conviction sizing reads the strategy's measured conviction inside the
 *  spec's own band; risk-book.size then keeps it inside Tony's band and every cap. */
export function riskPctOf(spec, conviction) {
  const sizing = spec.sizing || {};
  if (sizing.kind !== 'conviction' && sizing.kind !== 'fixedRisk') return null;
  const value = riskValueOf({ ...sizing, conviction: Number.isFinite(conviction) ? conviction : 0 });
  return Number.isFinite(value) ? value : null;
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

/** D5: where a held position's stop should be now → { stop, why } or null. The trail is replayed over the bars since the
 *  entry bar exactly as the backtest moves it (core/trail.js), from the stop the order opened with (stop0); a move under
 *  max(a cent, 0.1 ATR) is not worth a broker replace. position = { side, entry, stop, stop0, opened }. */
export function trailFor(position, spec, bars, { now, session } = {}) {
  const trail = spec && spec.exit && spec.exit.trail;
  if (!Array.isArray(trail) || !trail.length || !(position.entry > 0) || !(position.stop > 0)) return null;
  const raw = bars || [], last = raw.at(-1);
  if (!isFresh(last, spec.timeframe, now, session)) return null;
  let i0 = -1;
  for (let i = 0; i < raw.length; i++) if (raw[i].t <= position.opened) i0 = i;
  if (i0 < 0) return null;
  const A = atr(raw, 14), ch = trail.find((t) => t.kind === 'chandelier'), x = ch ? extremes(raw, ch.length || 22) : null;
  const r = replayTrail(raw.slice(i0), { side: position.side, entry: position.entry, stop: position.stop0 > 0 ? position.stop0 : position.stop }, trail,
    { atrs: A.slice(i0), hiN: x ? x.hi.slice(i0) : [], loN: x ? x.lo.slice(i0) : [] });
  if (r.stopped != null || !r.why) return null;   // already through its stop (the broker's stop handles it), or nothing to move
  const long = position.side !== 'short', better = long ? r.stop - position.stop : position.stop - r.stop;
  return better >= minMove(A.at(-1)) - 1e-9 ? { stop: r.stop, why: r.why } : null;
}

export function exitReason(position, spec, bars, { now, session, daily, bench, volume, htf = null, lead = null } = {}) {
  if (flattenDue(position, session.minutes, { half: session.half, flattenBy: spec.flattenBy })) return 'Session flatten due';
  const raw = bars || [], last = raw.at(-1);
  if (!isFresh(last, spec.timeframe, now, session) || last.t < position.opened) return null;
  const maxBars = spec.exit.any.find(isTime)?.bars;
  if (maxBars && raw.filter((bar) => bar.t >= position.opened).length >= maxBars) return 'Maximum hold of ' + maxBars + ' bars reached';
  const dayVolume = usesDaySetup(spec), input = dayVolume && volume ? withVolume(raw, session.date, volume) : raw;
  if (input.length < warmupOf(spec, { dayVolume }) || (dayVolume && input.at(-1).closedRvol == null)) return null;
  const result = evalLast(spec, input, { side: position.side, daily, bench, htf, lead, dayVolume, rules: 'exit' });
  return result.fire ? 'Exit rule fired at $' + last.c.toFixed(2) : null;
}

// COPY of A1-Priv TradeHub/core/scalp.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the scalp style (Batch 5 D6, docs/TradeHub/quant-desk.md). Pure.
//
// A scalp is a day trade (every day rule applies: the entry window, the flatten, the daily loss budget, a resting stop)
// on 1-, 2- or 5-minute bars, held at most an hour, judged harder because its edge per trade is small: costs are
// stressed x1.5 in every backtest and shadow fill, and the Gate wants 200 trades, a profit factor of 1.15 after those
// costs, and money made in BOTH halves of its trades (a scalp that only worked for a while is noise). It has its own
// share of the deployed cap (risk-book LIMITS.styleShare.scalp).
//
//   spec.style = 'scalp'   with horizon 'day', a timeframe in SCALP.timeframes and a time exit { bars } ≤ maxHoldMin
import { TF_MIN } from './timeframes.js';

export const SCALP = Object.freeze({ timeframes: ['1m', '2m', '5m'], maxHoldMin: 60, defaultHoldMin: 30, costX: 1.5, minTrades: 200, minPF: 1.15 });
export const STYLES = ['scalp'];

/** Is this style a day trade (flattened, stopped, inside the daily loss budget)? */
export const dayStyle = (style) => style === 'day' || style === 'scalp';
/** The style the risk book and the bot file a spec under: 'scalp' for a scalp, else its horizon. */
export const styleOf = (spec) => (spec && spec.style === 'scalp' ? 'scalp' : spec && spec.horizon);
/** The cost multiplier every fill of the spec pays (x1.5 for a scalp). */
export const costXOf = (spec) => (spec && spec.style === 'scalp' ? SCALP.costX : 1);

const timeExit = (spec) => ((spec.exit && Array.isArray(spec.exit.any) ? spec.exit.any : []).find((x) => x && typeof x === 'object' && Number.isFinite(x.bars)));

/** A scalp with no time exit (or only the default exits' one, `assumed`) gets one of about 30 minutes (withDefaults)
 *  → the exit to put in, or null. */
export function scalpHold(spec, assumed = false) {
  if (!spec || spec.style !== 'scalp' || !TF_MIN[spec.timeframe] || (timeExit(spec) && !assumed)) return null;
  return { bars: Math.max(1, Math.round(SCALP.defaultHoldMin / TF_MIN[spec.timeframe])) };
}

/** Why a spec's style is wrong → reasons (empty = fine). */
export function checkStyle(spec) {
  if (spec.style == null) return [];
  if (!STYLES.includes(spec.style)) return [`style must be ${STYLES.join(' or ')} (or left out)`];
  const e = [];
  if (spec.horizon !== 'day') e.push('a scalp is a day trade (horizon day)');
  if (!SCALP.timeframes.includes(spec.timeframe)) e.push(`a scalp runs on ${SCALP.timeframes.join(', ')} bars`);
  const t = timeExit(spec);
  if (!t) e.push(`a scalp needs a time exit of at most ${SCALP.maxHoldMin} minutes`);
  else if (TF_MIN[spec.timeframe] && t.bars * TF_MIN[spec.timeframe] > SCALP.maxHoldMin) e.push(`a scalp holds at most ${SCALP.maxHoldMin} minutes (${t.bars} bars of ${spec.timeframe} is ${t.bars * TF_MIN[spec.timeframe]})`);
  return e;
}

/** The Gate a scalp must pass: the usual one with more trades, its own profit factor, and both halves positive. */
export const scalpGate = (G) => ({ ...G, minTrades: Math.max(G.minTrades, SCALP.minTrades), minPF: SCALP.minPF, bothHalves: true });

/** The average P&L of the first and second half of the trades, in time order → [first, second] (null under 2 trades). */
export function halves(trades) {
  const t = (trades || []).filter((x) => Number.isFinite(x.pnl)).sort((a, b) => a.entryT - b.entryT);
  if (t.length < 2) return null;
  const mid = Math.floor(t.length / 2), avg = (xs) => xs.reduce((a, x) => a + x.pnl, 0) / xs.length;
  return [avg(t.slice(0, mid)), avg(t.slice(mid))];
}

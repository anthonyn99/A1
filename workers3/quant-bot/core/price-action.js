// COPY of A1-Priv TradeHub/core/price-action.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The price-action setups of Tony's Trading strats posts (2027-01-01, docs/TradeHub/tradinglab-study.md): until now the
// rule language had no fair value gap, no swept low followed by a broken high, and no retracement, so a post that taught
// one was backtested with a stand-in. Strategy rules only, on any timeframe; the Scanner does not show them. Pure.
//
// Written for longs; a short runs the same code on the bars upside down. Each fires once, at the close of the bar that
// makes the entry, and reads nothing after it. Every sequence is found on its own from at most REACH bars, so the last bar
// of a short window (the live bot) says the same as the whole history (the backtest).
//
//   fvg-retest         a fair value gap (candle 3's low above candle 1's high, FVG_MIN ATR or more, its middle candle a
//                      full ATR or more), then the first bar back into it that does not close under it. Wrong under the gap.
//   sweep-bos-fvg      a wick under the last swing low that closes back above it (within BACK bars), a close above the last
//                      swing high, a gap left in that move, then the first bar back into the gap. Wrong under the swept low.
//   sweep-bos-pocket   the same, and the pullback must also reach the golden pocket: POCKET of the way down from the top of
//                      the move to the swept low (the four pieces of instagram.com/p/DhogmDzBQ9P). Wrong under the swept low.
// On bars under an hour a sequence starts and ends in one session.
import { atr } from './indicators.js';
import { tradeDate } from './clock.js';
import { TF_MIN } from './timeframes.js';

export const PA_SETUPS = ['fvg-retest', 'sweep-bos-fvg', 'sweep-bos-pocket'];
export const SWING_W = 3, LEVEL_AGE = 60, BACK = 2, BREAK_BARS = 30, RETEST_BARS = 40, FVG_LIFE = 30;
export const FVG_MIN = 0.25, LEG_FVG_MIN = 0.1, POCKET = 0.618, TOO_DEEP = 0.786, PAD_ATR = 0.05;
/** The most bars before the newest one that any sequence reads (a live window must hold them). */
export const REACH = LEVEL_AGE + BREAK_BARS + RETEST_BARS + 2 * SWING_W;

/** For each bar, the last swing high (or low) already confirmed by its close → its index, or -1. */
function lastSwing(x, high) {
  const n = x.length, out = new Int32Array(n).fill(-1);
  let last = -1;
  for (let i = 0; i < n; i++) {
    const p = i - SWING_W;
    if (p >= SWING_W) {
      let ok = true;
      for (let j = p - SWING_W; j <= i && ok; j++) if (j !== p && (high ? (j < p ? x[j] >= x[p] : x[j] > x[p]) : (j < p ? x[j] <= x[p] : x[j] < x[p]))) ok = false;
      if (ok) last = p;
    }
    out[i] = last;
  }
  return out;
}

/** Bars → { [setup]: { fire: Uint8Array, invalid: Float64Array } } for `dir`, all three at once. */
export function priceAction(bars, dir = 'long', tf = '5m') {
  const n = bars.length, up = dir !== 'short', out = {};
  for (const s of PA_SETUPS) out[s] = { fire: new Uint8Array(n), invalid: new Float64Array(n).fill(NaN) };
  if (n < 20) return out;
  const h = bars.map((b) => (up ? b.h : -b.l)), l = bars.map((b) => (up ? b.l : -b.h)), c = bars.map((b) => (up ? b.c : -b.c)), A = atr(bars, 14);
  const oneDay = (TF_MIN[tf] || 1440) < 60, day = oneDay ? bars.map((b) => tradeDate(b.t)) : null;
  const same = (a, b) => !day || day[a] === day[b];
  const mark = (name, i, stop) => { const s = out[name]; s.fire[i] = 1; s.invalid[i] = up ? stop : -stop; };   // the newest sequence wins a shared bar
  const gapAt = (j, min) => j >= 2 && A[j] > 0 && l[j] - h[j - 2] >= min * A[j];

  for (let j = 15; j < n; j++) {
    if (!gapAt(j, FVG_MIN) || h[j - 1] - l[j - 1] < A[j - 1] || !same(j - 2, j)) continue;
    for (let k = j + 1; k < n && k <= j + FVG_LIFE && same(j, k); k++) if (l[k] <= l[j]) { if (c[k] > h[j - 2]) mark('fvg-retest', k, h[j - 2] - PAD_ATR * A[k]); break; }
  }

  const SL = lastSwing(l, false), SH = lastSwing(h, true);
  for (let s = 15; s < n; s++) {
    const p = SL[s - 1], q = SH[s - 1];
    if (p < 0 || q < 0 || s - p > LEVEL_AGE || s - q > LEVEL_AGE || !(l[s] < l[p]) || !(h[q] > l[p])) continue;
    let first = true;
    for (let j = p + 1; j < s && first; j++) if (l[j] < l[p]) first = false;
    if (!first) continue;
    let e = s, back = -1, b = -1;
    for (let k = s; k < n && k <= s + BREAK_BARS && same(s, k); k++) {
      if (l[k] < l[e]) e = k;
      if (back < 0) { if (c[k] > l[p]) back = k; else if (k - s >= BACK) break; }
      if (back >= 0 && c[k] > h[q]) { b = k; break; }
    }
    if (b < 0) continue;
    let g = -1, top = -Infinity, a = false, z = false;
    for (let j = e; j <= b; j++) { if (h[j] > top) top = h[j]; if (j >= e + 2 && gapAt(j, LEG_FVG_MIN)) g = j; }
    for (let k = b + 1; k < n && k <= b + RETEST_BARS && same(s, k) && !(a && z); k++) {
      if (l[k] < l[e]) break;
      const stop = l[e] - PAD_ATR * A[k];
      if (g >= 0) {
        if (!a && l[k] <= l[g]) { a = true; if (c[k] > h[g - 2]) mark('sweep-bos-fvg', k, stop); }
        const leg = top - l[e], at = Math.min(top - POCKET * leg, l[g]);
        if (!z && l[k] <= at) { z = true; if (at >= top - TOO_DEEP * leg && c[k] > l[e]) mark('sweep-bos-pocket', k, stop); }
      }
      if (!a && !z && gapAt(k, LEG_FVG_MIN)) g = k;   // a newer gap of the same move, usable from the next bar
      if (h[k] > top) top = h[k];
    }
  }
  return out;
}

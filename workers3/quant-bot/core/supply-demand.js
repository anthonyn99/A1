// COPY of A1-Priv TradeHub/core/supply-demand.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The supply and demand setup (2026-12-05 evening), learned from Tony's "Trading Strats YT" playlist ("The Only Trading
// Strategy You'll Ever Need", youtube.com/watch?v=e-QmGJU1XYc). Its three steps, as rules a backtest can run:
//   1. Market structure. An uptrend holds until price closes under its VALID low: the lowest low between the last swing
//      high and the close that broke above it ("in order for a low to be validated, it needs to break the previous
//      high"). A downtrend mirrors it with the valid high. Only longs in an uptrend, only shorts in a downtrend.
//   2. Demand (supply) zone: the last quiet candle before an impulsive move ("mark from the low to the high of the
//      candle right before the impulsive move"). The setup fires the first time price comes back into a fresh zone while
//      the trend still holds and the bar does not close through the zone.
//   3. Reward to risk: from the close, the recent high (low) since the zone must be at least MIN_RR times the risk to a
//      stop just past the zone ("we only want to take trades if the risk to reward is above 2.5 to one").
// The words "impulsive" and "quiet" are the speaker's; their numbers (IMPULSE_ATR, QUIET_ATR) are ours. A rule-only
// setup (core/strategy-rules.js RULE_SWING_SETUPS): Neo Cortex can test it; the Scanner does not show it. Pure, causal
// (bar i reads bars up to i only).
import { atr } from './indicators.js';

export const PIVOT = 2, IMPULSE_ATR = 1.5, QUIET_ATR = 0.8, MIN_RR = 2.5, STOP_PAD_ATR = 0.1, ZONE_LIFE = 60, MIN_GAP = 2;

/** Per bar: whether the setup fires for `dir`, where it is proven wrong (the far side of the zone, padded) and its target
 *  (the recent high or low) → { fire: Uint8Array, invalid: Float64Array, target: Float64Array }. */
export function demandZones(bars, dir = 'long') {
  const n = bars.length, long = dir === 'long';
  const fire = new Uint8Array(n), invalid = new Float64Array(n).fill(NaN), target = new Float64Array(n).fill(NaN);
  if (n < 30) return { fire, invalid, target };
  const A = atr(bars, 14);
  let trend = null, lastHigh = null, lastLow = null, validLow = null, validHigh = null;
  const zones = [];
  for (let i = 1; i < n; i++) {
    const b = bars[i], a = A[i];
    // Swing points confirmed PIVOT bars later (known at bar i).
    const j = i - PIVOT;
    if (j >= PIVOT) {
      let hi = true, lo = true;
      for (let k = j - PIVOT; k <= j + PIVOT; k++) { if (k === j) continue; if (bars[k].h >= bars[j].h) hi = false; if (bars[k].l <= bars[j].l) lo = false; }
      if (hi) lastHigh = { i: j, p: bars[j].h };
      if (lo) lastLow = { i: j, p: bars[j].l };
    }
    // 1. Structure: a close past the last swing point sets the trend and its valid point; a close past the valid point flips it.
    if (lastHigh && b.c > lastHigh.p) {
      let m = Infinity; for (let k = lastHigh.i; k <= i; k++) m = Math.min(m, bars[k].l);
      trend = 'up'; validLow = m; lastHigh = null;
    } else if (lastLow && b.c < lastLow.p) {
      let m = -Infinity; for (let k = lastLow.i; k <= i; k++) m = Math.max(m, bars[k].h);
      trend = 'down'; validHigh = m; lastLow = null;
    }
    if (trend === 'up' && validLow != null && b.c < validLow) { trend = 'down'; validHigh = null; }
    if (trend === 'down' && validHigh != null && b.c > validHigh) { trend = 'up'; validLow = null; }
    if (!(a > 0)) continue;
    // 3 before 2: a fresh zone price comes back into (first touch only; a touch that fails a check still uses it up).
    const want = long ? 'up' : 'down';
    for (const z of zones) {
      if (z.used || i - z.at < MIN_GAP) continue;
      if (i - z.at > ZONE_LIFE) { z.used = true; continue; }
      const touched = long ? b.l <= z.hi : b.h >= z.lo;
      if (!touched) continue;
      z.used = true;
      const held = long ? b.c >= z.lo : b.c <= z.hi;
      if (!held || trend !== want) continue;
      const stop = long ? z.lo - STOP_PAD_ATR * a : z.hi + STOP_PAD_ATR * a;
      let ext = long ? -Infinity : Infinity;
      for (let k = z.at; k < i; k++) ext = long ? Math.max(ext, bars[k].h) : Math.min(ext, bars[k].l);
      const risk = long ? b.c - stop : stop - b.c, reward = long ? ext - b.c : b.c - ext;
      if (risk > 0 && reward >= MIN_RR * risk) { fire[i] = 1; invalid[i] = stop; target[i] = ext; break; }
    }
    // 2. A new zone: a quiet candle, then an impulsive one in the trend's direction (known at this bar's close).
    const q = bars[i - 1], range = b.h - b.l, body = long ? b.c - b.o : b.o - b.c;
    if (q.h - q.l <= QUIET_ATR * a && range >= IMPULSE_ATR * a && body >= 0.6 * range && (long ? b.c > q.h : b.c < q.l)) zones.push({ at: i, lo: q.l, hi: q.h, used: false });
    if (zones.length > 40) zones.splice(0, zones.length - 40);
  }
  return { fire, invalid, target };
}

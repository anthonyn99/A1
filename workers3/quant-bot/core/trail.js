// COPY of A1-Priv TradeHub/core/trail.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: trailing stops and breakeven (Batch 5 D5, docs/TradeHub/quant-desk.md). Pure.
//
// A strategy's `exit.trail` is a list of up to four rules. Each proposes a stop; the tightest one toward profit wins, and
// a stop only ever moves toward profit, never back. R is the first stop's distance from the entry (the risk it opened with).
//   { kind: 'breakeven', at }                 once the trade is `at` R ahead, the stop goes to the entry
//   { kind: 'lock', at, lock }                once `at` R ahead, the stop locks in `lock` R
//   { kind: 'atr', mult, activate = 0 }       the stop trails the best price by `mult` ATR, once `activate` R ahead
//   { kind: 'percent', pct, activate = 0 }    the stop trails the best price by `pct`%, once `activate` R ahead
//   { kind: 'chandelier', mult = 3, length = 22 }  the highest high (lowest low for a short) of the last `length` bars
//                                             less `mult` ATR, once the trade is ahead at all
// Timing, the same in the backtest, shadow and the bot: the stop is worked out at a bar's CLOSE from that bar and the ones
// before it, and applies from the NEXT bar. A stop is never set at or through the bar's close (a sell stop must rest under
// the price), so it is capped a cent inside it. The bot moves its resting broker stop only when the new one is better by
// max(a cent, 0.1 ATR) (minMove), at most once a bar.

export const TRAIL_KINDS = ['breakeven', 'lock', 'atr', 'percent', 'chandelier'];
export const TRAIL_MAX = 4, TICK = 0.01;
const num = (x, lo, hi) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;

/** Why a trail list is invalid → [] when it is fine. `hasStop`: the spec has a stop (a trail needs R). */
export function checkTrail(trail, { hasStop = true } = {}) {
  if (trail == null) return [];
  const e = [];
  if (!Array.isArray(trail) || !trail.length || trail.length > TRAIL_MAX) return [`exit.trail is a list of 1 to ${TRAIL_MAX} rules`];
  if (!hasStop) e.push('a trailing stop needs a first stop (its R)');
  for (const t of trail) {
    if (!t || !TRAIL_KINDS.includes(t.kind)) { e.push(`a trail rule's kind is ${TRAIL_KINDS.join(', ')}`); continue; }
    if (t.kind === 'breakeven' && !num(t.at, 0.25, 10)) e.push('breakeven: at is 0.25 to 10 R');
    if (t.kind === 'lock' && (!num(t.at, 0.5, 10) || !num(t.lock, 0, 9.75) || !(t.lock < t.at))) e.push('lock: at is 0.5 to 10 R and lock is under it');
    if (t.kind === 'atr' && (!num(t.mult, 0.5, 10) || (t.activate != null && !num(t.activate, 0, 10)))) e.push('atr: mult is 0.5 to 10, activate 0 to 10 R');
    if (t.kind === 'percent' && (!num(t.pct, 0.2, 30) || (t.activate != null && !num(t.activate, 0, 10)))) e.push('percent: pct is 0.2 to 30, activate 0 to 10 R');
    if (t.kind === 'chandelier' && ((t.mult != null && !num(t.mult, 1, 10)) || (t.length != null && !(Number.isInteger(t.length) && t.length >= 5 && t.length <= 60)))) e.push('chandelier: mult is 1 to 10, length 5 to 60 bars');
  }
  if (new Set(trail.map((t) => t && t.kind)).size !== trail.length) e.push('each trail kind at most once');
  return e;
}

/** Plain words for a trail list ("move the stop to breakeven at 1 R and trail 2 ATR behind the best price"). */
export function trailText(trail) {
  const w = (t) => t.kind === 'breakeven' ? `move the stop to breakeven at ${t.at} R`
    : t.kind === 'lock' ? `lock in ${t.lock} R at ${t.at} R`
      : t.kind === 'atr' ? `trail ${t.mult} ATR behind the best price` + (t.activate ? ` from ${t.activate} R` : '')
        : t.kind === 'percent' ? `trail ${t.pct}% behind the best price` + (t.activate ? ` from ${t.activate} R` : '')
          : `trail a chandelier stop (${t.length || 22}-bar extreme less ${t.mult || 3} ATR)`;
  const list = (trail || []).map(w);
  return list.length <= 1 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list.at(-1);
}

/** One rule's stop for a position → a price or null. pos = { side, entry, risk, hi, lo }; ctx = { atr, hiN, loN }. */
export function ruleStop(t, pos, ctx = {}) {
  const long = pos.side !== 'short', sgn = long ? 1 : -1, R = pos.risk;
  if (!(R > 0)) return null;
  const ahead = (long ? pos.hi - pos.entry : pos.entry - pos.lo) / R, best = long ? pos.hi : pos.lo;
  if (t.kind === 'breakeven') return ahead >= t.at - 1e-9 ? pos.entry : null;
  if (t.kind === 'lock') return ahead >= t.at - 1e-9 ? pos.entry + sgn * t.lock * R : null;
  if (t.kind === 'atr') return ahead >= (t.activate || 0) - 1e-9 && ctx.atr > 0 ? best - sgn * t.mult * ctx.atr : null;
  if (t.kind === 'percent') return ahead >= (t.activate || 0) - 1e-9 ? best * (1 - sgn * t.pct / 100) : null;
  if (t.kind === 'chandelier') { const ext = long ? ctx.hiN : ctx.loN; return ahead > 0 && ctx.atr > 0 && Number.isFinite(ext) ? ext - sgn * (t.mult || 3) * ctx.atr : null; }
  return null;
}

/** The stop after a bar's close → { stop, why } (why = the winning rule's kind, null when the stop did not move).
 *  pos.stop = the current stop; close = the bar's close (the stop stays a cent inside it). */
export function nextStop(pos, trail, ctx = {}, close = null) {
  const long = pos.side !== 'short';
  let stop = pos.stop, why = null;
  for (const t of trail || []) {
    let s = ruleStop(t, pos, ctx);
    if (s == null || !Number.isFinite(s)) continue;
    if (Number.isFinite(close)) s = long ? Math.min(s, close - TICK) : Math.max(s, close + TICK);
    s = Math.round(s * 100) / 100;
    if (stop == null || (long ? s > stop + 1e-9 : s < stop - 1e-9)) { stop = s; why = t.kind; }
  }
  return { stop, why };
}

/** The smallest move worth replacing a resting broker stop for: a cent, or a tenth of an ATR. */
export const minMove = (atr) => Math.max(TICK, Number.isFinite(atr) && atr > 0 ? 0.1 * atr : 0);

/**
 * The bot's view: replay the trail over the bars since the entry, exactly as the backtest moves it bar by bar
 * → { stop, why, bar } (bar = the index of the last bar that moved it, why its rule). bars = [{ t, h, l, c }] oldest first,
 * the entry bar first; atrs / hiN / loN = per-bar values lined up on `bars` (null where unknown).
 */
export function replayTrail(bars, { side, entry, stop }, trail, { atrs = [], hiN = [], loN = [] } = {}) {
  const long = side !== 'short', risk = Math.abs(entry - stop);
  const pos = { side, entry, risk, stop, hi: entry, lo: entry };
  let why = null, bar = -1;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (long ? b.l <= pos.stop : b.h >= pos.stop) return { stop: pos.stop, why, bar, stopped: i };   // the stop was hit: nothing to trail
    if (b.h > pos.hi) pos.hi = b.h;
    if (b.l < pos.lo) pos.lo = b.l;
    const n = nextStop(pos, trail, { atr: atrs[i], hiN: hiN[i], loN: loN[i] }, b.c);
    if (n.why) { pos.stop = n.stop; why = n.why; bar = i; }
  }
  return { stop: pos.stop, why, bar, stopped: null };
}

/** The highest high / lowest low of the last `n` bars at each bar (for the chandelier). */
export function extremes(bars, n) {
  const hi = [], lo = [];
  for (let i = 0; i < bars.length; i++) {
    let h = -Infinity, l = Infinity;
    for (let k = Math.max(0, i - n + 1); k <= i; k++) { if (bars[k].h > h) h = bars[k].h; if (bars[k].l < l) l = bars[k].l; }
    hi.push(h); lo.push(l);
  }
  return { hi, lo };
}

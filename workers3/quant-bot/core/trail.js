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

/* Which bars a held position may read (2026-12-22 audit F13): ONLY bars that START at or after the fill. A bar's high,
 * low and close are known only as a whole, so a bar that was already running when the order filled (a 10:04 fill inside
 * the 10:00-10:05 bar) may have made its high before the fill: counting it would move a stop, take a partial or count a
 * bar of hold on a price the position never had. That bar is skipped by the trail, the scale-out, the take-profit on the
 * rest, the time exit and the exit signal alike (core/live-signal.js); the first bar opening at or after the fill is the
 * first one counted, for all of them. The backtest's fills are at a bar's open (core/simulate.js), so there the entry bar
 * itself starts at the fill and counts, the same rule; a fill inside a bar (an extended-hours limit) reads only its stop
 * there. Conservative on purpose: a fill exactly on a bar's start counts that bar, a fill a moment later does not. */
/** Is bar `b` one a position filled at `opened` (ms) may read? */
export const afterFill = (b, opened) => !!b && Number.isFinite(b.t) && Number.isFinite(opened) && b.t >= opened;
/** The index of the first bar of `bars` (oldest first) a position filled at `opened` may read, or -1 when none yet. */
export function firstAfterFill(bars, opened) {
  const list = bars || [];
  for (let i = 0; i < list.length; i++) if (afterFill(list[i], opened)) return i;
  return -1;
}

/** The backtest's bar a position filled INSIDE (core/simulate.js, an extended-hours limit; not afterFill): only the
 *  adverse side of its range counts (a long's high may have come before the fill) → true when it reaches the stop. */
export function insideBar(q, b) {
  const long = q.side === 'long';
  if (long) q.lo = Math.min(q.lo, q.stop != null ? Math.max(b.l, q.stop) : b.l); else q.hi = Math.max(q.hi, q.stop != null ? Math.min(b.h, q.stop) : b.h);
  return q.stop != null && (long ? b.l <= q.stop : b.h >= q.stop);
}

/** The smallest move worth replacing a resting broker stop for: a cent, or a tenth of an ATR. */
export const minMove = (atr) => Math.max(TICK, Number.isFinite(atr) && atr > 0 ? 0.1 * atr : 0);

/**
 * The bot's view: replay the trail over the bars since the entry, exactly as the backtest moves it bar by bar
 * → { stop, why, bar } (bar = the index of the last bar that moved it, why its rule). bars = [{ t, h, l, c }] oldest first,
 * the first bar the position may read first (afterFill: in the backtest the entry bar, filled at its open; live the first
 * bar starting at or after the fill); atrs / hiN / loN = per-bar values lined up on `bars` (null where unknown).
 * `held` (2027-01-02): Alpaca still holds the position, so no stop was ever hit, whatever the bars say. The bot moves its
 * stop a minute into the next bar, and a move can be refused: a dip through the new level in between ended the replay here,
 * and the stop then never moved again for the rest of the trade. With `held` the replay goes on past such a bar.
 */
export function replayTrail(bars, { side, entry, stop }, trail, { atrs = [], hiN = [], loN = [], held = false } = {}) {
  const long = side !== 'short', risk = Math.abs(entry - stop);
  const pos = { side, entry, risk, stop, hi: entry, lo: entry };
  let why = null, bar = -1;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!held && (long ? b.l <= pos.stop : b.h >= pos.stop)) return { stop: pos.stop, why, bar, stopped: i };   // the stop was hit: nothing to trail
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

/* Batch 12 AQ7 (docs/TradeHub/helios-alle-quant.md): a partial exit. `exit.scaleOut = { atR, part, then }`: when the price
 * first reaches `atR` R in the trade's favor, `part` of the shares (whole shares, at least one kept) leave there; with
 * then 'breakeven' the rest's stop moves to the entry from the next bar (never against a stop already better). One
 * scale-out a trade. Opt-in: a strategy without it trades exactly as before. Simulated in core/simulate.js; the paper bot
 * places it (A1 workers3/quant-bot lib/orders.js scaleOutIntent). */
export const SCALE_THEN = Object.freeze(['breakeven', 'hold']);
/** A scaleOut value → the reasons it is not usable ([] = fine, or none given). */
export function checkScaleOut(s, { hasStop = true } = {}) {
  if (s == null) return [];
  const e = [];
  if (typeof s !== 'object' || Array.isArray(s)) return ['exit.scaleOut is { atR, part, then }'];
  if (!hasStop) e.push('a partial exit needs a stop (its R)');
  if (!num(s.atR, 0.5, 5)) e.push('scaleOut: atR is 0.5 to 5 R');
  if (!num(s.part, 0.25, 0.75)) e.push('scaleOut: part is 0.25 to 0.75 of the shares');
  if (s.then != null && !SCALE_THEN.includes(s.then)) e.push('scaleOut: then is breakeven or hold');
  return e;
}
/** Plain words: "take half off at 1 R and move the rest's stop to breakeven". */
export function scaleOutText(s) {
  if (!s) return '';
  const part = s.part === 0.5 ? 'half' : Math.round(s.part * 100) + '%';
  return `take ${part} off at ${s.atR} R` + ((s.then || 'breakeven') === 'breakeven' ? ' and move the rest\'s stop to breakeven' : '');
}
/** The shares a scale-out sells from `shares` (0 = it cannot split: one share, or a part that rounds to all or none). */
export function scaleShares(shares, part) {
  const k = Math.floor(shares * part);
  return k >= 1 && k < shares ? k : 0;
}
/** One bar's scale-out for a simulated open position q ({ side, entry, shares, riskPS, stop, realized }) under `so`:
 *  the stop was already checked for this bar (it wins inside a bar); a gap past the level fills at the open, a touch at
 *  the level. Mutates q (shares, realized, full = the shares before, the breakeven stop from the next bar) and returns
 *  { k, fill, fee } for the caller's cash, or null. fillOf(px) = the price after slippage; feeOf(k, fill) = the fee. */
export function scaleStep(q, b, so, fillOf, feeOf = null) {
  if (!so || q.full || !(q.riskPS > 0)) return null;
  const long = q.side === 'long', lvl = q.entry + (long ? 1 : -1) * so.atR * q.riskPS;
  const px = long ? (b.o >= lvl ? b.o : b.h >= lvl ? lvl : null) : (b.o <= lvl ? b.o : b.l <= lvl ? lvl : null);
  const k = px == null ? 0 : scaleShares(q.shares, so.part);
  if (!k) return null;
  const fill = fillOf(px), fee = long && feeOf ? feeOf('sell', k, fill) : 0;
  q.realized += (long ? fill - q.entry : q.entry - fill) * k - fee;
  q.full = q.shares; q.shares -= k; q.partAt = b.t;
  if ((so.then || 'breakeven') === 'breakeven' && (q.stop == null || (long ? q.stop < q.entry : q.stop > q.entry))) q.stop = q.entry;
  return { k, fill, fee };
}
/** The price a scale-out sells at: atR R from the entry, R from the first stop (stop0, else stop); null without a stop. */
export function scaleLevel(p, so) {
  const stop = p.stop0 > 0 ? p.stop0 : p.stop, risk = Math.abs(p.entry - stop);
  return so && stop > 0 && risk > 0 ? p.entry + (p.side === 'short' ? -1 : 1) * so.atR * risk : null;
}

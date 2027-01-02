// COPY of A1-Priv TradeHub/core/recycle.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: bank and re-enter (Batch 25, 2026-12-29, docs/TradeHub/recycle.md). Pure.
//
// Tony, on CVX: "after some time, whether it be halfway towards TP or other checkpoints, we sell the trade to lock in
// profit but then re-enter with same conditions as before to continue that larger goal trade".
//
//   exit.recycle = { at: [0.5] | atR: 1, back: 'now' | 'pullback' | 'signal' | 'hold' }
//     at     1 or 2 checkpoints, each a share of the way from the entry to the target
//     atR    or one checkpoint, in R of the first stop
//     back   'now'       everything sells at the checkpoint and is bought back at the next bar's open
//            'pullback'  ... bought back when the price comes halfway back from the checkpoint to where this leg began
//            'signal'    ... bought back at the open after the entry rule fires again
//            'hold'      nothing is sold: only the stop moves to where the re-entry's would be (the control)
// The re-entry keeps the shares, the target and the expiry; its stop sits the first stop's distance from its fill. While it
// waits, the trade ends if the price reaches the target without it or opens through the first stop, the expiry passes, an exit rule fires or the session
// closes. Both legs are ONE trade: its R is on the first risk, its costs are every fill's. Opt-in: without it a strategy
// trades exactly as before.
const num = (x, lo, hi) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
export const RECYCLE_BACK = Object.freeze(['now', 'pullback', 'signal', 'hold']);

/** An exit.recycle value → the reasons it is not usable ([] = fine, or none given). */
export function checkRecycle(r, { hasStop = true, hasTarget = true, scaleOut = null, rebalance = null } = {}) {
  if (r == null) return [];
  if (typeof r !== 'object' || Array.isArray(r)) return ['exit.recycle is { at or atR, back }'];
  const e = [];
  if (!hasStop) e.push('recycle needs a stop (its R)');
  if (!hasTarget) e.push('recycle needs a target (the larger goal)');
  if (scaleOut) e.push('recycle and scaleOut cannot be used together');
  if (rebalance && rebalance !== 'none') e.push('recycle and rebalance cannot be used together');
  if ((r.at == null) === (r.atR == null)) e.push('recycle: give either at or atR');
  if (r.at != null && !(Array.isArray(r.at) && r.at.length >= 1 && r.at.length <= 2 && r.at.every((x, i) => num(x, 0.2, 0.8) && (!i || x > r.at[i - 1])))) e.push('recycle: at is 1 or 2 rising shares of the way to the target, 0.2 to 0.8');
  if (r.atR != null && !num(r.atR, 0.5, 5)) e.push('recycle: atR is 0.5 to 5 R');
  if (!RECYCLE_BACK.includes(r.back)) e.push('recycle: back is ' + RECYCLE_BACK.join(', '));
  return e;
}

/** The checkpoints' prices, nearest first; only those short of the target. */
export function recycleLevels({ side, entry, stop, target }, r) {
  if (!r || !(entry > 0) || !(target > 0) || !(stop > 0)) return [];
  const sgn = side === 'short' ? -1 : 1, goal = (target - entry) * sgn;
  if (!(goal > 0)) return [];
  const away = r.at ? r.at.map((x) => x * goal) : [r.atR * Math.abs(entry - stop)];
  return away.filter((d) => d < goal - 1e-9).map((d) => entry + sgn * d);
}

/** Where a pullback re-entry waits: halfway back from the checkpoint to where the leg began. */
export const pullbackPrice = (level, legEntry) => (level + legEntry) / 2;

/** Plain words: "sell at 50% of the way to the target and buy back on a pullback". */
export function recycleText(r) {
  if (!r) return '';
  const where = r.at ? r.at.map((x) => Math.round(x * 100) + '%').join(' and ') + ' of the way to the target' : r.atR + ' R';
  return r.back === 'hold' ? `move the stop up at ${where}`
    : `sell at ${where} and buy back ${r.back === 'now' ? 'at the next bar' : r.back === 'pullback' ? 'on a pullback' : 'when the entry fires again'}`;
}

/** The simulator's side (core/simulate.js): what a trade does at a checkpoint and while it waits. `wait` holds the trades
 *  sold and not yet bought back; they keep their slot. pay(x) adds to the run's cash (negative takes). */
export function recycler({ rc, pos, wait, pendOut, trades, lastClose, sectorOf, buy, sell, uncapped, feeOf, pay, free, intrabar }) {
  /** A trade held more than once, or ended while waiting → one row, measured on the first entry and risk. */
  function record(sym, q, fill, t, reason, pnl) {
    const long = q.side === 'long', lo = Math.min(q.lo, q.lo0 ?? q.lo), hi = Math.max(q.hi, q.hi0 ?? q.hi);
    trades.push({ symbol: sym, sector: sectorOf[sym] || null, side: q.side, entryT: q.entryT, entry: q.entry0, exitT: t, exit: fill, shares: q.shares,
      pnl, ret: pnl / (q.entry0 * q.shares), r: pnl / (q.riskPS * q.shares), bars: q.bars, reason, legs: q.legs, regime: q.regime, deskRegime: q.deskRegime, deskTape: q.deskTape, stop: q.stop, stop0: q.stop0, target: q.target,
      maeR: Math.max(0, (long ? q.entry0 - lo : hi - q.entry0) / q.riskPS), mfeR: Math.max(0, (long ? hi - q.entry0 : q.entry0 - lo) / q.riskPS) });
  }
  /** One bar of a held trade → true when it sold at its checkpoint. A bar that opens past the target is the target's; two
   *  checkpoints in one bar count one. 'hold' only notes the stop, moved at this bar's close (raise). */
  function bank(sym, b) {
    const q = pos.get(sym), long = q.side === 'long', cp = q.levels[q.step];
    if (cp == null || !(long ? b.h >= cp && b.o < q.target : b.l <= cp && b.o > q.target)) return false;
    const px = long ? Math.max(b.o, cp) : Math.min(b.o, cp);
    q.step++;
    if (rc.back === 'hold') { q.raise = long ? px - q.riskPS : px + q.riskPS; return false; }
    const fill = long ? sell(px, sym) : buy(px, sym), fee = long ? feeOf('sell', q.shares, fill, sym) : 0;
    pay(long ? q.shares * fill - fee : -q.shares * fill);
    q.realized += (long ? fill - q.entry : q.entry - fill) * q.shares - fee - q.entryFee; q.entryFee = 0;
    q.entry0 ??= q.entry; q.legs ??= 1; q.hi0 = Math.max(q.hi0 ?? q.hi, q.hi, px); q.lo0 = Math.min(q.lo0 ?? q.lo, q.lo, px);
    q.level = px; q.legFrom = q.entry; q.bankFill = fill; q.bankT = b.t;
    pos.delete(sym); pendOut.delete(sym); wait.set(sym, q);
    return true;
  }
  /** The wait is over without a re-entry: the trade ends as it was sold. */
  function endWait(sym) { const q = wait.get(sym); wait.delete(sym); record(sym, q, q.bankFill, q.bankT, 'banked', q.realized); }
  /** Buy the same shares back → false when the price is at the target already, or the cash is not there (5% of
   *  give: the same shares can cost a little more than their sale brought). */
  function rebuy(sym, px) {
    const q = wait.get(sym), long = q.side === 'long', fill = long ? buy(px, sym) : sell(px, sym);
    if ((long ? fill >= q.target : fill <= q.target) || (!uncapped && q.shares * fill * 0.95 > free())) return false;
    q.entryFee = long ? 0 : feeOf('sell', q.shares, fill, sym);
    pay(long ? -q.shares * fill : q.shares * fill - q.entryFee);
    Object.assign(q, { entry: fill, stop: long ? fill - q.riskPS : fill + q.riskPS, hi: fill, lo: fill, legs: q.legs + 1, again: false });
    wait.delete(sym); pos.set(sym, q); lastClose.set(sym, px);
    return true;
  }
  /** One bar of a waiting trade. A dip that fills it is read before any later run to the target, and then only its stop. */
  function waitBar(sym, b) {
    const q = wait.get(sym), long = q.side === 'long';
    if (rc.back === 'now' || q.again) return rebuy(sym, b.o) ? intrabar(sym, b) : endWait(sym);
    if (long ? b.o >= q.target : b.o <= q.target) return endWait(sym);
    if (rc.back === 'pullback') {
      if (long ? b.o <= q.stop0 : b.o >= q.stop0) return endWait(sym);
      const lim = pullbackPrice(q.level, q.legFrom);
      if (long ? b.l <= lim : b.h >= lim) {
        const at = long ? Math.min(b.o, lim) : Math.max(b.o, lim);
        if (!rebuy(sym, at)) return endWait(sym);
        if (at !== b.o) q.inside = b.t;
        return intrabar(sym, b, at !== b.o);
      }
    }
    if (long ? b.h >= q.target : b.l <= q.target) endWait(sym);
  }
  /** A bar's close while waiting: the expiry, the session's end or an exit rule ends the trade; a fresh entry signal buys it back next. */
  function idle(sym, { due, by, end, exit, entry, i }) {
    const q = wait.get(sym);
    q.bars++;
    if ((q.due != null ? by >= q.due : q.bars >= due) || end || (exit[q.side] && exit[q.side][i])) endWait(sym);
    else if (rc.back === 'signal' && entry[q.side][i]) q.again = true;
  }
  /** 'hold': the stop goes where the re-entry's would sit, a cent inside the close at most, never back. */
  function raise(q, close) {
    const long = q.side === 'long', s = long ? Math.min(q.raise, close - 0.01) : Math.max(q.raise, close + 0.01);
    if (long ? s > q.stop : s < q.stop) q.stop = s;
    q.raise = null;
  }
  return { record, bank, endWait, waitBar, idle, raise };
}

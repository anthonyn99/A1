// COPY of A1-Priv TradeHub/core/simulate.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The strategy simulator (docs/TradeHub/quant/phase-06.md, "The simulator"):
// a checked strategy spec run over a universe's bars → trades, the equity
// curve, exposure and the benchmark. Pure.
//
// The same rules as the setups backtester: a signal is read at a bar's close
// and filled at the NEXT bar's open; a bar that spans both stop and target
// counts the stop (the order inside a bar is not known), and a gap through the
// stop fills at the open; one open trade per symbol. Portfolio level: cash
// (no leverage: a short's proceeds are not spendable and its value is held as collateral), at most maxPositions open (the
// strongest by the first entry rule's margin when more qualify), sizing, costs on every fill, rebalancing (open positions
// resized at the first bar of each week or month), a partial exit (exit.scaleOut, AQ7). A day strategy is flat at the close.
// entryAt 'close' (daily bars, 2026-12-05): the signal fills at its own bar's close (a market-on-close order), and a time
// exit `at: 'open'` leaves at the open N bars after the entry bar: { bars: 1, at: 'open' } is the overnight hold.
import { seriesContext, evalRule, mirrorRule, marginOf, series, setupInvalid, setupOf } from './strategy-rules.js';
import { atr } from './indicators.js';
import { feesOf, slipPerShare, liquidityAt, centAt } from './costs.js';
import { nyClock, OPEN, tradeDate } from './clock.js';
import { mondayOf } from './weekly.js'; import { leanOn } from './market-forecast.js';
import { CAPITAL, DAY_WINDOW, STRATEGY_V2, hhmm, isStop, isTarget, isTime, riskValueOf, sessionsOf } from './strategy.js';
import { flattenMinute } from './risk-book.js';
import { nyseHalfDays } from './holidays.js'; import { reportSoon, dailyDate } from './earnings-facts.js';
import { regimeAt } from './desk-regime.js';
import { tapeOf, entryCheck } from './desk-tape.js';
import { nextStop, extremes, scaleStep, insideBar } from './trail.js'; import { recycleLevels, recycler } from './recycle.js';
import { TF_MIN, isIntraday, sessionCut, barSessions } from './timeframes.js'; import { holdEnd, clockHeld } from './hold-clock.js';
/** D8: a fill outside regular hours gives up a wider spread (pre and post x2, overnight x4, D2's probe: overnight quotes are wide). */
export const EXT_SPREAD = Object.freeze({ pre: 2, post: 2, overnight: 4 });
import { costXOf } from './scalp.js'; import { chartTargetAt } from './chart-target.js';
export const STOP_PAD_ATR = 0.25, FALLBACK_STOP_ATR = 2;

/** Rules of an entry block → one yes/no series (all AND, any OR, groups one level deep).
 *  Exported for core/pilot.js: paper runs decide with this same code (live and backtest cannot drift). */
export function entrySeries(S, entry, dir, mirror) {
  const n = S.bars.length, one = (r) => evalRule(S, mirror ? mirrorRule(r) : r, dir);
  const group = (list, and) => {
    const out = new Uint8Array(n).fill(and ? 1 : 0);
    for (const r of list) {
      const s = r && (r.any || r.all) ? group(r.any || r.all, !!r.all) : one(r);
      for (let i = 0; i < n; i++) out[i] = and ? out[i] & s[i] : out[i] | s[i];
    }
    return out;
  };
  const parts = [];
  if (entry.all && entry.all.length) parts.push(group(entry.all, true));
  if (entry.any && entry.any.length) parts.push(group(entry.any, false));
  if (!parts.length) return new Uint8Array(n);
  const out = parts[0];
  for (let p = 1; p < parts.length; p++) for (let i = 0; i < n; i++) out[i] &= parts[p][i];
  return out;
}
const firstRule = (entry) => { const r = (entry.all && entry.all[0]) || (entry.any && entry.any[0]); return r && (r.any || r.all) ? (r.any || r.all)[0] : r; };

/** A daily series lined up on intraday bars as of the session BEFORE each bar
 *  (nothing of the day itself), or on daily bars as of the same bar. */
export function lineUp(bars, daily, values, intraday) {
  const out = new Array(bars.length).fill(null);
  if (!daily || !values) return null;
  if (!intraday) {
    const at = new Map(daily.map((b, i) => [b.t, i]));
    for (let i = 0; i < bars.length; i++) { const j = at.get(bars[i].t); if (j != null) out[i] = values[j]; }
    return out;
  }
  const dates = daily.map((b) => nyClock(b.t + 12 * 3_600_000).date);
  let j = -1, day = '';
  for (let i = 0; i < bars.length; i++) {
    const d = nyClock(bars[i].t).date;
    if (d !== day) { day = d; while (j + 1 < dates.length && dates[j + 1] < d) j++; }
    out[i] = j >= 0 ? values[j] : null;
  }
  return out;
}

/** Closes of `ref` lined up on `bars` by time (null where it has no bar then). */
function closesOn(bars, ref) {
  if (!ref) return null;
  const at = new Map(ref.map((b) => [b.t, b.c]));
  return bars.map((b) => (at.has(b.t) ? at.get(b.t) : null));
}

/**
 * Series contexts for every symbol → { SYM: S } (core/strategy-rules.js seriesContext).
 *   bars       { SYM: Bar[] } on the spec's timeframe
 *   daily      { SYM: Bar[] } daily bars (intraday runs: levels, setups, regime line-up)
 *   bench      the benchmark's bars on the same timeframe (relative strength)
 *   sectorBars { ETF: Bar[] } on the same timeframe; sectorOf { SYM: ETF }
 *   regime     { t, score, label } on daily bars (core/regime.js regimeSeries + times)
 *   breadth    { t, above50 } on daily bars
 *   earnings   { SYM: ['YYYY-MM-DD'] }; rank3m (SYM) → (i) → rank (rs-leader)
 *   htf        { SYM: { tf: Bar[] } } the higher timeframes the rules read (strategy.js timeframesOf; Batch 5 D6); 1d and
 *              1w fall back to `daily` when absent
 *   leader     the spec's leader's bars on the same timeframe (core/leader.js; rules with src 'lead' and lag.ret)
 */
export function buildContexts(spec, { bars = {}, daily = {}, bench = null, sectorBars = {}, sectorOf = {}, regime = null, breadth = null, earnings = {}, rank3m = null, htf = {}, leader = null, lean = null, lastSetupOnly = false, cutSessions = true } = {}) {
  const tf = spec.timeframe, intraday = isIntraday(tf), out = {};
  const regDaily = regime ? regime.t.map((t) => ({ t })) : null;
  // D8: only the bars of the spec's sessions (regular hours unless it names more), its own, its higher timeframes', its leader's.
  // cutSessions false: bars already cut (the bot's are Alpaca IEX, regular hours only; the cut would cost it ~3 ms a tick).
  const sess = sessionsOf(spec), cut = (x, f = tf) => (cutSessions && isIntraday(f) && x ? sessionCut(x, sess) : x);
  const lead = cut(leader);
  for (const sym of Object.keys(bars)) {
    const b = cut(bars[sym]);
    if (!b || !b.length) continue;
    const S = seriesContext(b, {
      tf, symbol: sym, bench: closesOn(b, bench), sector: sectorOf[sym] && sectorBars[sectorOf[sym]] ? closesOn(b, sectorBars[sectorOf[sym]]) : null,
      regime: regime ? { score: lineUp(b, regDaily, regime.score, intraday), label: lineUp(b, regDaily, regime.label, intraday) } : null,
      breadth: breadth ? lineUp(b, breadth.t.map((t) => ({ t })), breadth.above50, intraday) : null,
      earnings: earnings[sym] || null, daily: intraday ? daily[sym] || null : b, htf: htf && htf[sym] ? Object.fromEntries(Object.entries(htf[sym]).map(([k, v]) => [k, cut(v, k)])) : null, lead, lean: lean ? leanOn(b, lean, intraday) : null, lastSetupOnly,
    });
    if (rank3m) S.rank3m = rank3m(sym);
    out[sym] = S;
  }
  return out;
}

/** Which period a bar starts, for rebalancing: its New York week or month. */
const periodOf = (t, kind, intraday) => (kind === 'weekly' ? mondayOf(t) : nyClock(t + (intraday ? 0 : 12 * 3_600_000)).date.slice(0, 7));

/**
 * Run `spec` (already through withDefaults and checkStrategy) →
 *   { trades, equity: [[t, value]], exposure: [[t, open positions]], capital, start, end, symbols }
 *   contexts   buildContexts' result
 *   from, to   ms: bars outside are not traded (the indicators still see the history before `from`)
 *   sectorOf   { SYM: ETF } (each trade's sector)
 *   onProgress ({ share }) about every 5% of the timeline
 *   uncapped   { notional } (shadow only, 2026-12-05 night, Tony: "Do unlimited shadow trades, whatever is being tested,
 *              uncapped"): every signal is taken, no position cap, no cash limit, each position about `notional` dollars
 *   deskRegime core/desk-regime.js deskRegimeSeries(SPY daily) (Batch 5 D4): each trade is labeled with the Desk regime
 *              it opened in, and a spec with `regimes` opens only on the days listed
 *   deskTape   core/desk-tape.js tapeBook(the funds' bars on the spec's intraday frame) (Tony 2026-12-09): each trade is
 *              labeled with ITS TICKER's session (SPY + QQQ + its sector fund, desk-tape.js tapeFunds); an older caller's
 *              deskTapeSeries(SPY) still works (every ticker reads SPY); a spec with `tapes` opens only in those, and a Day or Scalp spec whose
 *              `regimes` leave the day out still opens when the session backs its side (desk-tape.js entryCheck)
 *   caps       { maxPosition, maxDeployed } (Batch 11 E1e, opt-in): the bot's own caps (core/risk-book.js LIMITS, the deployed
 *              cap already cut to the desk's styleShare): no position over maxPosition dollars, open positions together under
 *              maxDeployed. Without it, results are as before (only no leverage).
 *   liquidity  { SYM: costs.liquiditySeries(daily) } (Q2; F12, 2026-12-22): a fill slips the half-spread and impact as of the session BEFORE it (liquidityAt), never under the spec's cents
 * Trade = { symbol, sector, side, entryT, entry, exitT, exit, shares, pnl, ret, r, bars, reason, regime, deskRegime, deskTape, stop, stop0, target }
 *   (stop = where the stop ended, stop0 = where it started: they differ when `exit.trail` moved it, core/trail.js)
 *   legs, banked (exit.recycle, core/recycle.js): how many times it was held, and that it ended sold at a checkpoint
 *   reason: stop | target | time | rule | session | end | banked;  r = pnl over the risk taken (null with no stop)
 */
export function simulate(spec, { contexts, from = -Infinity, to = Infinity, asOf = Infinity, sectorOf = {}, capital = CAPITAL, onProgress = null, uncapped = null, liquidity = null, deskRegime = null, deskTape = null, caps = null } = {}) {
  const syms = Object.keys(contexts), intraday = isIntraday(spec.timeframe), day = spec.horizon === 'day';
  const shortDay = spec.v === STRATEGY_V2 && day && spec.side === 'short' && intraday;
  const barMinutes = TF_MIN[spec.timeframe], barMs = barMinutes * 60_000;
  const { start: entryStart, end: entryEnd } = spec.window || DAY_WINDOW;
  const windowStart = hhmm(entryStart), windowEnd = hhmm(entryEnd);
  const halfDays = new Map(), clocks = new Map();
  function shortClock(t) {
    if (clocks.has(t)) return clocks.get(t);
    const { date, minutes } = nyClock(t), year = Number(date.slice(0, 4));
    if (!halfDays.has(year)) halfDays.set(year, nyseHalfDays(year));
    const cutoff = flattenMinute('short', { half: halfDays.get(year).has(date), flattenBy: spec.flattenBy });
    const end = t + barMinutes * 60_000;
    const bar = { date, end, usable: minutes >= OPEN && minutes + barMinutes <= cutoff && end <= asOf,
      entry: minutes >= windowStart && minutes < windowEnd,
      last: minutes + 2 * barMinutes > cutoff, cutoffPassed: asOf >= t + (cutoff - minutes) * 60_000 };
    clocks.set(t, bar);
    return bar;
  }
  const ex = (spec.exit && spec.exit.any) || [];
  const trail = spec.exit && Array.isArray(spec.exit.trail) && spec.exit.trail.length ? spec.exit.trail : null;
  const chand = trail && trail.find((t) => t.kind === 'chandelier'), so = (spec.exit && spec.exit.scaleOut) || null, rc = (spec.exit && spec.exit.recycle) || null;
  const stopX = ex.find(isStop), targetX = ex.find(isTarget), timeX = ex.find(isTime), ruleX = ex.filter((x) => !isStop(x) && !isTarget(x) && !isTime(x));
  const slip = ((spec.costs && spec.costs.slippageCents) || 0) / 100, fees = !spec.costs || spec.costs.fees !== 'none';
  const sides = spec.side === 'both' ? ['long', 'short'] : [spec.side];
  const lead = firstRule(spec.entry || {});
  const atClose = spec.entryAt === 'close' && !intraday, outAtOpen = !!(timeX && timeX.at === 'open');
  const ext = intraday && sessionsOf(spec).some((x) => x !== 'regular');   // D8: extended sessions: limit-only, wider spread
  // D8: the entry window binds every intraday entry (the bot's risk book refuses one outside it, long or short), at the fill.
  const winOn = intraday && !!spec.window, inWindow = (t) => { const m = nyClock(t).minutes; return m >= windowStart && m < windowEnd; };
  // 2027-01-02: an intraday time limit is kept by the clock, as the bot keeps it (core/hold-clock.js): a stock that skips bars
  // is sold on time, at the first price after it. Bars outside a regular session (extended hours) are counted, as before.
  const limited = timeX && clockHeld(spec);
  const dueOf = (t, inside) => { if (!limited) return null; const m = nyClock(t).minutes - OPEN; return holdEnd(spec.timeframe, timeX.bars, inside ? t + barMs : t, { first: OPEN + ((m % barMinutes) + barMinutes) % barMinutes, strict: !inside }); };
  let xNow = 1, tNow = -Infinity;   // the spread multiplier and the time of the bar being filled

  // Per symbol: entries per side, exit rules per side, ATR, the session's last bar.
  const P = {};
  for (const sym of syms) {
    const S = contexts[sym], n = S.bars.length;
    const entry = {}, exitR = {};
    for (const side of sides) {
      const mirror = spec.side === 'both' && side === 'short';
      entry[side] = entrySeries(S, spec.entry || {}, side, mirror);
      exitR[side] = ruleX.length ? entrySeries(S, { any: ruleX }, side, mirror) : null;
    }
    const lastOfSession = new Uint8Array(n);
    if (day && !shortDay) for (let i = 0; i < n; i++) lastOfSession[i] = i === n - 1 || tradeDate(S.t[i + 1]) !== tradeDate(S.t[i]) ? 1 : 0;   // D8: the 20:00 trade date
    P[sym] = { S, entry, exitR, atr: atr(S.bars, 14), lastOfSession, ptr: 0, xs: ext ? barSessions(S.bars).map((x) => EXT_SPREAD[x] || 1) : null,
      sup: stopX && stopX.stop === 'level' ? series(S, 'level.nearestSupport') : null, res: (stopX && stopX.stop === 'level') || (targetX && targetX.target === 'level') ? series(S, 'level.nearestResistance') : null };
    if (targetX && targetX.target === 'level' && !P[sym].sup) P[sym].sup = series(S, 'level.nearestSupport');
    if (chand) { const x = extremes(S.bars, chand.length || 22); P[sym].hiN = x.hi; P[sym].loN = x.lo; }
    if (stopX && stopX.stop === 'setup' && setupOf(spec.entry)) { P[sym].inv = {}; for (const side of sides) P[sym].inv[side] = setupInvalid(S, setupOf(spec.entry), side); }
  }

  const times = [...new Set(syms.flatMap((s) => contexts[s].t.filter((t) => t >= from && t < to)))].sort((a, b) => a - b);
  for (const sym of syms) { const t = contexts[sym].t; let p = 0; while (p < t.length && t[p] < from) p++; P[sym].ptr = p; }

  let cash = capital, unpriced = 0;
  const lastShortMark = new Map();
  const pos = new Map(), wait = new Map(), pendIn = new Map(), pendOut = new Set(), lastClose = new Map(), trades = [], equity = [], exposure = [];
  const slipCents = (spec.costs && spec.costs.slippageCents) || 0, notional = uncapped ? uncapped.notional : capital / Math.max(1, spec.maxPositions || 1);
  // D6: a scalp pays every fill's slippage x1.5 (core/scalp.js costXOf), as the Gate judges it.
  const costX = costXOf(spec), slipOf = (sym, px) => { const l = liquidity && liquidity[sym] ? liquidityAt(liquidity[sym], tNow, { daily: !intraday }) : null; return costX * xNow * (l ? slipPerShare(px, l, { slippageCents: slipCents, notional }) : slip); };
  const feeOf = (side, k, px, sym) => feesOf(side, k, px, centAt(liquidity && liquidity[sym], tNow, { daily: !intraday }));
  const buy = (px, sym) => px + slipOf(sym, px), sell = (px, sym) => Math.max(0.0001, px - slipOf(sym, px));

  function close(sym, px, t, reason, late = false) {
    const q = pos.get(sym), long = q.side === 'long';
    const fill = long ? sell(px, sym) : buy(px, sym);
    const fee = long ? (fees ? feeOf('sell', q.shares, fill, sym) : 0) : 0;
    if (long) cash += q.shares * fill - fee; else cash -= q.shares * fill;
    const pnl = (long ? fill - q.entry : q.entry - fill) * q.shares - fee - q.entryFee + q.realized;
    if (q.legs) return void (pos.delete(sym), pendOut.delete(sym), record(sym, q, fill, t, reason, pnl));
    trades.push({ symbol: sym, sector: sectorOf[sym] || null, side: q.side, entryT: q.entryT, entry: q.entry, exitT: t, exit: fill, shares: q.shares,
      pnl, ret: pnl / (q.entry * (q.full || q.shares)), r: q.riskPS > 0 ? pnl / (q.riskPS * (q.full || q.shares)) : null, bars: q.bars, reason, ...(late ? { late } : {}), ...(q.full ? { part: q.full - q.shares, partAt: q.partAt } : {}), regime: q.regime, deskRegime: q.deskRegime, deskTape: q.deskTape, stop: q.stop, stop0: q.stop0, target: q.target,
      // Q3: the worst and best the trade saw while open, in R (MAE/MFE; null with no stop).
      maeR: q.riskPS > 0 ? Math.max(0, (long ? q.entry - q.lo : q.hi - q.entry) / q.riskPS) : null,
      mfeR: q.riskPS > 0 ? Math.max(0, (long ? q.hi - q.entry : q.entry - q.lo) / q.riskPS) : null });
    pos.delete(sym);
    pendOut.delete(sym);
  }
  const { record, bank, endWait, waitBar, idle, raise } = recycler({ rc, pos, wait, pendOut, trades, lastClose, sectorOf, buy, sell, uncapped, feeOf: fees ? feeOf : () => 0, pay: (x) => { cash += x; }, free: () => free(), intrabar: (...a) => intrabar(...a) });
  function targetShares(px, riskPS, eq) {
    if (uncapped) return Math.max(1, Math.floor(uncapped.notional / px));
    const k = spec.sizing.kind, v = riskValueOf(spec.sizing);
    let sh = k === 'equal' ? eq / spec.maxPositions / px : k === 'percent' ? eq * v / 100 / px : riskPS > 0 ? eq * v / 100 / riskPS : 0;
    sh = Math.min(sh, eq / px);   // no leverage
    if (caps && caps.maxPosition > 0) sh = Math.min(sh, caps.maxPosition / px);   // E1e: the bot's position cap
    return Math.floor(sh);
  }
  function open(sym, side, b, iSig, eq, iBar, at = b.o) {
    // D4: a spec with `regimes` opens only on days whose Desk regime (as of the previous close) is listed; since
    // 2026-12-09 the session so far (the ticker's funds' bars closed by this fill) can open a Day or Scalp trade the regime leaves out.
    const dreg = deskRegime ? regimeAt(deskRegime, b.t) : null, dtape = tapeOf(deskTape, sym, b.t);
    if ((spec.regimes && deskRegime) || spec.tapes) { if (!entryCheck(spec, side, dreg, dtape).ok) return false; }
    const p = P[sym], a = p.atr[iSig], long = side === 'long', sgn = long ? 1 : -1;
    if (spec.earningsBlackout !== false && p.S.reports && reportSoon(p.S.reports, intraday ? nyClock(b.t).date : dailyDate(b.t))) return false;   // Batch 22: the bot's own blackout (reports are held only for rules that read them)
    const px = long ? buy(at, sym) : sell(at, sym);
    let stop = null;
    if (stopX) {
      if (stopX.stop === 'atr' && a) stop = px - sgn * stopX.value * a;
      else if (stopX.stop === 'percent') stop = px * (1 - sgn * stopX.value / 100);
      else if (stopX.stop === 'level') { const lv = long ? p.sup && p.sup[iSig] : p.res && p.res[iSig]; stop = lv != null && a ? lv - sgn * STOP_PAD_ATR * a : a ? px - sgn * FALLBACK_STOP_ATR * a : null; }
      else if (stopX.stop === 'setup') { const lv = p.inv && p.inv[side] ? p.inv[side][iSig] : NaN; stop = Number.isFinite(lv) ? lv : a ? px - sgn * FALLBACK_STOP_ATR * a : null; }
      if (stop != null && (long ? stop >= px : stop <= px)) stop = null;
    }
    if (shortDay && !(stop > px)) return false;
    const riskPS = stop != null ? Math.abs(px - stop) : 0;
    let target = null;
    if (targetX) {
      if (targetX.target === 'r' && riskPS > 0) target = px + sgn * targetX.value * riskPS;
      else if (targetX.target === 'percent') target = px * (1 + sgn * targetX.value / 100);
      else if (targetX.target === 'level') { const lv = long ? p.res && p.res[iSig] : p.sup && p.sup[iSig]; if (lv != null && (long ? lv > px : lv < px)) target = lv; }
    }
    target = chartTargetAt(spec, p.S.bars, iSig, { side, entry: px, stop, target, atr: a });   // opt-in exit.chartTarget (core/chart-target.js)
    let shares = targetShares(px, riskPS, eq);
    if (!uncapped) shares = Math.min(shares, Math.floor(free() / px));
    if (caps && caps.maxDeployed > 0) { let used = 0; for (const q of pos.values()) used += q.shares * q.entry; shares = Math.min(shares, Math.floor(Math.max(0, caps.maxDeployed - used) / px)); }   // E1e: the deployed cap
    if (shares < 1) return false;
    const entryFee = !long && fees ? feeOf('sell', shares, px, sym) : 0;
    if (long) cash -= shares * px; else cash += shares * px - entryFee;
    const reg = p.S.regime && p.S.regime.label ? p.S.regime.label[iSig] : null;
    lastClose.set(sym, at);   // marked at its fill until this bar closes
    pos.set(sym, { side, shares, entry: px, entryT: b.t, ie: iBar, due: dueOf(b.t, false), stop, target, riskPS, bars: 0, entryFee: long ? 0 : entryFee, realized: 0, regime: reg, deskRegime: dreg, deskTape: dtape ? dtape.label : null, hi: px, lo: px, stop0: stop, ...(rc && stop != null && target != null ? { step: 0, levels: recycleLevels({ side, entry: px, stop, target }, rc) } : {}) });
    return true;
  }
  /** Stop and target inside bar b (the stop first; a gap through either fills at the open). `inside` (F13, trail.js insideBar): filled inside b, only its stop. */
  function intrabar(sym, b, inside = false) {
    const q = pos.get(sym);
    if (!q) return;
    if (inside) return void (insideBar(q, b) && close(sym, q.stop, b.t, 'stop'));
    const long = q.side === 'long';
    // The excursion stops where the exit fills (a stop or target inside the bar caps what the trade saw).
    const capHi = !long && q.stop != null ? Math.min(b.h, Math.max(q.stop, b.o)) : long && q.target != null ? Math.min(b.h, Math.max(q.target, b.o)) : b.h;
    const capLo = long && q.stop != null ? Math.max(b.l, Math.min(q.stop, b.o)) : !long && q.target != null ? Math.max(b.l, Math.min(q.target, b.o)) : b.l;
    if (capHi > q.hi) q.hi = capHi;
    if (capLo < q.lo) q.lo = capLo;
    if (q.stop != null && (long ? b.o <= q.stop : b.o >= q.stop)) return close(sym, b.o, b.t, 'stop');
    if (q.stop != null && (long ? b.l <= q.stop : b.h >= q.stop)) return close(sym, q.stop, b.t, 'stop');
    if (so && !q.full) { const k = scaleStep(q, b, so, long ? (px) => sell(px, sym) : (px) => buy(px, sym), fees ? (x, k, px) => feeOf(x, k, px, sym) : null); if (k) cash += long ? k.k * k.fill - k.fee : -k.k * k.fill; }   // AQ7
    if (q.levels && bank(sym, b)) return;   // exit.recycle: the checkpoint, before the target
    if (q.target != null && (long ? b.o >= q.target : b.o <= q.target)) return close(sym, b.o, b.t, 'target');
    if (q.target != null && (long ? b.h >= q.target : b.l <= q.target)) return close(sym, q.target, b.t, 'target');
  }
  // Cash that can open a position: a short's proceeds are not spendable, and its
  // value is held again as collateral (no leverage either way).
  const free = () => { let held = 0; for (const [sym, q] of pos) if (q.side === 'short') held += 2 * q.shares * (lastClose.get(sym) || q.entry); return cash - held; };
  const value = () => { let v = cash; for (const [sym, q] of pos) { const c = lastClose.get(sym); v += (q.side === 'long' ? 1 : -1) * q.shares * c; } return v; };

  let prevPeriod = null, eqPrev = capital, nextTick = 0;
  for (let d = 0; d < times.length; d++) {
    const T = times[d], here = [];
    xNow = 1; tNow = T;
    for (const sym of syms) { const p = P[sym]; if (p.ptr < p.S.t.length && p.S.t[p.ptr] === T) here.push([sym, p.ptr]); }
    const shortBar = shortDay ? shortClock(T) : null;
    if (shortBar && !shortBar.usable) {
      for (const [sym] of here) { pendIn.delete(sym); if (wait.has(sym)) endWait(sym); P[sym].ptr++; }
      continue;
    }
    // Rebalance at the open of a new week or month.
    if (spec.rebalance && spec.rebalance !== 'none') {
      const per = periodOf(T, spec.rebalance, intraday);
      if (prevPeriod != null && per !== prevPeriod) for (const [sym, i] of here) {
        const q = pos.get(sym);
        if (!q) continue;
        const b = P[sym].S.bars[i], want = targetShares(b.o, q.riskPS, eqPrev), diff = want - q.shares;
        if (!diff || want < 1) continue;
        const long = q.side === 'long', grow = diff > 0, px = long === grow ? buy(b.o, sym) : sell(b.o, sym), k = Math.abs(diff);
        if (grow && k * px > free()) continue;
        const fee = (long && !grow) || (!long && grow) ? (fees ? feeOf('sell', k, px, sym) : 0) : 0;
        if (long) cash += grow ? -k * px : k * px - fee; else cash += grow ? k * px - fee : -k * px;
        if (grow) { q.entry = (q.entry * q.shares + px * k) / (q.shares + k); q.entryFee += fee; }
        else q.realized += (long ? px - q.entry : q.entry - px) * k - fee;   // the trimmed shares' result stays on the trade
        q.shares = want;
      }
      prevPeriod = per;
    }
    // Exits at the open (a rule that fired at the last close), then stops and targets.
    for (const [sym, i] of here) {
      const b = P[sym].S.bars[i], q = pos.get(sym);
      xNow = P[sym].xs ? P[sym].xs[i] : 1;
      if (q && pendOut.has(sym)) close(sym, b.o, T, 'rule');
      else if (q && (q.due != null ? T >= q.due : outAtOpen && i - q.ie >= timeX.bars)) close(sym, b.o, T, 'time', true);
      else if (wait.has(sym)) { if (wait.get(sym).due != null && T >= wait.get(sym).due) endWait(sym); else waitBar(sym, b); }
      else intrabar(sym, b);
    }
    // Entries signalled at the last close, the strongest first.
    const cands = here.filter(([sym]) => pendIn.has(sym) && !pos.has(sym) && !wait.has(sym)).map(([sym, i]) => ({ sym, i, ...pendIn.get(sym) })).sort((x, y) => y.rank - x.rank || x.sym.localeCompare(y.sym));
    // A signal is good for its symbol's NEXT bar only (other symbols' times in between do not count).
    for (const [sym] of here) pendIn.delete(sym);
    for (const c of cands) {
      if (!uncapped && pos.size + wait.size >= spec.maxPositions) break;
      const b = P[c.sym].S.bars[c.i];
      if (shortBar && (!shortBar.entry || shortClock(P[c.sym].S.t[c.iSig]).date !== shortBar.date)) continue;
      // D8: outside regular hours an entry is a limit at the signal's close: no fill unless the bar trades through it.
      if (winOn && !shortBar && !inWindow(b.t)) continue;
      let at = b.o;
      xNow = P[c.sym].xs ? P[c.sym].xs[c.i] : 1;
      if (xNow > 1) { const lim = P[c.sym].S.c[c.iSig]; if (c.side === 'long' ? b.l > lim : b.h < lim) continue; at = c.side === 'long' ? Math.min(b.o, lim) : Math.max(b.o, lim); }
      if (open(c.sym, c.side, b, c.iSig, eqPrev, c.i, at)) { const inside = at !== b.o; if (inside) Object.assign(pos.get(c.sym), { inside: b.t, due: dueOf(b.t, true) }); intrabar(c.sym, b, inside); }
    }
    const atCloseIn = [];
    // The close: time and session exits, then tomorrow's signals.
    for (const [sym, i] of here) {
      const p = P[sym], b = p.S.bars[i];
      xNow = p.xs ? p.xs[i] : 1;
      lastClose.set(sym, b.c);
      if (shortBar) lastShortMark.set(sym, shortBar.end);
      if (wait.has(sym)) { idle(sym, { due: timeX ? timeX.bars : Infinity, by: T + barMs, end: shortBar ? shortBar.last : day && p.lastOfSession[i], exit: p.exitR, entry: p.entry, i }); p.ptr++; continue; }   // exit.recycle: sold, waiting
      const q = pos.get(sym);
      if (q) {
        const unread = q.inside === T;   // F13: the bar it filled inside is not read (trail.js afterFill): no bar of hold, trail or exit signal
        if (!unread) q.bars++;
        // D5: the trail moves the stop at this close, from this bar; it applies from the next bar (core/trail.js).
        if (!unread && trail && q.stop != null && q.riskPS > 0) { const n = nextStop({ side: q.side, entry: q.entry, risk: q.riskPS, stop: q.stop, hi: q.hi, lo: q.lo }, trail, { atr: p.atr[i], hiN: p.hiN && p.hiN[i], loN: p.loN && p.loN[i] }, b.c); if (n.why) q.stop = n.stop; }
        if (q.raise != null) raise(q, b.c);   // exit.recycle 'hold'
        if (timeX && !outAtOpen && (q.due != null ? T + barMs >= q.due : q.bars >= timeX.bars)) close(sym, b.c, shortBar?.end ?? T, 'time');
        else if (shortBar?.last) close(sym, b.c, shortBar.end, 'session');
        else if (shortBar?.cutoffPassed && (i + 1 >= p.S.t.length || p.S.t[i + 1] >= to ||
          shortClock(p.S.t[i + 1]).date !== shortBar.date || !shortClock(p.S.t[i + 1]).usable)) {
          unpriced++;
          close(sym, b.c, shortBar.end, 'unpriced');
        } else if (!shortDay && day && p.lastOfSession[i]) close(sym, b.c, T, 'session');
        else if (!unread && p.exitR[q.side] && p.exitR[q.side][i]) pendOut.add(sym);
      } else if (!(day && p.lastOfSession[i]) && !shortBar?.last) {
        for (const side of sides) if (p.entry[side][i]) {
          const m = marginOf(p.S, side === 'short' && spec.side === 'both' ? mirrorRule(lead) : lead, i);
          if (atClose) atCloseIn.push({ sym, i, side, iSig: i, rank: m });
          else pendIn.set(sym, { side, iSig: i, rank: m });
          break;
        }
      }
      p.ptr++;
    }
    // Entries at this close (entryAt 'close'), the strongest first; a position opened here has no bar of its own yet.
    atCloseIn.sort((x, y) => y.rank - x.rank || x.sym.localeCompare(y.sym));
    for (const c of atCloseIn) {
      if (!uncapped && pos.size + wait.size >= spec.maxPositions) break;
      const b = P[c.sym].S.bars[c.i];
      open(c.sym, c.side, b, c.iSig, eqPrev, c.i, b.c);
    }
    eqPrev = value();
    equity.push([T, eqPrev]);
    exposure.push([T, pos.size]);
    if (onProgress && d >= nextTick) { onProgress({ share: d / times.length }); nextTick = d + Math.max(1, Math.floor(times.length / 20)); }
  }
  xNow = 1; tNow = times.length ? times[times.length - 1] : tNow;
  for (const sym of [...wait.keys()]) endWait(sym);
  for (const sym of pos.keys()) {
    close(sym, lastClose.get(sym), shortDay ? lastShortMark.get(sym) : times.at(-1), 'end');
  }
  if (equity.length) { eqPrev = value(); equity[equity.length - 1] = [equity[equity.length - 1][0], eqPrev]; }
  return { trades, equity, exposure, capital, unpriced, start: times[0] == null ? null : times[0], end: times.length ? times[times.length - 1] : null, symbols: syms.length };
}
export { holdCurve } from './hold-curve.js';

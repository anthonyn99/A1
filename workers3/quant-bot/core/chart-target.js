// COPY of A1-Priv TradeHub/core/chart-target.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the chart-read take-profit (2026-12-14, Tony: "WMT 52wk high is 134, 140 is a very unrealistic TP target
// ... it should read the charts to find nearer resistance levels or cleaner targets"). Pure.
//
// A strategy's target is a rule (2 R, 8%, ...). R comes from the stop, and an ATR stop can be wide, so 2 R can sit past
// every level the stock has turned at for a year: WMT's 2 R was $140.72 over a $135 52-week high. This module puts the
// target in front of the first WALL the chart shows between the price and that target, so the trade leaves at a level
// price is likely to reach and stall at:
//   a wall    = a resistance (support, for a short) from core/levels.js that is Strong, or Medium and broken at most
//               once (a level price keeps going through is no wall), and the 52-week high (low): the line every
//               holder of the past year who bought higher is waiting at.
//   the aim   = a line: CT_PAD_ATR under it (a limit just in front fills before the turn); a zone: its near edge,
//               or the first price inside it that still clears the floor.
//   the floor = the least a move must offer: max(CT_MIN_ATR ATR, CT_MIN_R R) past the entry, and CT_PAD_ATR past the
//               price now (a held trade never gets a take-profit it would hit at once). A wall nearer than the floor is
//               passed over: the next one decides.
// The target only ever comes IN (never past the rule's own target). With no wall before the rule's target, it stays.
// Daily strategies only. The backtest (core/simulate.js) and the bot (core/live-signal.js candidate) apply it at the entry,
// the same way, from the levels as of the signal bar.
//
// OPT-IN (exit.chartTarget: true, or the walls it reads: 'all', 'strong', 'year'). It was tested as the default first, on
// every daily library variant plus Helios's live daily strategies, under a rule written before the run
// (tools/strat/chart-target-ab.mjs, results in docs/TradeHub/quant/chart-target-ab*.json): every wall set won more trades
// and held them about half as long, and every one lowered the Sharpe in at least 14 of 18 pairs and the held-back
// expectancy (all walls 1.50 -> 1.10 $/trade; Strong + 52-week 0.77; 52-week only 0.69). The far target is what catches
// the runners that pay for the losers, and the time exit is what ends the rest. So it is a choice a Scout can propose
// for a strategy built around quick exits, judged by the Gate like any exit, never a blanket change.
import { levels } from './levels.js';
import { toWeekly } from './weekly.js';
import { prepSwing, levelsAsOf } from './detect-swing.js';

export const CT_PAD_ATR = 0.1, CT_MIN_ATR = 0.5, CT_MIN_R = 0.25, CT_YEAR = 252;
const r2 = (x) => Math.round(x * 100) / 100;

/** Is this level a wall a target should stop in front of? */
export const isWall = (l, walls = 'all') => !!l && walls !== 'year' && (l.rank === 'Strong' || (walls === 'all' && l.rank === 'Medium' && (l.breaks || 0) <= 1));
/** Which walls count: 'all' (Strong, and Medium broken at most once), 'strong' (Strong only), 'year' (the 52-week extreme only). Each adds the 52-week extreme. */
export const WALL_SETS = ['all', 'strong', 'year'];

/** Is the chart-read target on for this spec (opt-in: exit.chartTarget true or a wall set)? */
export const chartTargetOn = (spec) => !!(spec && spec.exit && (spec.exit.chartTarget === true || WALL_SETS.includes(spec.exit.chartTarget)));
/** The wall set a spec reads ('all' for true). */
export const wallSetOf = (spec) => (WALL_SETS.includes(spec && spec.exit && spec.exit.chartTarget) ? spec.exit.chartTarget : 'all');

/** The walls past `from` on the target's side, nearest first → [{ lo, hi, kind, name, why }]. lv = levels() output;
 *  daily = the daily bars it came from (for the 52-week extreme). */
export function wallsOf(lv, { side, from, daily = [], walls = 'all' }) {
  const long = side !== 'short', out = [];
  for (const l of (long ? lv.resistances : lv.supports) || []) {
    if (!isWall(l, walls)) continue;
    const lo = l.kind === 'zone' ? l.lo : l.price, hi = l.kind === 'zone' ? l.hi : l.price;
    if (long ? hi <= from : lo >= from) continue;
    out.push({ lo, hi, kind: l.kind, name: l.name, why: `${l.rank.toLowerCase()} ${l.kind === 'zone' ? 'zone' : 'level'} ${l.kind === 'zone' ? '$' + lo.toFixed(2) + '-' + hi.toFixed(2) : '$' + lo.toFixed(2)} (${l.touches} touches)` });
  }
  const year = daily.slice(-CT_YEAR);
  if (year.length >= 20) {
    const ext = long ? Math.max(...year.map((b) => b.h)) : Math.min(...year.map((b) => b.l));
    if (long ? ext > from : ext < from) out.push({ lo: ext, hi: ext, kind: 'line', name: long ? '52wH' : '52wL', why: `the 52-week ${long ? 'high' : 'low'} $${ext.toFixed(2)}` });
  }
  return out.sort((a, b) => long ? a.lo - b.lo : b.hi - a.hi);
}

/**
 * The target after reading the chart → { target, was, wall } when it moves in, else null (keep the rule's target).
 * p = { side, entry, stop, target, price = entry, atr }; lv = levels() as of the bar the decision is made on; daily = its bars.
 */
export function chartTarget(p, lv, daily = [], { walls = 'all' } = {}) {
  const long = p.side !== 'short', sgn = long ? 1 : -1, risk = Math.abs(p.entry - p.stop), a = p.atr > 0 ? p.atr : lv && lv.atr;
  if (!lv || !(a > 0) || !(risk > 0) || !(p.target > 0) || !(sgn * (p.target - p.entry) > 0)) return null;
  const price = p.price > 0 ? p.price : p.entry, pad = CT_PAD_ATR * a;
  const floor = long ? Math.max(p.entry + Math.max(CT_MIN_ATR * a, CT_MIN_R * risk), price + pad)
    : Math.min(p.entry - Math.max(CT_MIN_ATR * a, CT_MIN_R * risk), price - pad);
  for (const w of wallsOf(lv, { side: p.side, from: price, daily, walls })) {
    let aim;
    if (w.kind === 'zone') {
      aim = long ? Math.max(w.lo, floor) : Math.min(w.hi, floor);
      if (long ? aim > w.hi - pad : aim < w.lo + pad) continue;      // the floor is past the zone: the next wall decides
    } else {
      aim = w.lo - sgn * pad;
      if (long ? aim < floor : aim > floor) continue;
    }
    aim = r2(aim);
    return sgn * (p.target - aim) > 0.005 ? { target: aim, was: p.target, wall: w } : null;   // the wall is past the rule's target: keep it
  }
  return null;
}

/** Levels from daily bars (the bot's one call per decision; the backtest reads its cached levelsAsOf instead). */
export const levelsOfDaily = (daily) => (daily && daily.length >= 30 ? levels({ daily, weekly: toWeekly(daily) }) : null);

/** Plain words for a moved target: "target $131.82, in front of the medium zone $131.82-133.37 (4 touches); the 2 R target was $140.72". */
export const chartTargetText = (ct) => ct ? `target $${ct.target.toFixed(2)}, in front of the ${ct.wall.why}; the rule's target was $${Number(ct.was).toFixed(2)}` : '';

/** The backtest's entry (core/simulate.js open): the target for daily bar i of `bars` → the rule's target, or the
 *  chart-read one when the spec opts in. Levels as of bar i, from the cached daily prep (detect-swing.js levelsAsOf). */
export function chartTargetAt(spec, bars, i, p) {
  if (p.target == null || p.stop == null || !spec || spec.timeframe !== '1d' || !chartTargetOn(spec)) return p.target;
  const ct = chartTarget(p, levelsAsOf(prepSwing(bars), i), bars.slice(Math.max(0, i - CT_YEAR + 1), i + 1), { walls: wallSetOf(spec) });
  return ct ? ct.target : p.target;
}

// COPY of A1-Priv TradeHub/core/live-eval.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The bot's last-bar evaluator (docs/TradeHub/quant/n4-01.md, "The windowed last-bar
// evaluator"). The bot needs each rule's value on the NEWEST bar only; N0 measured the
// full-series engine at ~32 ms of Worker CPU for 40 symbols x 400 bars. So the SAME code as
// the backtest (simulate.js entrySeries) runs on a window just long enough for every
// indicator to have converged, and the test proves it agrees with the full series. Pure.
//
//   warmupOf(spec)                      bars the window needs (before session alignment): the longest look-back + 2;
//                                       day setups 21 whole sessions (their volume baseline)
//   windowStart(bars, need, intraday)   where the window starts: `need` bars back, moved to a session's first bar
//                                       and never later than the previous session's first bar (VWAP, gaps)
//   evalLast(spec, bars, { daily, bench, regime, htf, lead, side, rules }) → { fire: bool, i, from }   rules: 'entry' | 'exit'
//                                       bench = SPY's bars (relative strength), regime = { t, score, label } (daily)
//                                       htf = { tf: Bar[] } the higher timeframes the rules read (Batch 5 D6)
//                                       lead = the leader's bars on the same timeframe (core/leader.js)
import { rulesOf, isStop, isTarget, isTime } from './strategy.js';
import { isIntraday } from './timeframes.js';
import { argsOf, INDICATORS } from './strategy-rules.js';
import { buildContexts, entrySeries } from './simulate.js';
import { nyClock } from './clock.js';
import { RULE_DAY_SETUPS as DAY_SETUPS } from './detect-day.js';
import { KNOWN_FOR } from './earnings-facts.js';

export const MIN_WINDOW = 30, SWING_SETUP_WINDOW = 260;   // no upper cap: a cut window would change the answer
// Day setups rate volume against the same minute of the last 20 sessions (indicators.js relVolumeIntraday), so they
// need 21 whole sessions. N4 carries that baseline from a once-a-day computation instead (n4-01.md); until then the
// window is honest and long.
export const DAY_SETUP_SESSIONS = 21, BARS_PER_SESSION = { '1m': 390, '2m': 195, '5m': 78, '15m': 26, '30m': 13, '1h': 7, '2h': 4, '4h': 2 };
const EARNINGS_WINDOW = KNOWN_FOR + 5;
// Smoothed indicators (EMA-style recursion) carry their whole past; x4 their length leaves < e^-8 of the start in them.
const SMOOTHED = new Set(['ema', 'rsi', 'atr', 'adx']);

/** The look-back one rule reference needs. */
function needOf(r, tf, dayVolume) {
  if (r.setup != null) return DAY_SETUPS.includes(r.setup) && isIntraday(tf) ? (dayVolume ? 82 : DAY_SETUP_SESSIONS * (BARS_PER_SESSION[tf] || 78)) : SWING_SETUP_WINDOW;
  if (!r.ind) return 0;
  if (INDICATORS[r.ind] && INDICATORS[r.ind].needs === 'earnings') return isIntraday(tf) ? 0 : EARNINGS_WINDOW;   // the bar that reacted to the report
  if (r.ind === 'streak') return Infinity;   // a run of up or down closes has no fixed length
  const a = argsOf(r.ind, r.args);
  if (r.ind.startsWith('macd')) return ((a[1] || 26) + (a[2] || 9)) * 4;
  if (r.ind === 'adx') return (a[0] || 14) * 8;   // smoothed twice
  const n = typeof a[0] === 'number' ? a[0] : 0;
  const extra = (r.op === 'rising' || r.op === 'falling') && typeof r.than === 'number' ? r.than : 0;
  return (SMOOTHED.has(r.ind) ? n * 4 : n) + extra + (r.op === 'crossesAbove' || r.op === 'crossesBelow' ? 1 : 0);
}

/** Bars the window needs for every rule of `spec` to read as it would on the full history. */
export function warmupOf(spec, { dayVolume = false } = {}) {
  let need = 14 * 4;   // the ATR(14) every stop and size reads
  let setupNeed = 0;
  for (const r of rulesOf(spec)) { const x = needOf(r, spec.timeframe, dayVolume); if (r.setup != null) setupNeed = Math.max(setupNeed, x); else need = Math.max(need, x); }
  return Math.max(setupNeed, MIN_WINDOW, need + 2);
}

// Tony 2026-12-21 ("doesn't matter if price history too little"): a symbol with fewer bars than warmupOf asks (a new
// listing: ANT, DRAM, SKHY, SPCX skipped every daily strategy from Dec 7) is still read. fitSpec keeps every rule whose
// raw look-back fits (a smoothed one just settles less) and shrinks the length of each one that does not to the bars
// there are, so "above the 200-day average" reads "above its average since it listed". Under SHORT_FLOOR bars (an ATR(14)
// stop and a 20-bar band need that much) it still skips.
export const SHORT_FLOOR = 20;
const LENGTH_ARGS = new Set(['length', 'fast', 'slow', 'signal']);

/** The bars one rule reference needs to have any value at all (no convergence margin). */
function rawNeedOf(r, a) {
  if (r.ind.startsWith('macd')) return (a[1] || 26) + (a[2] || 9);
  if (r.ind === 'adx') return (a[0] || 14) * 2;
  const n = typeof a[0] === 'number' ? a[0] : 0;
  const extra = (r.op === 'rising' || r.op === 'falling') && typeof r.than === 'number' ? r.than : 0;
  return n + 1 + extra + (r.op === 'crossesAbove' || r.op === 'crossesBelow' ? 1 : 0);
}

/** `spec` with each indicator length cut to fit `have` bars → { spec, cuts: ['sma(200) as sma(148)', ...] }. The spec
 *  comes back unchanged (the same object) when every rule already fits. Pure. */
export function fitSpec(spec, have) {
  const cuts = [];
  const fit = (r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    if (r.any || r.all) { const k = r.any ? 'any' : 'all', list = r[k].map(fit); return list.some((x, i) => x !== r[k][i]) ? { ...r, [k]: list } : r; }
    let out = r;
    if (r.than && typeof r.than === 'object' && !Array.isArray(r.than)) { const t = fit(r.than); if (t !== r.than) out = { ...out, than: t }; }
    const meta = r.ind && INDICATORS[r.ind];
    if (!meta || r.ind === 'streak') return out;
    const a = argsOf(r.ind, r.args);
    if (rawNeedOf(r, a) <= have) return out;
    const b = a.slice(), keys = meta.args.map((x, k) => (LENGTH_ARGS.has(x.name) && typeof b[k] === 'number' ? k : -1)).filter((k) => k >= 0);
    if (!keys.length) return out;
    const f = have / rawNeedOf(r, a);
    for (const k of keys) b[k] = Math.max(meta.args[k].min || 1, Math.floor(b[k] * f));
    for (let guard = 0; rawNeedOf(r, b) > have && guard < 400; guard++) {
      const k = keys.reduce((m, x) => (b[x] > b[m] ? x : m), keys[0]);
      if (b[k] <= (meta.args[k].min || 1)) break;
      b[k]--;
    }
    if (r.ind.startsWith('macd') && b[0] >= b[1]) b[0] = Math.max(meta.args[0].min || 1, b[1] - 1);
    cuts.push(r.ind + '(' + a.filter((x) => typeof x === 'number').join(',') + ') as ' + r.ind + '(' + b.filter((x) => typeof x === 'number').join(',') + ')');
    return { ...out, args: b };
  };
  const entry = fit(spec.entry || {});
  const exitAny = (spec.exit && spec.exit.any) || [];
  const exits = exitAny.map((x) => (isStop(x) || isTarget(x) || isTime(x) ? x : fit(x)));
  if (!cuts.length) return { spec, cuts };
  return { spec: { ...spec, entry, exit: { ...spec.exit, any: exits } }, cuts: [...new Set(cuts)] };
}

/** The window's first bar: `need` back, moved to a session's first bar, with the previous session whole. */
export function windowStart(bars, need, intraday) {
  let s = Math.max(0, bars.length - need);
  if (!intraday || s === 0) return s;
  const day = (i) => nyClock(bars[i].t).date, last = day(bars.length - 1);
  // Back to the first bar of the session that holds bar s.
  while (s > 0 && day(s - 1) === day(s)) s--;
  // The previous session must be whole too (a gap reads its last close; VWAP restarts each session).
  if (day(s) === last) { while (s > 0 && day(s - 1) === last) s--; if (s > 0) { s--; while (s > 0 && day(s - 1) === day(s)) s--; } }
  return s;
}

/** Does the spec's entry (or its exit rules) fire on the last bar of `bars`? `cutSessions` (D8): cut the bars to the spec's
 *  sessions first; off by default, since the bot's bars are Alpaca IEX regular hours already. */
export function evalLast(spec, bars, { daily = null, bench = null, regime = null, htf = null, lead = null, lean = null, earnings = null, side = 'long', rules = 'entry', mirror = false, dayVolume = false, withContext = false, cutSessions = false } = {}) {
  const n = bars.length;
  if (!n) return { fire: false, i: -1, from: 0 };
  const intraday = isIntraday(spec.timeframe);
  const from = windowStart(bars, warmupOf(spec, { dayVolume }), intraday), win = from ? bars.slice(from) : bars;
  const ctx = buildContexts(spec, { bars: { X: win }, daily: daily ? { X: daily } : {}, bench, regime, htf: htf ? { X: htf } : {}, leader: lead, lean, earnings: earnings ? { X: earnings } : {}, lastSetupOnly: true, cutSessions }).X;
  const block = rules === 'exit' ? { any: ((spec.exit && spec.exit.any) || []).filter((x) => !isStop(x) && !isTarget(x) && !isTime(x)) } : spec.entry || {};
  const s = entrySeries(ctx, block, side, mirror);
  return { fire: !!s[win.length - 1], i: n - 1, from, ...(withContext ? { context: ctx } : {}) };
}

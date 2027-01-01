// COPY of A1-Priv TradeHub/core/indicator-rules.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Batch 11 E5 (docs/TradeHub/cortex-evolve.md): the rule names of the indicators added to core/indicators.js, so a
// Scout's spec, Iris's strategist, the backtest and the bot can all use them (core/strategy-rules.js spreads these into
// INDICATORS; the charts draw the same maths, ui/chart-indicators.js). Every one is made from the bars alone, so a
// higher-timeframe reference may read it too (MORE_HTF). Same entry shape as INDICATORS:
// { text, args, kind: 'price'|'number', fn(S, args) → series }.
import { keltner, stochastic, obv, ichimoku, superTrend, floorPivots } from './indicators.js';
import { isIntraday } from './timeframes.js';
import { agreement } from './agreement.js';
import { nyClock } from './clock.js';
import { isTradingDay, addDays } from './holidays.js';

const num = (name, def, min, max) => ({ name, type: 'number', def, min, max });
const len = (def, min = 2, max = 400) => num('length', def, min, max);
const kelt = (part, text) => ({ text, args: [len(20), num('width', 2, 0.5, 5)], kind: 'price', fn: (S, [n, k]) => keltner(S.bars, n, k)[part] });
const stoch = (part, text) => ({ text, args: [len(14, 2, 100)], kind: 'number', fn: (S, [n]) => stochastic(S.bars, n)[part] });
const ichi = (part, text) => ({ text, args: [], kind: 'price', fn: (S) => ichimoku(S.bars)[part] });
const st = (part, text, kind) => ({ text, args: [len(10, 2, 100), num('mult', 3, 1, 6)], kind, fn: (S, [n, m]) => superTrend(S.bars, n, m)[part] });
const piv = (part, text) => ({ text, args: [], kind: 'price', fn: (S) => floorPivots(S.bars, { intraday: isIntraday(S.tf) })[part] });

// The calendar, known in advance (2027-01-01): each bar's New York date → the month, the trading day of the month counted from
// its first, and the trading days left in it after this one (0 on the last).
const MONTHS = new Map(), YEARS = 40;   // trading days of a month, at most YEARS of them held
function monthOf(date) {
  const key = date.slice(0, 7);
  if (!MONTHS.has(key)) {
    if (MONTHS.size >= YEARS * 12) MONTHS.clear();
    const days = [];
    for (let d = key + '-01'; d.slice(0, 7) === key; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
    MONTHS.set(key, days);
  }
  return MONTHS.get(key);
}
const calendar = (S, fn) => { let was = '', v = null; return S.t.map((t) => { const d = nyClock(isIntraday(S.tf) ? t : t + 12 * 3_600_000).date; if (d !== was) { was = d; v = fn(d); } return v; }); };
const daily = { args: [], kind: 'number' };

export const MORE_INDICATORS = {
  'keltner.upper': kelt('upper', 'upper Keltner channel (EMA + width × ATR)'),
  'keltner.lower': kelt('lower', 'lower Keltner channel (EMA − width × ATR)'),
  'keltner.mid': { text: 'middle of the Keltner channel (its EMA)', args: [len(20)], kind: 'price', fn: (S, [n]) => keltner(S.bars, n).mid },
  'stoch.k': stoch('k', 'stochastic %K, 0 to 100 (slow, 3-bar smoothed)'),
  'stoch.d': stoch('d', 'stochastic %D, the 3-bar average of %K'),
  obv: { text: 'on-balance volume (read its direction: rising or falling)', args: [], kind: 'number', fn: (S) => obv(S.bars) },
  'ichimoku.tenkan': ichi('tenkan', 'Ichimoku conversion line (9-bar midpoint)'),
  'ichimoku.kijun': ichi('kijun', 'Ichimoku base line (26-bar midpoint)'),
  'ichimoku.spanA': ichi('spanA', 'Ichimoku cloud span A at this bar'),
  'ichimoku.spanB': ichi('spanB', 'Ichimoku cloud span B at this bar'),
  supertrend: st('line', 'SuperTrend line (the trailing band)', 'price'),
  'supertrend.dir': st('dir', 'SuperTrend direction (1 up, −1 down)', 'number'),
  'pivot.p': piv('p', 'floor pivot of the previous day (session on intraday bars)'),
  'pivot.r1': piv('r1', 'floor pivot R1'), 'pivot.r2': piv('r2', 'floor pivot R2'),
  'pivot.s1': piv('s1', 'floor pivot S1'), 'pivot.s2': piv('s2', 'floor pivot S2'),
  // 2027-01-01: what the sources and Tony's videos kept asking for (docs/TradeHub/tradinglab-study.md).
  ibs: { text: 'internal bar strength, 0 to 1: where the close sits between the bar\'s low (0) and high (1)', ...daily, fn: (S) => S.bars.map((b) => (b.h > b.l ? (b.c - b.l) / (b.h - b.l) : null)) },
  month: { text: 'the month (1 January to 12 December)', ...daily, fn: (S) => calendar(S, (d) => Number(d.slice(5, 7))) },
  monthDay: { text: 'the trading day of the month (1 is its first)', ...daily, fn: (S) => calendar(S, (d) => monthOf(d).filter((x) => x <= d).length) },
  monthDaysLeft: { text: 'trading days left in the month after this one (0 on its last)', ...daily, fn: (S) => calendar(S, (d) => monthOf(d).filter((x) => x > d).length) },
  // Batch 12 AQ9 (core/agreement.js): a filter, never a signal on its own.
  agreement: { text: 'indicator agreement, 0 to 100: the share of 11 indicators pointing up on the closed bar (agreement, not a win chance)', args: [], kind: 'number', fn: (S) => agreement(S.bars) },
};
export const MORE_HTF = Object.keys(MORE_INDICATORS);

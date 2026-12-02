// COPY of A1-Priv TradeHub/core/regime.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The market regime: one label and a 0 to 100 score from the long-term trend,
// the short-term momentum, breadth, volatility and credit, plus a phase that
// names the two trends together (Uptrend, Rebound, Pullback, Downtrend). Pure.
//
// 2026-12-01 (Tony: "everyday it says nothing in GO and WATCH, even though market has been going up recently"): the
// trend part read only the 50- and 200-day averages, as all-or-nothing steps, so SPY's +6% in six sessions off the
// Nov 20 low left it at 7 of 100 and the whole regime Risk-off. The averages now count by distance (no cliff at a
// cross), and a momentum part reads the last two weeks: SPY against its 10-day average, that average's slope, the
// 5-day move and where it sits in its 20-day range.
//
// Inputs: `index` = daily bars of the index (SPY), oldest first.
// `breadth` = `{ above50, mcclellan }`: the share (0 to 1) of members above
// their 50-day average, and the McClellan oscillator (breadth.js). `vix` =
// VIX closes (or bars). `credit` = the high-yield spread in percentage points
// (FRED BAMLH0A0HYM2). Every list after `index` is lined up on its END: its
// last value belongs to the index's last bar, and it may be shorter. A part
// with no data scores a neutral 50 and is named in `missing`.
import { sma, percentRank } from './indicators.js';

// Phase 6 may retune these walk-forward; a change is recorded in quant-plan.md §0.
export const WEIGHTS = { trend: 0.28, momentum: 0.22, breadth: 0.25, vol: 0.17, credit: 0.08 };
export const LABELS = [[65, 'Risk-on uptrend'], [50, 'Constructive'], [35, 'Choppy'], [20, 'Risk-off'], [-Infinity, 'Capitulation']];
export const SLOPE_BARS = 10, SLOPE_FULL = 0.02;       // the 50-day's move over 10 bars: −2% → 0, +2% → full marks
export const D200_FULL = 0.04, D50_FULL = 0.03;        // close vs the 200-day: −4% → 0, +4% → full; vs the 50-day ±3%
export const D10_FULL = 0.02, S10_BARS = 5, S10_FULL = 0.015, ROC5_FULL = 0.03, RANGE_BARS = 20;   // momentum: vs the 10-day ±2%, its 5-bar slope ±1.5%, the 5-day move ±3%
export const VIX_CALM = 12, VIX_PANIC = 40;            // VIX level: 12 → 100, 40 → 0
export const CREDIT_BARS = 20, CREDIT_FULL = 0.5;      // the spread's 20-day change: −0.5 pt → 100, +0.5 pt → 0

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
/** The two trends together: Uptrend (both up), Rebound (long down, short up), Pullback (long up, short down), Downtrend. */
export const phaseOf = (trend, momentum) => (!Number.isFinite(trend) || !Number.isFinite(momentum) ? null
  : trend >= 50 ? (momentum >= 50 ? 'Uptrend' : 'Pullback') : (momentum >= 50 ? 'Rebound' : 'Downtrend'));
/** The label for a score: ≥65 Risk-on uptrend, ≥50 Constructive, ≥35 Choppy, ≥20 Risk-off, else Capitulation. */
export const labelOf = (score) => (Number.isFinite(score) ? LABELS.find(([min]) => score >= min)[1] : null);

/** The regime at every bar → `{ score, label, phase, parts: { trend, momentum, breadth, vol, credit }, missing }`.
 *  `trend = 35·clamp(½ + d200/8%) + 35·clamp(½ + d50/6%) + 30·clamp((slope + 2%)/4%)`, d = c/SMA − 1, slope = `SMA50_t/SMA50_{t−10} − 1`.
 *  `momentum = 30·clamp(½ + d10/4%) + 20·clamp(½ + s10/3%) + 25·clamp(½ + roc5/6%) + 5·(c − low20)/(high20 − low20) + 20·daily close location`,
 *  s10 = `SMA10_t/SMA10_{t−5} − 1`, roc5 = `c_t/c_{t−5} − 1`.
 *  `breadth = 35·above50 + 30·above20 + 20·adv5 + 15·[McClellan > 0]` (adv5 = the advancers' share of the last 5
 *  sessions; McClellan 7.5 at zero or unknown); without above20/adv5, `70·above50 + 30·[McClellan > 0]`.
 *  `vol = 0.6·clamp((40 − VIX)/28)·100 + 0.4·(1 − 20-day percent rank of VIX)·100`.
 *  `credit = clamp(50 − 100·(spread_t − spread_{t−20}))`.
 *  `score = 0.28·trend + 0.22·momentum + 0.25·breadth + 0.17·vol + 0.08·credit`; null until the index has 200 bars. */
export function regimeSeries({ index, breadth, vix, credit } = {}) {
  const N = index ? index.length : 0, c = (index || []).map((b) => b.c);
  const ma10 = sma(c, 10), ma50 = sma(c, 50), ma200 = sma(c, 200);
  // A list lined up on its end: the value for index bar i, or null (a gap in the data, a NaN, is null too).
  const lined = (list) => (list && list.length ? (i) => { let v = list[i - (N - list.length)]; if (v != null && typeof v === 'object') v = v.c; return Number.isFinite(v) ? v : null; } : null);
  const above = lined(breadth && breadth.above50), osc = lined(breadth && breadth.mcclellan), cr = lined(credit);
  const above20 = lined(breadth && breadth.above20), adv5 = lined(breadth && breadth.adv5);
  const vx = lined(vix), vixList = vx ? Array.from({ length: N }, (_, i) => vx(i)) : null;
  const vixRank = vixList ? percentRank(vixList, 20) : null;
  const missing = [];
  if (!above) missing.push('breadth');
  if (!vx) missing.push('vol');
  if (!cr) missing.push('credit');

  const parts = { trend: [], momentum: [], breadth: [], vol: [], credit: [] }, score = [], label = [], phase = [];
  for (let i = 0; i < N; i++) {
    const back = ma50[i - SLOPE_BARS];
    if (ma200[i] == null || back == null) {
      for (const k of Object.keys(parts)) parts[k].push(null);
      score.push(null); label.push(null); phase.push(null);
      continue;
    }
    const slope = ma50[i] / back - 1;
    const trend = 35 * clamp(0.5 + (c[i] / ma200[i] - 1) / (2 * D200_FULL), 0, 1) + 35 * clamp(0.5 + (c[i] / ma50[i] - 1) / (2 * D50_FULL), 0, 1)
      + 30 * clamp((slope + SLOPE_FULL) / (2 * SLOPE_FULL), 0, 1);

    let lo = Infinity, hi = -Infinity;
    for (let j = Math.max(0, i - RANGE_BARS + 1); j <= i; j++) { if (c[j] < lo) lo = c[j]; if (c[j] > hi) hi = c[j]; }
    const s10back = ma10[i - S10_BARS];
    const candle = index[i], closeLocation = candle.h > candle.l && Number.isFinite(candle.h) && Number.isFinite(candle.l)
      ? clamp((c[i] - candle.l) / (candle.h - candle.l), 0, 1) : 0.5;
    const momentum = 30 * clamp(0.5 + (c[i] / ma10[i] - 1) / (2 * D10_FULL), 0, 1)
      + 20 * (s10back ? clamp(0.5 + (ma10[i] / s10back - 1) / (2 * S10_FULL), 0, 1) : 0.5)
      + 25 * clamp(0.5 + (c[i] / c[i - 5] - 1) / (2 * ROC5_FULL), 0, 1)
      + 5 * (hi > lo ? (c[i] - lo) / (hi - lo) : 0.5) + 20 * closeLocation;

    let br = 50;
    const a = above ? above(i) : null;
    if (a != null) {
      const o = osc ? osc(i) : null, mcPart = o == null || o === 0 ? 0.5 : o > 0 ? 1 : 0;
      const a20 = above20 ? above20(i) : null, ad = adv5 ? adv5(i) : null;
      // With the short-term reads (2026-12-01): 35 above the 50-day, 30 above the 20-day, 20 the week's advancers, 15
      // McClellan's sign; without them (an older caller) the old 70 / 30.
      br = a20 != null && ad != null ? 35 * clamp(a, 0, 1) + 30 * clamp(a20, 0, 1) + 20 * clamp(ad, 0, 1) + 15 * mcPart
        : 70 * clamp(a, 0, 1) + 30 * mcPart;
    }

    let vol = 50;
    const v = vx ? vx(i) : null;
    if (v != null) {
      const level = 100 * clamp((VIX_PANIC - v) / (VIX_PANIC - VIX_CALM), 0, 1), rank = vixRank[i];
      vol = rank == null ? level : 0.6 * level + 0.4 * (1 - rank) * 100;
    }

    let cred = 50;
    const now = cr ? cr(i) : null, then = cr ? cr(i - CREDIT_BARS) : null;
    if (now != null && then != null) cred = clamp(50 - 50 * (now - then) / CREDIT_FULL, 0, 100);

    const s = WEIGHTS.trend * trend + WEIGHTS.momentum * momentum + WEIGHTS.breadth * br + WEIGHTS.vol * vol + WEIGHTS.credit * cred;
    parts.trend.push(trend); parts.momentum.push(momentum); parts.breadth.push(br); parts.vol.push(vol); parts.credit.push(cred);
    score.push(s); label.push(labelOf(s)); phase.push(phaseOf(trend, momentum));
  }
  return { score, label, phase, parts, missing };
}

/** The regime now → `{ label, score, phase, parts: { trend, momentum, breadth, vol, credit }, since, missing }`;
 *  `since` = how many bars the label has held (1 = it changed today). */
export function regime(input) {
  const r = regimeSeries(input), i = r.score.length - 1;
  if (i < 0 || r.score[i] == null) return { label: null, score: null, phase: null, parts: { trend: null, momentum: null, breadth: null, vol: null, credit: null }, since: 0, missing: r.missing };
  let since = 1;
  while (i - since >= 0 && r.label[i - since] === r.label[i]) since++;
  return {
    label: r.label[i], score: r.score[i], phase: r.phase[i],
    parts: { trend: r.parts.trend[i], momentum: r.parts.momentum[i], breadth: r.parts.breadth[i], vol: r.parts.vol[i], credit: r.parts.credit[i] },
    since, missing: r.missing,
  };
}

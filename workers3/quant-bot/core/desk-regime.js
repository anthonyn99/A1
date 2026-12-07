// COPY of A1-Priv TradeHub/core/desk-regime.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the Desk's market regime (Batch 5 D4, docs/TradeHub/quant-desk.md). Pure.
//
// One of five words for the market as of a day's close, from SPY's daily bars ONLY, so the backtest, the PC's shadow
// and the bot's morning label always agree (the dossier's fuller regime also reads breadth, VIX and credit, which
// the bars feed does not carry for past days). A strategy may declare `regimes: [...]`: it opens trades only on days
// whose label (as of the PREVIOUS close, never the bar's own) is in the list; exits are never blocked.
//
//   high-vol    SPY's 20-day realized volatility is 28% a year or more (whatever the trend)
//   risk-off    the trend and the momentum are both down (regime.js phase Downtrend) and SPY is 3% or more under its 200-day
//   trend-down  Downtrend otherwise
//   trend-up    both up (phase Uptrend)
//   chop        the two disagree (Pullback or Rebound)
import { regimeSeries, phaseOf } from './regime.js';
import { sma } from './indicators.js';
import { nyClock } from './clock.js';

export const DESK_REGIMES = ['trend-up', 'trend-down', 'chop', 'high-vol', 'risk-off'];
export const HIGH_VOL = 0.28, RISK_OFF_D200 = -0.03, RV_DAYS = 20, MIN_BARS = 200;
export const REGIME_TEXT = { 'trend-up': 'a rising market', 'trend-down': 'a falling market', chop: 'a choppy market', 'high-vol': 'a high-volatility market', 'risk-off': 'a risk-off market' };

/** SPY daily bars (oldest first) → { t, date, label, rv, phase } per bar; label null until 200 bars. */
export function deskRegimeSeries(spy) {
  const b = spy || [], c = b.map((x) => x.c), ma200 = sma(c, 200), rs = regimeSeries({ index: b });
  const label = [], rv = [], phase = [];
  for (let i = 0; i < b.length; i++) {
    let v = null;
    if (i >= RV_DAYS) {
      const r = [];
      for (let k = i - RV_DAYS + 1; k <= i; k++) if (c[k - 1] > 0 && c[k] > 0) r.push(Math.log(c[k] / c[k - 1]));
      if (r.length >= RV_DAYS - 2) { const m = r.reduce((s, x) => s + x, 0) / r.length; v = Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / (r.length - 1) * 252); }
    }
    const ph = phaseOf(rs.parts.trend[i], rs.parts.momentum[i]);
    rv.push(v); phase.push(ph);
    if (i + 1 < MIN_BARS || ph == null || v == null || !Number.isFinite(ma200[i])) { label.push(null); continue; }
    label.push(v >= HIGH_VOL ? 'high-vol' : ph === 'Downtrend' ? (c[i] / ma200[i] - 1 <= RISK_OFF_D200 ? 'risk-off' : 'trend-down') : ph === 'Uptrend' ? 'trend-up' : 'chop');
  }
  return { t: b.map((x) => x.t), date: b.map((x) => nyClock(x.t + 12 * 3_600_000).date), label, rv, phase };
}

/** The label for trading at time `t`: the one set by the last close BEFORE t's New York date (no peeking). */
export function regimeAt(series, t) {
  if (!series || !series.date.length) return null;
  const d = nyClock(t).date;
  let lo = 0, hi = series.date.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (series.date[m] < d) { at = m; lo = m + 1; } else hi = m - 1; }
  return at >= 0 ? series.label[at] : null;
}

/** Today's label from SPY's daily bars → { label, since (days held), rv, phase, asOf } or null. `t` = the trading moment. */
export function deskRegime(spy, t = Date.now()) {
  const s = deskRegimeSeries(spy), d = nyClock(t).date;
  let i = s.date.length - 1;
  while (i >= 0 && s.date[i] >= d) i--;
  if (i < 0 || !s.label[i]) return null;
  let since = 1;
  while (i - since >= 0 && s.label[i - since] === s.label[i]) since++;
  return { label: s.label[i], since, rv: s.rv[i], phase: s.phase[i], asOf: s.date[i] };
}

/** Does a strategy allow new trades in `label`? No `regimes`, or an unknown label, never blocks. */
export const regimeAllows = (spec, label) => !(spec && Array.isArray(spec.regimes) && spec.regimes.length && label && !spec.regimes.includes(label));

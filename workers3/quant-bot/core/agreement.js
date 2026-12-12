// COPY of A1-Priv TradeHub/core/agreement.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Batch 12 AQ9 (docs/TradeHub/helios-alle-quant.md): indicator agreement, a feature and a filter, never a signal.
// Alle-Quant shows how many of its 13 indicators agree and labels it "a strength score, not a win chance"; Helios does
// the same with the indicators it already computes, on closed bars only (each value at bar i reads bars 0..i):
//
//   close vs EMA 20, 50, 100 and 200 · EMA 20 rising · RSI 14 vs 50 · MACD vs its signal · Stochastic %K vs %D ·
//   SuperTrend direction · DMI +DI vs -DI · close vs the Ichimoku base line
//
// agreement(bars) → a series, 0 to 100: the share of those votes (each known one counts; a vote not yet warmed up is left
// out, and fewer than 6 known gives null) pointing UP. A long filter reads it high (agreement > 70), a short one low
// (agreement < 30). It goes through the Gate and shadow like any rule (core/indicator-rules.js `agreement`).
// agreementRead(bars) → { up, down, of, share } for the last bar, for the Scouts' chart read (core/chart-read.js).
import { ema, rsi, macd, adx, stochastic, superTrend, ichimoku } from './indicators.js';

export const AGREEMENT_MIN_VOTES = 6;
export const AGREEMENT_LABEL = 'agreement, not a win chance';

/** Every vote at every bar: +1 up, -1 down, 0 even, null unknown → an array of arrays (one per bar). */
function votes(bars) {
  const c = bars.map((b) => b.c), N = bars.length;
  const e = [20, 50, 100, 200].map((n) => ema(c, n)), r = rsi(c, 14), m = macd(c), d = adx(bars, 14), s = stochastic(bars), st = superTrend(bars), ic = ichimoku(bars);
  const sgn = (a, b) => (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) ? null : a > b ? 1 : a < b ? -1 : 0);
  const out = [];
  for (let i = 0; i < N; i++) {
    out.push([
      ...e.map((x) => sgn(c[i], x[i])),
      i > 0 ? sgn(e[0][i], e[0][i - 1]) : null,
      sgn(r[i], 50), sgn(m.macd[i], m.signal[i]), sgn(s.k[i], s.d[i]),
      st.dir[i] == null ? null : st.dir[i] > 0 ? 1 : -1,
      sgn(d.plusDI[i], d.minusDI[i]), sgn(c[i], ic.kijun[i]),
    ]);
  }
  return out;
}

/** Bars → the agreement series, 0 to 100 (the share of known votes pointing up), null before enough votes are known. */
export function agreement(bars) {
  return votes(bars || []).map((v) => {
    const known = v.filter((x) => x != null);
    return known.length >= AGREEMENT_MIN_VOTES ? Math.round(100 * known.filter((x) => x > 0).length / known.length) : null;
  });
}

/** The last bar's votes → { up, down, of, share } (share = the series' value), or null before enough are known. */
export function agreementRead(bars) {
  const v = votes(bars || []).at(-1);
  if (!v) return null;
  const known = v.filter((x) => x != null);
  if (known.length < AGREEMENT_MIN_VOTES) return null;
  const up = known.filter((x) => x > 0).length, down = known.filter((x) => x < 0).length;
  return { up, down, of: known.length, share: Math.round(100 * up / known.length) };
}

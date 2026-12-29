// COPY of A1-Priv TradeHub/core/hold-curve.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the buy-and-hold benchmark a strategy's curve is drawn against (from core/simulate.js). Pure.
import { CAPITAL } from './strategy.js';

/** A buy-and-hold curve on `times`: `capital` split equally over `barsList` (each bought at its first bar on or after the
 *  start, cash until then), marked at each time's last known close. */
export function holdCurve(times, barsList, capital = CAPITAL) {
  const list = barsList.filter((b) => b && b.length);
  if (!times.length || !list.length) return [];
  const share = capital / list.length, ptr = list.map(() => 0), held = list.map(() => null), last = list.map(() => null);
  return times.map((T) => {
    let v = 0;
    list.forEach((b, k) => {
      while (ptr[k] < b.length && b[ptr[k]].t <= T) { last[k] = b[ptr[k]].c; if (held[k] == null && b[ptr[k]].t >= times[0]) held[k] = share / b[ptr[k]].o; ptr[k]++; }
      v += held[k] == null ? share : held[k] * last[k];
    });
    return [T, v];
  });
}

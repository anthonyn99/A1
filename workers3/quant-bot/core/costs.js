// COPY of A1-Priv TradeHub/core/costs.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// What a fill costs beyond the price: slippage and the regulatory fees Webull
// passes on (it charges no commission). Used by the setups backtester and the
// strategy simulator, so both count costs the same way. Pure.
//
// The fee rates are conservative constants (docs/TradeHub/quant-plan.md §0,
// Phase 6): the SEC's Section 31 fee on the value sold and FINRA's trading
// activity fee per share sold, capped per trade. Rates change by notice; when
// they do, change them here.

export const SLIPPAGE_CENTS = 1;          // a cent a share, each way
export const SEC_RATE = 27.80 / 1e6;      // dollars per dollar sold
export const TAF_PER_SHARE = 0.000166;    // dollars per share sold
export const TAF_MAX = 8.30;              // per trade

/** The regulatory fees on one fill: `SEC_RATE·value + min(TAF·shares, TAF_MAX)`
 *  on a sell, nothing on a buy. */
export function feesOf(side, shares, price) {
  if (side !== 'sell' || !(shares > 0) || !(price > 0)) return 0;
  return SEC_RATE * shares * price + Math.min(TAF_PER_SHARE * shares, TAF_MAX);
}

/** A round trip's cost per share, entry and exit together: slippage both ways
 *  plus the sell side's fees at `price` (the cap ignored: it binds only past
 *  50,000 shares). */
export function roundTripPerShare(price, { slippageCents = SLIPPAGE_CENTS, fees = 'webull' } = {}) {
  const slip = 2 * slippageCents / 100;
  return slip + (fees === 'webull' ? SEC_RATE * price + TAF_PER_SHARE : 0);
}

/** A round trip's cost in R: the cost per share over the risk per share. */
export function costInR(price, riskPerShare, costs) {
  return riskPerShare > 0 ? roundTripPerShare(price, costs) / riskPerShare : 0;
}

/* ── liquidity-aware slippage (docs/TradeHub/quant-skills-upgrade.md, Q2) ───────────────────────────────────────────
 * One cent a share is right for a $40 stock and far too kind to a $700 one, and to a thin name. The half-spread an order
 * that executes at once gives up, by the stock's 20-day average dollar volume (ADV), plus the square-root market impact
 * (machine-learning-for-trading ch. 18: impact = η·σ·√(Q / ADV)). The tiers are quoted US spreads in basis points of
 * price, halved; the daily-bar spread estimators (Corwin-Schultz, Roll, Abdi-Ranaldo) were measured on the cache
 * 2026-12-06 and rejected: they put SPY at 19-65 bp and AAPL at 56 bp, against a real ~1 bp. */
export const HALF_SPREAD_TIERS = Object.freeze([[5e9, 0.5], [1e9, 1], [2e8, 2.5], [5e7, 5], [1e7, 10], [0, 20]]);
export const IMPACT_ETA = 0.1, LIQ_DAYS = 20;

/** A stock's liquidity from its daily bars → { adv (dollars a day), sigma (daily return sd), halfSpreadBps } or null. */
export function liquidityOf(daily, days = LIQ_DAYS) {
  const b = (daily || []).filter((x) => x && x.c > 0 && x.v > 0).slice(-(days + 1));
  if (b.length < Math.min(days, 10) + 1) return null;
  const last = b.slice(1), adv = last.reduce((s, x) => s + x.c * x.v, 0) / last.length;
  const r = last.map((x, i) => x.c / b[i].c - 1), m = r.reduce((s, x) => s + x, 0) / r.length;
  const sigma = Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, r.length - 1));
  return { adv, sigma, halfSpreadBps: HALF_SPREAD_TIERS.find(([lo]) => adv >= lo)[1] };
}

/** Dollars a share one fill gives up: the half-spread plus the impact of `notional` dollars, never under the floor. */
export function slipPerShare(price, liq, { slippageCents = SLIPPAGE_CENTS, notional = 1000 } = {}) {
  const floor = Math.max(0, slippageCents) / 100;
  if (!(price > 0) || !liq || !(liq.adv > 0)) return floor;
  const impactBps = IMPACT_ETA * (liq.sigma || 0.02) * Math.sqrt(Math.max(0, notional) / liq.adv) * 1e4;
  return Math.max(floor, price * (liq.halfSpreadBps + impactBps) / 1e4);
}

/** { SYM: liquidityOf(daily[SYM]) } for the symbols that have enough bars. */
export function liquidityMap(dailyBySym) {
  const out = {};
  for (const [s, d] of Object.entries(dailyBySym || {})) { const l = liquidityOf(d); if (l) out[s] = l; }
  return out;
}

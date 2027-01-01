// COPY of A1-Priv TradeHub/core/costs.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// What a fill costs beyond the price: slippage and the regulatory fees Webull
// passes on (it charges no commission). Used by the setups backtester and the
// strategy simulator, so both count costs the same way. Pure.
//
// The fee rates are conservative constants (docs/TradeHub/quant-plan.md §0,
// Phase 6): the SEC's Section 31 fee on the value sold and FINRA's trading
// activity fee per share sold, capped per trade. Rates change by notice; when
// they do, change them here.
import { nyClock } from './clock.js';

export const SLIPPAGE_CENTS = 1;          // a cent a share, each way
export const SEC_RATE = 27.80 / 1e6;      // dollars per dollar sold
export const TAF_PER_SHARE = 0.000166;    // dollars per share sold
export const TAF_MAX = 8.30;              // per trade

/* ── a cent on split-adjusted bars (Tony 2027-01-01) ────────────────────────────────────────────────────────────
 * Old bars are divided by every split since, so a stock that traded at $800 before an 8-for-1 reads $100: one real cent a
 * share is an eighth of a cent there, and each real share is eight. Charging a whole cent made old trades in stocks that
 * split look dearer than they were (and cheaper after a reverse split). `splits` = quant-api's [{ ex, ratio }]. */
/** What one real cent (and one real share's fee) is worth on `date`'s split-adjusted price: 1 when nothing split since. */
export function centOn(splits, date) {
  let r = 1;
  for (const s of splits || []) if (s && s.ratio > 0 && s.ex > date) r *= s.ratio;
  return 1 / r;
}

/** The regulatory fees on one fill: `SEC_RATE·value + min(TAF·shares, TAF_MAX)`
 *  on a sell, nothing on a buy. `cent` = centOn(...): the shares that really traded that day are `shares · cent`. */
export function feesOf(side, shares, price, cent = 1) {
  if (side !== 'sell' || !(shares > 0) || !(price > 0)) return 0;
  return SEC_RATE * shares * price + Math.min(TAF_PER_SHARE * shares * cent, TAF_MAX);
}

/** A round trip's cost per share, entry and exit together: slippage both ways
 *  plus the sell side's fees at `price` (the cap ignored: it binds only past
 *  50,000 shares). */
export function roundTripPerShare(price, { slippageCents = SLIPPAGE_CENTS, fees = 'webull', cent = 1 } = {}) {
  const slip = 2 * slippageCents / 100 * cent;
  return slip + (fees === 'webull' ? SEC_RATE * price + TAF_PER_SHARE * cent : 0);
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
  const floor = Math.max(0, slippageCents) / 100 * ((liq && liq.cent) || 1);
  if (!(price > 0) || !liq || !(liq.adv > 0)) return floor;
  const impactBps = IMPACT_ETA * (liq.sigma || 0.02) * Math.sqrt(Math.max(0, notional) / liq.adv) * 1e4;
  return Math.max(floor, price * (liq.halfSpreadBps + impactBps) / 1e4);
}

/** { SYM: liquidityOf(daily[SYM]) } for the symbols that have enough bars: TODAY's liquidity (the latest 20 sessions).
 *  Right for an order placed now (the bot, risk-book) and for a labeled "current liquidity" stress; never for a past
 *  fill, which must read liquiditySeriesMap below (a backtest priced with today's volume charged old trades for it). */
export function liquidityMap(dailyBySym) {
  const out = {};
  for (const [s, d] of Object.entries(dailyBySym || {})) { const l = liquidityOf(d); if (l) out[s] = l; }
  return out;
}

/* ── point-in-time liquidity (2026-12-22 audit F12) ────────────────────────────────────────────────────────────────────
 * A fill on day D gives up the spread and impact the stock had THROUGH THE SESSION BEFORE D: the 20 usable daily bars
 * ending on the last session strictly before D's date, never D itself (its volume is not known until it closes) and
 * never a later one. So appending future bars changes no earlier fill. A daily bar's date is its New York date at noon
 * (as core/simulate.js lineUp reads it); a fill's date is its New York date (`daily`: the fill is at a daily bar's time). */
const dayOfDaily = (t) => nyClock(t + 12 * 3_600_000).date;
const seriesMemo = new WeakMap();
/** A stock's liquidity at every daily bar → { dates: ['YYYY-MM-DD'], vals: [liquidityOf(through that bar) | null] }. */
export function liquiditySeries(daily, days = LIQ_DAYS) {
  if (!Array.isArray(daily)) return { dates: [], vals: [] };
  const memo = seriesMemo.get(daily);
  if (memo && memo.days === days && memo.n === daily.length) return memo.s;
  const b = daily.filter((x) => x && x.c > 0 && x.v > 0), dates = new Array(b.length), vals = new Array(b.length);
  for (let k = 0; k < b.length; k++) { dates[k] = dayOfDaily(b[k].t); vals[k] = liquidityOf(b.slice(Math.max(0, k - days), k + 1), days); }
  const s = { dates, vals };
  seriesMemo.set(daily, { days, n: daily.length, s });
  return s;
}
/** { SYM: liquiditySeries(daily[SYM]) } for every symbol with daily bars (simulate's point-in-time `liquidity`).
 *  `splits` = { SYM: [{ ex, ratio }] }: each fill's cent is then that day's real one (centOn). */
export function liquiditySeriesMap(dailyBySym, splits = null) {
  const out = {};
  for (const [s, d] of Object.entries(dailyBySym || {})) { const l = liquiditySeries(d); if (l.dates.length) out[s] = splits && splits[s] && splits[s].length ? { ...l, splits: splits[s] } : l; }
  return out;
}
/** The New York date of a fill at `t` (`daily`: `t` is a daily bar's time). */
export const fillDay = (t, daily) => (daily ? dayOfDaily(t) : nyClock(t).date);
/** One real cent at `t` for a series of liquiditySeriesMap (1 without splits). */
export const centAt = (liq, t, { daily = false } = {}) => (liq && liq.splits ? centOn(liq.splits, fillDay(t, daily)) : 1);
/** The liquidity a fill at `t` may use: a series' value through the session before the fill's date (null when there
 *  are not yet enough sessions), or a single liquidityOf value as it is. `daily`: `t` is a daily bar's time. */
export function liquidityAt(liq, t, { daily = false } = {}) {
  if (!liq || !Array.isArray(liq.dates)) return liq || null;
  const d = fillDay(t, daily), ds = liq.dates, cent = liq.splits ? centOn(liq.splits, d) : 1;
  let lo = 0, hi = ds.length - 1, hit = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ds[mid] < d) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
  const v = hit < 0 ? null : liq.vals[hit];
  return cent === 1 ? v : { ...(v || { adv: 0, sigma: 0, halfSpreadBps: 0 }), cent };   // too few sessions yet: the floor alone, on that day's cent
}
/** A liquidity (single or series) with its spread and volatility `x` times worse: the cost stress. */
export function scaleLiquidity(liq, x) {
  const one = (l) => (l ? { ...l, halfSpreadBps: l.halfSpreadBps * x, sigma: l.sigma * x } : l);
  return liq && Array.isArray(liq.dates) ? { ...liq, vals: liq.vals.map(one) } : one(liq);
}

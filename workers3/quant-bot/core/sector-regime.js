// COPY of A1-Priv TradeHub/core/sector-regime.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Each stock's own regime: the market's blended with the regime of the sector fund that actually moves it
// (Tony 2026-12-01: "why would scanner/cortex ONLY look at spy when not all my stocks are in there?", "be adaptive so
// whatever tickers i add or remove, auto get updated and analyzed properly"). Pure.
//
// Adaptive by construction: nothing is kept per ticker. Every scan fits each symbol to a sector fund from its own
// daily returns, so a ticker added today is placed on its first scan and a removed one simply stops being scanned.
// universe.js / universes.js's written lists are only the tie-break (a chip maker stays SOXX when XLK fits as well).
// A symbol that tracks no fund (crypto, an ADR that trades on its own) keeps the market's regime alone.
//
//   fitSector(daily, sectorBars, { prior })    → { sector, corr, how: 'fit' | 'list' | 'none', corrs }
//   sectorRegimeAt(sym, sectorBars, t, horizon) → { sym, name, score, label, phase, momentum, trend } | null
//   blendRegime(market, sector)                → the regime a stock is scored with (score.js reads .market/.sector)
import { regimeSeries, labelOf, phaseOf, WEIGHTS as RW } from './regime.js';
import { SECTORS } from './universe.js';
import { sectorOf } from './universes.js';
import { nyClock } from './clock.js';

export const FIT_DAYS = 120, FIT_MIN = 40, MIN_CORR = 0.3, PRIOR_SLACK = 0.07, SECTOR_W = 0.6;
const NAME = Object.fromEntries(SECTORS.map((s) => [s.sym, s.name]));
const dayOf = (t) => nyClock(t + 12 * 3_600_000).date;

/** Daily log returns by New York day → Map(day → r). */
function returnsByDay(bars) {
  const out = new Map();
  for (let i = 1; i < (bars || []).length; i++) {
    const a = bars[i - 1].c, b = bars[i].c;
    if (a > 0 && b > 0) out.set(dayOf(bars[i].t), Math.log(b / a));
  }
  return out;
}
const retCache = new WeakMap();
const rets = (bars) => { let r = retCache.get(bars); if (!r) retCache.set(bars, r = returnsByDay(bars)); return r; };

function pearson(xs, ys) {
  const n = xs.length; if (n < 2) return null;
  let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; } mx /= n; my /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/**
 * The sector fund `daily` tracks best over its last FIT_DAYS sessions. `sectorBars` = { ETF: daily bars }.
 * The written list's fund (`prior`) wins when it is within PRIOR_SLACK of the best; under MIN_CORR for every fund
 * (or under FIT_MIN shared days) → no sector. corrs = { ETF: r } for the record.
 */
export function fitSector(daily, sectorBars = {}, { prior = null, symbol = null } = {}) {
  if (prior == null && symbol) prior = sectorOf(String(symbol).toUpperCase());
  const mine = rets(daily || []), days = [...mine.keys()].slice(-FIT_DAYS), corrs = {};
  let best = null;
  for (const [etf, bars] of Object.entries(sectorBars || {})) {
    if (!bars || !bars.length) continue;
    const theirs = rets(bars), xs = [], ys = [];
    for (const d of days) if (theirs.has(d)) { xs.push(mine.get(d)); ys.push(theirs.get(d)); }
    if (xs.length < FIT_MIN) continue;
    const r = pearson(xs, ys);
    if (r == null) continue;
    corrs[etf] = Math.round(r * 1000) / 1000;
    if (!best || r > best.r) best = { etf, r };
  }
  if (prior && corrs[prior] != null && corrs[prior] >= MIN_CORR && (!best || corrs[prior] >= best.r - PRIOR_SLACK)) return { sector: prior, corr: corrs[prior], how: 'list', corrs };
  if (best && best.r >= MIN_CORR) return { sector: best.etf, corr: corrs[best.etf], how: 'fit', corrs };
  if (prior && corrs[prior] == null && !Object.keys(corrs).length) return { sector: prior, corr: null, how: 'list', corrs };   // no bars to fit with: trust the list
  return { sector: null, corr: best ? corrs[best.etf] : null, how: 'none', corrs };
}

/* ── each fund's regime, from its own price (trend + momentum) ───────────────────────────────── */
const serCache = new WeakMap();
/** A fund's regime series on its own days: the price parts only (breadth, VIX and credit are the market's). */
function fundSeries(bars) {
  let s = serCache.get(bars);
  if (s) return s;
  const r = regimeSeries({ index: bars }), wt = RW.trend + RW.momentum;
  const score = r.parts.trend.map((t, i) => (t == null ? null : (RW.trend * t + RW.momentum * r.parts.momentum[i]) / wt));
  s = { days: bars.map((b) => dayOf(b.t)), score, trend: r.parts.trend, momentum: r.parts.momentum };
  serCache.set(bars, s);
  return s;
}
/** The fund's regime as of a signal: its bar on the signal's day for a swing, the day before for a day setup (as history.js). */
export function sectorRegimeAt(sym, sectorBars, t, horizon) {
  const bars = sectorBars && sectorBars[sym];
  if (!sym || !bars || bars.length < 2) return null;
  const s = fundSeries(bars), day = dayOf(t - (horizon === 'day' ? 12 * 3_600_000 : 0)), dayCut = horizon === 'day' ? nyClock(t).date : null;
  let i = -1;
  for (let k = s.days.length - 1; k >= 0; k--) { const d = s.days[k]; if (dayCut ? d < dayCut : d <= day) { i = k; break; } }
  if (i < 0 || s.score[i] == null) return null;
  return { sym, name: NAME[sym] || sym, score: s.score[i], label: labelOf(s.score[i]), phase: phaseOf(s.trend[i], s.momentum[i]), momentum: s.momentum[i], trend: s.trend[i] };
}

/**
 * The regime a stock is scored with: SECTOR_W of its fund's, the rest the market's → { score, label, phase, momentum,
 * market, sector }. No sector → the market's own (with market set, sector null). No market → null.
 */
export function blendRegime(market, sector) {
  if (!market || !Number.isFinite(market.score)) return market || null;
  const mMom = Number.isFinite(market.momentum) ? market.momentum : market.parts && Number.isFinite(market.parts.momentum) ? market.parts.momentum : null;
  const m = { score: market.score, label: market.label, phase: market.phase || null, momentum: mMom };
  if (!sector || !Number.isFinite(sector.score)) return { ...m, market: m, sector: null };
  const score = (1 - SECTOR_W) * m.score + SECTOR_W * sector.score;
  const momentum = mMom == null ? sector.momentum : (1 - SECTOR_W) * mMom + SECTOR_W * sector.momentum;
  return { score, label: labelOf(score), phase: sector.phase || m.phase, momentum, market: m, sector };
}

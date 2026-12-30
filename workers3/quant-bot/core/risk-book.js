// COPY of A1-Priv TradeHub/core/risk-book.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Helios's risk book (docs/TradeHub/quant/n4-01.md, quant-trading.md §1): the portfolio
// check every bot order passes, and the guards. Pure; the bot (A1 workers3/quant-bot, a copy
// made by tools/sync-core.mjs), the backtest and the page share it.
//
// state = { equity, peak, dayPnl, halted?, paused?, positions: [{ sym, side: 'long'|'short', qty, price, stop,
//           style: 'day'|'scalp'|'swing'|'invest', strategy }] }   price = the latest price (or the entry before one)
// Limits are Tony's (Helios ▸ Settings, N6): any book and caps that pass checkLimits (LIMITS are only the defaults).
// Claude and Iris chat can only tighten the current ones (tighten()).
import { FLATTEN, FLATTEN_HALF, hhmm, BOT_RISK_BAND } from './strategy.js';
import { slipPerShare } from './costs.js';
import { dayStyle } from './scalp.js';

export const LIMITS = Object.freeze({
  book: 5000, maxDeployed: 3000, riskMinPct: 0.25, riskMaxPct: 1.25, maxPosition: 1500, maxPositions: 6,
  dailyLossPct: 3, drawdownPct: 10, shortsAllowed: true, maxShortExposure: 1500, stopRequired: true,
  dailyLossAction: 'pause',   // AQ8: what a daily-loss hit does (DAILY_ACTIONS)
  // D6: scalps (core/scalp.js) are day trades with their own share of the deployed cap.
  styleShare: Object.freeze({ day: 0.5, swing: 0.35, invest: 0.15, scalp: 0.2 }),
});
// For each limit: does a SMALLER number make it stricter? (all of them do; shortsAllowed: false is stricter.)
const CAPS = ['book', 'maxDeployed', 'riskMinPct', 'riskMaxPct', 'maxPosition', 'maxPositions', 'dailyLossPct', 'drawdownPct', 'maxShortExposure'];

/** Batch 12 AQ8 (docs/TradeHub/helios-alle-quant.md): what a daily-loss hit does, least to most strict. 'pause' stops new
 *  entries for the rest of the session (as before); 'close-day' also closes the Day and Scalp positions; 'close-all'
 *  closes everything. Swing and Invest positions keep their own stops under 'close-day'. */
export const DAILY_ACTIONS = Object.freeze(['pause', 'close-day', 'close-all']);
/** What each action does, in the guard's words. */
export const LOSS_ACTION_WORDS = Object.freeze({ pause: 'open positions keep their stops', 'close-day': 'Day and Scalp positions are closed', 'close-all': 'every position is closed' });
/** Should a daily-loss hit close this position (style) under limits L? */
export function lossCloses(style, L = LIMITS) {
  const a = L.dailyLossAction || 'pause';
  return a === 'close-all' || (a === 'close-day' && dayStyle(style));
}

/** The plan's starting limits are DEFAULTS, not a ceiling (Tony 2026-11-26: "raise it to any amount or compress it to any
 *  amount"): Tony sets any book and caps; these keep them coherent (no leverage past the book, nothing negative).
 *  Risk per trade is a % of the book, so it already scales with any capital; it stays inside the band every bot strategy
 *  is checked against (BOT_RISK_BAND), or the Gate's band (gate.js clampSpec) would be empty. */
export const LIMIT_RANGES = Object.freeze({
  book: [100, 100_000_000], maxDeployed: [50, 100_000_000], riskMinPct: [BOT_RISK_BAND.min, BOT_RISK_BAND.max], riskMaxPct: [BOT_RISK_BAND.min, BOT_RISK_BAND.max], maxPosition: [10, 100_000_000],
  maxPositions: [1, 20], dailyLossPct: [0.1, 50], drawdownPct: [0.5, 90], maxShortExposure: [0, 100_000_000],
});
/** A full limits object → the reasons it is not usable ([] = fine). */
export function checkLimits(L) {
  const why = [];
  for (const [k, [lo, hi]] of Object.entries(LIMIT_RANGES)) {
    const v = L[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) why.push(`${k} must be ${lo} to ${hi}`);
  }
  if (!Number.isInteger(L.maxPositions)) why.push('maxPositions must be a whole number');
  if (L.riskMinPct > L.riskMaxPct) why.push('the low-conviction risk is above the high-conviction risk');
  if (L.maxDeployed > L.book) why.push('the most deployed at once cannot exceed the book (no leverage)');
  if (L.maxPosition > L.maxDeployed) why.push('one position cannot exceed the most deployed at once');
  if (L.maxShortExposure > L.maxDeployed) why.push('the short exposure cannot exceed the most deployed at once');
  for (const [k, v] of Object.entries(L.styleShare || {})) if (typeof v !== 'number' || !(v >= 0 && v <= 1)) why.push(`styleShare.${k} must be 0 to 1`);
  if (typeof L.shortsAllowed !== 'boolean' || typeof L.stopRequired !== 'boolean') why.push('shortsAllowed and stopRequired are true or false');
  if (L.dailyLossAction != null && !DAILY_ACTIONS.includes(L.dailyLossAction)) why.push('dailyLossAction is ' + DAILY_ACTIONS.join(', '));
  return why;
}
/** A new book with every dollar cap scaled by the same ratio (percent limits and shares already scale): the same
 *  strategies size the same way on any capital. Caps are rounded to $10. */
export function scaleLimits(L, book) {
  const k = book / L.book, r = (x) => Math.max(10, Math.round(x * k / 10) * 10);
  return { ...L, book, maxDeployed: Math.min(book, r(L.maxDeployed)), maxPosition: Math.min(book, r(L.maxPosition)), maxShortExposure: L.maxShortExposure ? Math.min(book, r(L.maxShortExposure)) : 0 };
}

/** `proposed` applied to `hard` only where it is stricter → { limits, loosened: [field] }. */
export function tighten(hard = LIMITS, proposed = {}) {
  const out = { ...hard, styleShare: { ...hard.styleShare } }, loosened = [];
  for (const k of CAPS) {
    if (proposed[k] == null) continue;
    const v = Number(proposed[k]);
    if (Number.isFinite(v) && v >= 0 && v <= hard[k]) out[k] = v; else loosened.push(k);
  }
  if (proposed.shortsAllowed != null) { if (proposed.shortsAllowed === false) out.shortsAllowed = false; else if (!hard.shortsAllowed) loosened.push('shortsAllowed'); }
  if (proposed.stopRequired === true) out.stopRequired = true;
  else if (proposed.stopRequired === false && hard.stopRequired) loosened.push('stopRequired');
  for (const [s, v] of Object.entries(proposed.styleShare || {})) {
    if (!(s in out.styleShare)) continue;
    if (Number.isFinite(+v) && +v >= 0 && +v <= hard.styleShare[s]) out.styleShare[s] = +v; else loosened.push('styleShare.' + s);
  }
  if (proposed.dailyLossAction != null) {   // AQ8: only toward a stricter action
    const now = DAILY_ACTIONS.indexOf(hard.dailyLossAction || 'pause'), want = DAILY_ACTIONS.indexOf(proposed.dailyLossAction);
    if (want >= now) out.dailyLossAction = proposed.dailyLossAction; else loosened.push('dailyLossAction');
  }
  if (out.riskMinPct > out.riskMaxPct) out.riskMinPct = out.riskMaxPct;
  return { limits: out, loosened };
}

const clamp01 = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : null);
/** The % of the book risked at this conviction (0..1): the band's floor when conviction is unknown. */
export function riskPct(conviction, L = LIMITS) {
  const c = clamp01(conviction);
  return c == null ? L.riskMinPct : L.riskMinPct + (L.riskMaxPct - L.riskMinPct) * c;
}

/** A position's dollars at its price. */
export const notional = (p) => Math.abs(p.qty) * p.price;
/** Dollars in open positions, long and short. */
export const deployed = (state) => (state.positions || []).reduce((a, p) => a + notional(p), 0);
/** Dollars in open shorts. */
export const shortExposure = (state) => (state.positions || []).filter((p) => p.side === 'short').reduce((a, p) => a + notional(p), 0);
/** Dollars in open positions of one style. */
export const styleDeployed = (state, style) => (state.positions || []).filter((p) => p.style === style).reduce((a, p) => a + notional(p), 0);
/** Dollars lost if every stop filled (a position with no stop counts whole). */
export const openRisk = (state) => (state.positions || []).reduce((a, p) => a + (p.stop != null ? Math.abs(p.qty) * Math.abs(p.price - p.stop) : notional(p)), 0);

/** Skills Q7 (docs/TradeHub/quant-skills-upgrade.md; day-trader-skill trader-risk and trader-exit). MIN_RR: a target
 *  closer than this many R is refused (a level target can sit right above the entry). STOP_SPREADS: a stop closer than
 *  this many estimated spreads (costs.js: the liquidity tier's half spread plus impact, both ways) is noise, not a stop.
 *  Both bind rarely on purpose: the backtest does not apply them, so a tight one would part live from tested. */
export const MIN_RR = 1, STOP_SPREADS = 1;
/** Today's risk at the stops: the open risk of the trades that must be flat by the close (day trades and shorts; a
 *  swing or invest position's risk is overnight and the drawdown halt watches it). */
export const dayRisk = (state) => openRisk({ positions: (state.positions || []).filter((p) => dayStyle(p.style) || p.side === 'short') });

/** The dollars still free for a new position of this style and side, and which cap binds. */
export function room(state, { style, side }, L = LIMITS) {
  const caps = [['position', L.maxPosition], ['deployed', L.maxDeployed - deployed(state)]];
  if (style && L.styleShare[style] != null) caps.push(['style ' + style, L.styleShare[style] * L.maxDeployed - styleDeployed(state, style)]);
  if (side === 'short') caps.push(['short exposure', L.maxShortExposure - shortExposure(state)]);
  let best = caps[0];
  for (const c of caps) if (c[1] < best[1]) best = c;
  return { dollars: Math.max(0, best[1]), binding: best[0] };
}

/** Fractional shares (Tony 2026-12-22: "Helios can trade under 1 share"). Alpaca takes a fraction only as a DAY order,
 *  never short and never inside a bracket, so a fraction is only for a long on a desk that is flat by the close (Day,
 *  Scalp), on a stock Alpaca marks fractionable; its stop goes on right after the fill (quant-bot lib/orders.js). Sizes
 *  step by FRACTION; an order is at least MIN_NOTIONAL dollars (Alpaca's minimum). */
export const FRACTION = 0.001, MIN_NOTIONAL = 1;
/** May this entry take a fraction of a share? Only a Day or Scalp long (flat by the close, so a DAY stop covers it). */
export const fractionalOK = (o) => o.side === 'long' && dayStyle(o.style);
/** `x` shares rounded down to FRACTION (a thousandth of a share). */
export const floorFraction = (x) => Math.floor(x / FRACTION + 1e-6) * FRACTION;

/** One share of an index (Tony 2026-12-30: the Invest lane "should be able to invest with higher capital"). SPY or QQQ with a
 *  stop 5 to 11% away risks $32 to $72 a share, over the band's dollars on a $5,000 book, so the lane never traded. An entry
 *  that asks for it (`oneShare`, an Invest long) and sizes under one share takes exactly one while that share risks at most
 *  this % of the book. Every other cap still applies. */
export const ONE_SHARE_RISK_PCT = 2;
/** May this entry take one share at this stop distance, past the risk band? */
export const oneShareOK = (o, dist, L = LIMITS) => o.oneShare === true && o.style === 'invest' && o.side === 'long' && !o.fractional && dist <= L.book * ONE_SHARE_RISK_PCT / 100 + 0.005;

/** Shares for an entry: the conviction's risk over the stop distance, then every cap → { shares, riskUsd, notional, capped }.
 *  `fractional`: in steps of FRACTION instead of whole shares (only where fractionalOK). `oneShare`: see ONE_SHARE_RISK_PCT. */
export function size({ price, stop, conviction = null, style = 'day', side = 'long', riskPctOverride = null, fractional = false, oneShare = false }, state, L = LIMITS) {
  const capped = [], whole = fractional ? (x) => +floorFraction(x).toFixed(3) : Math.floor;
  const dist = Math.abs(price - stop);
  if (!(price > 0) || !(stop > 0) || !(dist > 0)) return { shares: 0, riskUsd: 0, notional: 0, capped: ['no valid stop'] };
  const pct = riskPctOverride != null ? Math.min(Math.max(riskPctOverride, L.riskMinPct), L.riskMaxPct) : riskPct(conviction, L);
  let shares = whole(L.book * pct / 100 / dist);
  if (shares < 1 && oneShareOK({ oneShare, style, side, fractional }, dist, L)) shares = 1;
  const r = room(state, { style, side }, L);
  const maxByRoom = whole(r.dollars / price);
  if (maxByRoom < shares) { shares = maxByRoom; capped.push(r.binding); }
  // Q7: a day trade or short also fits what is left of the daily loss limit at the stops (checkEntry refuses the rest).
  if (dayStyle(style) || side === 'short') {
    const left = L.book * L.dailyLossPct / 100 - Math.max(0, -(state.dayPnl || 0)) - dayRisk(state), maxByDay = whole(Math.max(0, left) / dist + 1e-9);
    if (maxByDay < shares) { shares = maxByDay; capped.push('daily loss budget'); }
  }
  if (fractional ? !(shares > 0) || shares * price < MIN_NOTIONAL : shares < 1) return { shares: 0, riskUsd: 0, notional: 0, capped: capped.length ? capped : [fractional ? 'under $' + MIN_NOTIONAL + ' at this risk' : 'under one share at this risk'] };
  return { shares, riskUsd: +(shares * dist).toFixed(2), notional: +(shares * price).toFixed(2), riskPct: +pct.toFixed(4), capped };
}

/** The New York minute by which a day trade must be flat. An earlier strategy cutoff wins. */
export function flattenMinute(side, { half = false, flattenBy = null } = {}) {
  const table = half ? FLATTEN_HALF : FLATTEN;
  return Math.min(hhmm(side === 'short' ? table.short : table.long), hhmm(flattenBy) ?? Infinity);
}

/** Is it time to close this short or day trade? */
export function flattenDue(p, nyMinutes, options) {
  return (dayStyle(p.style) || p.side === 'short') && nyMinutes >= flattenMinute(p.side, options);
}

/** The loss guards → { state: 'ok' | 'pause' | 'halt', why }. Halt wins: no new entries until Tony resumes. */
export function guard(state, L = LIMITS) {
  if (state.halted) return { state: 'halt', why: 'halted (kill switch or a drawdown halt); only Tony resumes' };
  if (state.peak > 0 && state.equity != null && state.equity <= state.peak * (1 - L.drawdownPct / 100))
    return { state: 'halt', why: `drawdown ${((1 - state.equity / state.peak) * 100).toFixed(1)}% from the peak $${state.peak.toFixed(2)} (limit ${L.drawdownPct}%)` };
  if (state.paused) return { state: 'pause', why: 'paused' };
  if (state.dayPnl != null && state.dayPnl <= -L.book * L.dailyLossPct / 100)
    return { state: 'pause', why: `today's loss $${(-state.dayPnl).toFixed(2)} reached ${L.dailyLossPct}% of the $${L.book} book; ${LOSS_ACTION_WORDS[L.dailyLossAction] || LOSS_ACTION_WORDS.pause}, and new entries resume at the next session's open` };
  return { state: 'ok', why: '' };
}

/**
 * Can this entry go out? order = { sym, side, qty, price, stop, target?, style, strategy }; ctx = { nyMinutes, half, window,
 * flattenBy, earningsSoon, liquidity? (costs.js liquidityOf) } → { ok, why }. `why` is the first reason in words (it goes to the journal as a skip).
 */
export function checkEntry(o, state, L = LIMITS, ctx = {}) {
  const no = (why) => ({ ok: false, why });
  const g = guard(state, L);
  if (g.state !== 'ok') return no(g.why);
  if (o.side !== 'long' && o.side !== 'short') return no(`the side must be long or short, not ${o.side}`);
  if (o.fractional) {
    if (!fractionalOK(o)) return no('a fraction of a share is only for a Day or Scalp long');
    if (!(o.qty > 0) || !(o.qty * o.price >= MIN_NOTIONAL)) return no('a fraction of a share needs an order of at least $' + MIN_NOTIONAL);
  } else if (!(o.qty >= 1) || !Number.isInteger(o.qty)) return no('the size is not a whole number of shares');
  if (!(o.price > 0)) return no('no price');
  const long = o.side === 'long';
  if (o.side === 'short') {
    if (!L.shortsAllowed) return no('shorts are switched off');
    if (!dayStyle(o.style)) return no('a short is a day trade only');
  }
  if (L.stopRequired || dayStyle(o.style) || o.side === 'short') {
    if (!(o.stop > 0)) return no('every position needs a stop');
    if (long ? o.stop >= o.price : o.stop <= o.price) return no(`the stop ${o.stop} is on the wrong side of ${o.price}`);
  }
  const held = (state.positions || []).find((p) => p.sym === o.sym);
  if (held) return no(held.strategy === o.strategy ? `${o.sym} is already held by this strategy` : `${o.sym} is held by ${held.strategy || 'another strategy'} (one strategy per symbol)`);
  if ((state.positions || []).length >= L.maxPositions) return no(`${L.maxPositions} positions open (the cap)`);
  const n = o.qty * o.price;
  if (n > L.maxPosition + 1e-9) return no(`$${n.toFixed(2)} is over the $${L.maxPosition} per-position cap`);
  if (deployed(state) + n > L.maxDeployed + 1e-9) return no(`would deploy $${(deployed(state) + n).toFixed(2)}, over the $${L.maxDeployed} cap`);
  if (o.style && L.styleShare[o.style] != null && styleDeployed(state, o.style) + n > L.styleShare[o.style] * L.maxDeployed + 1e-9)
    return no(`over the ${o.style} share ($${(L.styleShare[o.style] * L.maxDeployed).toFixed(0)})`);
  if (o.side === 'short' && shortExposure(state) + n > L.maxShortExposure + 1e-9) return no(`over the $${L.maxShortExposure} short exposure cap`);
  if (o.stop > 0) {
    const risk = o.qty * Math.abs(o.price - o.stop), most = L.book * L.riskMaxPct / 100;
    if (risk > most + 0.005 && !(o.qty === 1 && oneShareOK(o, Math.abs(o.price - o.stop), L))) return no(`risks $${risk.toFixed(2)}, over ${L.riskMaxPct}% of the book ($${most.toFixed(2)})`);
  }
  // Q7: the day's loss so far, plus what today's open trades lose if every stop fills, plus this one, must fit the daily
  // loss limit: a day can no longer pass it with every stop honoured (a gap through a stop still can).
  if (o.stop > 0 && (dayStyle(o.style) || o.side === 'short')) {
    const budget = L.book * L.dailyLossPct / 100, lost = Math.max(0, -(state.dayPnl || 0)), open = dayRisk(state), risk = o.qty * Math.abs(o.price - o.stop);
    if (lost + open + risk > budget + 0.005) return no(`today's loss $${lost.toFixed(2)} + open risk $${open.toFixed(2)} + this trade's $${risk.toFixed(2)} would pass the ${L.dailyLossPct}% daily limit ($${budget.toFixed(2)}) if every stop hit`);
  }
  if (o.stop > 0 && o.target > 0) {
    const rr = Math.abs(o.target - o.price) / Math.abs(o.price - o.stop);
    if ((long ? o.target <= o.price : o.target >= o.price) || rr < MIN_RR - 1e-9) return no(`the target is ${rr.toFixed(2)}R away, under the ${MIN_RR}R minimum`);
  }
  if (o.stop > 0) {
    const spread = 2 * slipPerShare(o.price, ctx.liquidity || null, { notional: o.qty * o.price });
    if (Math.abs(o.price - o.stop) < STOP_SPREADS * spread - 1e-9) return no(`the stop is $${Math.abs(o.price - o.stop).toFixed(2)} away, inside the estimated spread ($${spread.toFixed(2)})`);
  }
  if (ctx.earningsSoon) return no(`${o.sym} reports earnings today or next trading day (blackout)`);
  if (ctx.nyMinutes != null) {
    const w = ctx.window;
    if (w && (ctx.nyMinutes < hhmm(w.start) || ctx.nyMinutes >= hhmm(w.end))) return no(`outside the entry window ${w.start}-${w.end}`);
    if (flattenDue({ style: o.style, side: o.side }, ctx.nyMinutes, { half: ctx.half, flattenBy: ctx.flattenBy })) return no('past the time day trades must be flat');
  }
  return { ok: true, why: '' };
}

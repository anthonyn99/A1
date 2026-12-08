// COPY of A1-Priv TradeHub/core/roles.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the four desks (Batch 7 F1, docs/TradeHub/quant-roles.md). Pure; the PC (Scouts, backtests) and
// quant-bot (Traders, promotion) read the same file through tools/sync-core.mjs.
//
// Neo Cortex runs four desks, each a Scout that hunts only its kind of strategy and a Trader that trades only that kind
// (Tony 2026-12-08):
//   day     intraday, flat by the close, longs and shorts        5m to 4h (1m/2m allowed; a scalp is its own desk)
//   swing   multi-day, long only, ends on a time exit            1h to 1d (4h setups included), days to weeks
//   invest  long horizon, long only                              1d or 1w, weeks to months
//   scalp   held an hour at most, longs and shorts, all day      1m, 2m, 5m (core/scalp.js)
// A spec's role is its style (core/scalp.js styleOf): 'scalp' for a scalp, else its horizon. One definition, so the
// Scouts, the Gate, the risk book and the bot never disagree about which desk a strategy belongs to.
import { styleOf, SCALP, scalpGate } from './scalp.js';

export const ROLES = Object.freeze(['day', 'swing', 'invest', 'scalp']);

/** Each desk's rules. `families` are core/family.js familyOf words the desk's Scout must spread its tests over;
 *  `themes` are what the Scout hunts (the prompt and the skill read them). */
export const ROLE_RULES = Object.freeze({
  day: Object.freeze({
    name: 'Day', sides: ['long', 'short'], timeframes: ['1m', '2m', '5m', '15m', '30m', '1h', '2h', '4h'], hold: 'the same session, flat by the close',
    families: ['breakout', 'mean-revert', 'trend', 'event', 'short', 'leader', 'multi-tf'],
    themes: ['opening range', 'VWAP', 'gaps', 'intraday trend', 'mean reversion', 'catalysts today', 'shorts on weak names'],
  }),
  swing: Object.freeze({
    name: 'Swing', sides: ['long'], timeframes: ['1h', '2h', '4h', '1d'], hold: 'days to a few weeks, ended by a time exit',
    families: ['trend', 'breakout', 'mean-revert', 'event', 'leader', 'multi-tf'],
    themes: ['pullbacks in a trend', 'breakouts', 'sector rotation', 'multi-timeframe', 'earnings drift', 'leaders'],
  }),
  invest: Object.freeze({
    name: 'Invest', sides: ['long'], timeframes: ['1d', '1w'], hold: 'weeks to months',
    families: ['trend', 'mean-revert', 'event', 'other'],
    themes: ['trend hold above the 200-day', 'momentum rotation', 'quality and value', 'accumulate zones', 'buying weakness in leaders'],
  }),
  scalp: Object.freeze({
    name: 'Scalp', sides: ['long', 'short'], timeframes: [...SCALP.timeframes], hold: `at most ${SCALP.maxHoldMin} minutes`,
    families: ['scalp', 'leader'],
    themes: ['VWAP', 'bursts', 'leader moves (a sector ETF first)', 'opening drive', 'micro pullbacks', 'both sides'],
  }),
});

/** The desk a spec belongs to ('day' | 'swing' | 'invest' | 'scalp'), or null for a spec with no valid horizon. */
export const roleOf = (spec) => { const r = styleOf(spec); return ROLES.includes(r) ? r : null; };
/** A desk's name for people: "Day", "Swing", "Invest", "Scalp". */
export const roleName = (role) => (ROLE_RULES[role] ? ROLE_RULES[role].name : 'Unknown');
/** The desk's Scout: "Day Scout". */
export const scoutName = (role) => roleName(role) + ' Scout';
/** The desk's Trader: "Scalp Trader". */
export const traderName = (role) => roleName(role) + ' Trader';

/** Why a spec is not this desk's job → reasons (empty = it is). Checks the role, its side and its timeframe; every other
 *  rule stays with checkStrategy. */
export function checkRole(spec, role) {
  const R = ROLE_RULES[role];
  if (!R) return [`unknown desk ${role}: one of ${ROLES.join(', ')}`];
  const mine = roleOf(spec);
  if (mine !== role) return [`not the ${scoutName(role)}'s job: ${mine ? 'a' + (mine === 'invest' ? 'n' : '') + ' ' + roleName(mine).toLowerCase() + ' strategy' : 'no valid horizon'}`];
  const e = [];
  if (!R.sides.includes(spec.side)) e.push(`the ${roleName(role)} desk trades ${R.sides.join(' and ')} only`);
  if (!R.timeframes.includes(spec.timeframe)) e.push(`the ${roleName(role)} desk runs on ${R.timeframes.join(', ')} bars`);
  return e;
}

/** The Invest Gate's own numbers: 15 trades, a 25% drawdown allowed. */
export const INVEST = Object.freeze({ minTrades: 15, maxDD: 0.25 });
/** The Invest Gate: fewer trades (an invest strategy trades rarely), room for a deeper drawdown, and it must beat SPY
 *  held over the same days, on average and in its newest 30% of trades (rep.excess, excessVsBench). */
export const investGate = (G) => ({ ...G, minTrades: INVEST.minTrades, maxDD: Math.max(G.maxDD, INVEST.maxDD), beatBench: true });

/** The Gate a spec must pass: a scalp's (core/scalp.js), an invest strategy's, or the usual one. */
export function gateFor(spec, G) {
  const r = roleOf(spec);
  return r === 'scalp' ? scalpGate(G) : r === 'invest' ? investGate(G) : G;
}

/**
 * How much each trade beat the benchmark held over the same days. `bench` = daily bars [{ t, c }] (SPY), sorted.
 * A long trade's return is exit / entry − 1, a short's the reverse; the benchmark's is its close on or before the exit
 * over its close on or before the entry. → { n, mean, oos, trade, bench } as fractions (oos = the newest 30% by entry,
 * null under 3 there), or null when no trade can be priced against the benchmark.
 */
export function excessVsBench(trades, bench) {
  if (!Array.isArray(trades) || !Array.isArray(bench) || bench.length < 2) return null;
  const closeAt = (t) => {   // the last close at or before t (binary search)
    let lo = 0, hi = bench.length - 1, hit = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (bench[mid].t <= t) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    return hit < 0 ? null : bench[hit].c;
  };
  const rows = [];
  for (const x of [...trades].sort((a, b) => a.entryT - b.entryT)) {
    if (!(x.entry > 0 && x.exit > 0)) continue;
    const b0 = closeAt(x.entryT), b1 = closeAt(x.exitT);
    if (!(b0 > 0 && b1 > 0)) continue;
    const r = x.side === 'short' ? x.entry / x.exit - 1 : x.exit / x.entry - 1, rb = b1 / b0 - 1;
    rows.push({ r, rb, ex: r - rb });
  }
  if (!rows.length) return null;
  const avg = (xs, k) => xs.reduce((a, x) => a + x[k], 0) / xs.length;
  const tail = rows.slice(Math.floor(rows.length * 0.7));
  return { n: rows.length, mean: avg(rows, 'ex'), oos: tail.length >= 3 ? avg(tail, 'ex') : null, trade: avg(rows, 'r'), bench: avg(rows, 'rb') };
}

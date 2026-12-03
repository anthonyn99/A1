// COPY of A1-Priv TradeHub/core/verdict.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The verdict (GO / WATCH / NO-GO) of a scored signal, and the short-term tape it reads. Split from score.js
// (2026-12-03) when the tape rules took it over the 400-line cap; score.js re-exports everything here. Pure.
import { nyClock, nyMidnight } from './clock.js';

// Until Phase 6 has measured a setup: the score alone.
export const GO_SCORE = 72, NOGO_SCORE = 45;
// Once measured: expected value in R.
export const EV_GO = 0.25, N_GO = 30, SCORE_GO = 65, T1_GO = 1.2, T1_NOGO = 0.8, HOSTILE = 30, SHRINK_K = 20;
// 2026-12-01 (Tony: nothing in GO or WATCH for days while the market rose off its low). Three vetoes were too blunt:
// - a hostile regime is hostile only when its short-term momentum agrees (a long in a Rebound is not vetoed, a short
//   in a Pullback is not), MOMENTUM_TURN = the momentum part's midpoint;
// - a negative EV from fewer than EV_VETO_N past signals is noise, not evidence: it can no longer make NO-GO on its
//   own (GO still needs N_GO in the bucket, so such a setup tops out at WATCH);
// - a level nearer than T1_NOGO with T2 at least T2_ROOM R away is a level to break, so WATCH (watch for the break),
//   not NO-GO.
export const MOMENTUM_TURN = 50, EV_VETO_N = 20, T2_ROOM = 2;
// 2026-12-03 (Tony: "every day 0 GO/WATCH, everything NO-GO ... look at what the stocks are doing short-term as well").
// Graded on the real ledger (1,428 entered signals, Sep to Dec 2026): the backtest EV vetoed 263 of 500 recent signals
// while the NO-GO ones made +0.16 R a signal on average, more than WATCH. What told winners from losers was the
// short-term tape: SPY's last 3 sessions moving the trade's way (+0.34 / +0.30 R in each half against -0.12 / -0.07 R)
// with the setup's momentum factor at least MOM_GO (+0.19 / +0.21 R), and the stock's own 3 days. So:
//   NO-GO  T1 too near, score under NOGO_TAPE, a measured EV under EV_VETO over EV_VETO_N signals, or the tape against
//          the trade with weak momentum or the stock's own 3 days against it too;
//   GO     the tape with it, momentum at least MOM_GO, T1 at least T1_GO, no hurdle and no EV veto;
//   WATCH  between. Without SPY's bars, and for swing setups, the earlier rules stand (with the softer EV veto).
// In that test (day setups) GO made +0.27 R a signal (n 374), WATCH +0.28, NO-GO -0.07.
export const TAPE_DAYS = 3, MOM_GO = 0.6, NOGO_TAPE = 40, EV_VETO = -0.10;
/** The regime's short-term momentum (0 to 100) from a live snapshot (parts.momentum) or a backtest day (momentum). */
export const momentumOf = (rg) => (!rg ? null : Number.isFinite(rg.momentum) ? rg.momentum : rg.parts && Number.isFinite(rg.parts.momentum) ? rg.parts.momentum : null);

/** The last of `bars` (daily, oldest first) that closed before `cut` (exclusive) → its index, or -1. */
function lastBeforeT(bars, cut) {
  let lo = 0, hi = bars.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (bars[m].t < cut) { at = m; lo = m + 1; } else hi = m - 1; }
  return at;
}
const retOver = (bars, j, n) => (j >= n && bars[j - n].c > 0 ? bars[j].c / bars[j - n].c - 1 : null);
/** The short-term tape a signal is made in, from closed daily bars only → { spy3, own3, spy20, own20 } (returns, as
 *  fractions; null where unknown). A day signal reads the closes before its session; a swing one its own close. */
export function tapeOf(cand, ctx) {
  const day = cand.horizon === 'day';
  const cut = day ? nyMidnight(nyClock(cand.at).date) : cand.at + 1;
  const spy = Array.isArray(ctx.spy) && ctx.spy.length ? ctx.spy : null;
  const own = day ? ctx.daily : ctx.main;
  const sj = spy ? lastBeforeT(spy, cut) : -1, oj = own && own.length ? (day ? lastBeforeT(own, cut) : ctx.i) : -1;
  return {
    spy3: sj >= 0 ? retOver(spy, sj, TAPE_DAYS) : null, own3: oj >= 0 ? retOver(own, oj, TAPE_DAYS) : null,
    spy20: sj >= 0 ? retOver(spy, sj, 20) : null, own20: oj >= 0 ? retOver(own, oj, 20) : null,
  };
}

/** A regime hostile to `dir`: under 30 for a long (over 70 for a short) with its momentum not turned the trade's way. */
export function hostileOf(score, momentum, dir) {
  if (!Number.isFinite(score)) return false;
  const turning = Number.isFinite(momentum) && (dir === 'long' ? momentum >= MOMENTUM_TURN : momentum < MOMENTUM_TURN);
  return !turning && (dir === 'long' ? score < HOSTILE : score > 100 - HOSTILE);
}

/** GO / WATCH / NO-GO → `{ verdict, ev, p, n, backtested }`.
 *  With `stats`: `p = (wins + 20·p₀)/(n + 20)`, `EV = p·avgWinR − (1−p)·avgLossR − costR`;
 *  GO = EV ≥ 0.25 R, n ≥ 30 in the signal's regime bucket, an edge the
 *  calibration found significant, score ≥ 65, T1 ≥ 1.2 R and a regime that is not
 *  hostile; NO-GO = EV < 0 over at least 20 signals, a hostile regime (under 30 for
 *  a long, over 70 for a short, unless its momentum has turned the trade's way),
 *  score < 45 or T1 < 0.8 R with T2 under 2 R; WATCH between.
 *  Without it ("not yet backtested"): GO = score ≥ 72 and T1 ≥ 1.2 R; NO-GO =
 *  score < 45, a hostile regime or that T1; WATCH between. With the stock's sector
 *  known (marketRegime + sectorRegime), the regime is hostile only when both are. */
export function verdictOf({ score, rr, regimeScore, regimeMomentum = null, dir, hurdle = null, marketRegime = null, sectorRegime = null, tape = null, momentum = null }, stats = null) {
  const capped = hurdle != null;   // a level to clear first: at best WATCH
  if (tape && tape.spy3 != null && Number.isFinite(momentum)) return tapeVerdict({ score, rr, dir, capped, tape, momentum }, stats);
  const hostile = sectorRegime && Number.isFinite(sectorRegime.score) && marketRegime
    // With the stock's own sector known (sector-regime.js): vetoed only when the market AND its sector are hostile.
    ? hostileOf(marketRegime.score, marketRegime.momentum, dir) && hostileOf(sectorRegime.score, sectorRegime.momentum, dir)
    : hostileOf(regimeScore, regimeMomentum, dir);
  const t1 = rr ? rr[0] : 0, t2 = rr ? rr[1] : 0;
  const t1Bad = t1 < T1_NOGO && !(t2 >= T2_ROOM);   // a near level with room beyond it is WATCH, not NO-GO
  if (stats && stats.n > 0) {
    const p0 = Number.isFinite(stats.p0) ? stats.p0 : stats.wins / stats.n;
    const p = (stats.wins + SHRINK_K * p0) / (stats.n + SHRINK_K);
    const ev = p * stats.avgWinR - (1 - p) * stats.avgLossR - (stats.costR || 0);
    // A regime bucket with under 30 past signals, or an edge not told apart from chance, never makes GO.
    const sample = Number.isFinite(stats.bucketN) ? stats.bucketN : stats.n;
    const evBad = ev < EV_VETO && stats.n >= EV_VETO_N;
    const verdict = evBad || hostile || score < NOGO_SCORE || t1Bad ? 'NO-GO'
      : !capped && ev >= EV_GO && sample >= N_GO && stats.significant !== false && score >= SCORE_GO && t1 >= T1_GO ? 'GO' : 'WATCH';
    return { verdict, ev, p, n: stats.n, backtested: true };
  }
  const verdict = score < NOGO_SCORE || hostile || t1Bad ? 'NO-GO' : !capped && score >= GO_SCORE && t1 >= T1_GO ? 'GO' : 'WATCH';
  return { verdict, ev: null, p: null, n: 0, backtested: false };
}

/** The measured EV of `stats` (verdictOf's shrunk win rate) → { ev, p }, or null without stats. */
export function evOf(stats) {
  if (!stats || !(stats.n > 0)) return null;
  const p0 = Number.isFinite(stats.p0) ? stats.p0 : stats.wins / stats.n;
  const p = (stats.wins + SHRINK_K * p0) / (stats.n + SHRINK_K);
  return { ev: p * stats.avgWinR - (1 - p) * stats.avgLossR - (stats.costR || 0), p };
}
/** The verdict with the short-term tape known (2026-12-03; the rules at TAPE_DAYS above). */
export function tapeVerdict({ score, rr, dir, capped, tape, momentum }, stats = null) {
  const sgn = dir === 'long' ? 1 : -1;
  const withIt = tape.spy3 * sgn > 0, against = tape.spy3 * sgn < 0, ownAgainst = tape.own3 != null && tape.own3 * sgn < 0;
  const t1 = rr ? rr[0] : 0, t2 = rr ? rr[1] : 0;
  const t1Bad = t1 < T1_NOGO && !(t2 >= T2_ROOM);
  const e = evOf(stats), evBad = !!e && e.ev < EV_VETO && stats.n >= EV_VETO_N;
  const verdict = t1Bad || score < NOGO_TAPE || evBad || (against && (momentum < MOM_GO || ownAgainst)) ? 'NO-GO'
    : !capped && withIt && momentum >= MOM_GO && t1 >= T1_GO ? 'GO' : 'WATCH';
  return { verdict, ev: e ? e.ev : null, p: e ? e.p : null, n: e ? stats.n : 0, backtested: !!e };
}


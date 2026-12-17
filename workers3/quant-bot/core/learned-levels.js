// COPY of A1-Priv TradeHub/core/learned-levels.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the Scanner learns its own stop and first target (Batch 5 D8b, docs/TradeHub/quant-desk.md). Pure.
//
// Once a week the runner's close job (tools/quant-runner.mjs learnStep) rebuilds, per setup, two multipliers from the
// graded ledger and stores them beside the live record (`calibration.levels`); score.js planOf applies them to every new
// signal of that setup:
//   stopX  the stop's distance from the entry, 0.6 to 1 (a tighter stop; the base rule is 1)
//   t1X    the first target's distance from the entry, 0.6 to 1 (a nearer T1; T2 is untouched)
// Only tighter and nearer, because only those can be measured from the ledger: grading stops at the exit, so what a wider
// stop or a farther target would have done is unknown (Helios's bar replay, core/mistakes.js, covers those). The
// replay follows grade.js (entered in the zone; the stop before T1) with one change: a trade that reached T1 is out at T1.
// grade.js credits a T1 trade with T2 when it runs there and still with T1 when it falls back to the entry, which no one
// order can do; that payoff is worth more than T1, so on random prices any tighter stop looked better (+0.03R a trade on
// driftless random walks, measured 2026-12-07). The base rule is replayed the same way, so every comparison is like for
// like. Where the order inside the ledger's numbers is unknown, it takes the cautious reading, as
// grade.js does: a trade whose worst dip reached the tighter stop counts as stopped; a stopped trade counts as reaching a
// nearer T1 only by its best excursion BEFORE the stop bar (`mfe0`, recorded from 2026-12-07; older grades: never).
// R is the risk taken: a tighter stop means more shares for the same dollars, so its wins count more and its losses the
// same -1. Batch 16 HR7: every result is after trading costs (scan-cost.js), which a tighter stop pays more of in R.
//
// Guarded three ways: a setup needs MIN_N finished trades; the best pair is chosen on the OLDER 70% and kept only when it
// beats the base rule on the NEWEST 30% (at least MIN_HOLD trades, a gain of at least MIN_GAIN R a trade, bootstrap p under 0.05;
// the minimum gain because a tighter stop's changes are many small wins and a few big losses, which a small bootstrap
// reads too kindly). Measured on random walks graded by grade.js (realistic bars, 100 to 200 signals a sample): 4 to 5
// samples in 100 move one step, the test's 5%, and a step that is not confirmed walks back the next week); and a value
// moves at most STEP a week toward it (or back toward 1 when it stops winning), never outside the bounds.
//
//   outcome(sig, { stopX, t1X }) → the result in R of the risk taken (out at T1) | null (never entered)
//   learnLevels(signals, prev, { now }) → { v, week, at, setups: { setup: { stopX, t1X, n, hold, best, moved, why } } }
//   levelsOf(calibration, setup) → { stopX, t1X } | null (null when both are 1)
import { bootstrapMean, rng } from './fit.js';
import { nyClock } from './clock.js';
import { costR } from './scan-cost.js';

export const LEVELS_V = 1, STEP = 0.1, LO = 0.6, HI = 1, MIN_N = 60, MIN_HOLD = 20, TRAIN = 0.7, P_MAX = 0.05, MIN_GAIN = 0.1, DAYS = 90;
export const GRID = [0.6, 0.7, 0.8, 0.9, 1];
const DAY = 86_400_000, EPS = 1e-9;
const r2 = (x) => Math.round(x * 100) / 100;
const clamp = (x) => Math.max(LO, Math.min(HI, x));

/** The ISO week of a New York day (YYYY-Www): the once-a-week key. */
export function weekOf(ms) {
  const d = new Date(nyClock(ms).date + 'T12:00:00Z'), wd = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - wd + 3);
  const y = d.getUTCFullYear(), first = new Date(Date.UTC(y, 0, 4));
  return `${y}-W${String(1 + Math.round(((d - first) / DAY - 3 + ((first.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0')}`;
}

/** What a finished signal would have made with its stop at `stopX` and T1 at `t1X` of their distances: grade.js's rules,
 *  out at T1 once it is reached (see above). */
export function outcome(sig, { stopX = 1, t1X = 1 } = {}) {
  if (!sig || !Number.isFinite(sig.r) || !Array.isArray(sig.rr)) return null;
  const rr1 = Number(sig.rr[0]), rr2 = Number(sig.rr[1]);
  if (!(rr1 > 0) || !(rr2 >= rr1)) return null;
  const S = stopX, T1 = rr1 * t1X, mae = Number(sig.mae) || 0, mfe = Number(sig.mfe) || 0;
  const cost = costR(sig), stopped = -1 - cost / S, at = (v) => (v - cost) / S;   // results in R of the risk taken (risk S of the original), after costs
  if (sig.status === 'target1' || sig.status === 'target2') {
    if (S < 1 && mae >= S - EPS) return stopped;   // the dip came before T1 (after T1 it never goes under the entry)
    return at(T1);
  }
  if (sig.status === 'stopped') {
    if (S < 1) return stopped;                       // it went through the tighter stop on its way to the old one
    return Number.isFinite(sig.mfe0) && sig.mfe0 >= T1 - EPS ? at(T1) : stopped;
  }
  if (sig.status === 'expired') {
    if (S < 1 && mae >= S - EPS) return stopped;
    return mfe >= T1 - EPS ? at(T1) : at(sig.r);
  }
  return null;
}

const usable = (s, from) => s && s.done && s.horizon !== 'invest' && Number.isFinite(s.r) && Array.isArray(s.rr) && Number.isFinite(s.at) && s.at >= from && s.setup;
const meanOf = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const words = (x, what, less) => (x >= 1 - EPS ? null : `${what} ${Math.round((1 - x) * 100)}% ${less}`);

/** Rebuilds every setup's learned levels from the ledger, one step from `prev` (the stored calibration.levels). */
export function learnLevels(signals = [], prev = null, { now = Date.now(), resamples = 1000 } = {}) {
  const from = now - DAYS * DAY, old = (prev && prev.setups) || {}, setups = {};
  const bySetup = new Map();
  for (const s of signals || []) if (usable(s, from)) (bySetup.get(s.setup) || bySetup.set(s.setup, []).get(s.setup)).push(s);
  for (const name of new Set([...bySetup.keys(), ...Object.keys(old)])) {
    const was = old[name] || { stopX: 1, t1X: 1 }, list = (bySetup.get(name) || []).sort((a, b) => a.at - b.at);
    const toward = (a, b) => clamp(r2(a + Math.max(-STEP, Math.min(STEP, b - a))));
    if (list.length < MIN_N) {   // too few: a learned value walks back to the base rule
      const back = { stopX: toward(was.stopX, 1), t1X: toward(was.t1X, 1) };
      if (back.stopX < 1 || back.t1X < 1 || old[name]) setups[name] = { ...back, n: list.length, hold: null, best: null, moved: back.stopX !== was.stopX || back.t1X !== was.t1X, why: `${list.length} finished trades, ${MIN_N} needed; back toward the base rule` };
      continue;
    }
    const k = Math.floor(list.length * TRAIN), train = list.slice(0, k), hold = list.slice(k);
    let best = { stopX: 1, t1X: 1, mean: -Infinity };
    for (const sx of GRID) for (const tx of GRID) {
      const m = meanOf(train.map((s) => outcome(s, { stopX: sx, t1X: tx })).filter(Number.isFinite));
      if (m > best.mean + EPS) best = { stopX: sx, t1X: tx, mean: m };
    }
    const deltas = hold.map((s) => { const v = outcome(s, best), b = outcome(s); return Number.isFinite(v) && Number.isFinite(b) ? v - b : null; }).filter(Number.isFinite);
    const gain = meanOf(deltas), boot = deltas.length ? bootstrapMean(deltas, { resamples, random: rng(7) }) : { p: 1 };
    const isBase = best.stopX === 1 && best.t1X === 1;
    const wins = !isBase && deltas.length >= MIN_HOLD && gain >= MIN_GAIN && boot.p < P_MAX;
    const next = wins ? { stopX: toward(was.stopX, best.stopX), t1X: toward(was.t1X, best.t1X) } : { stopX: toward(was.stopX, 1), t1X: toward(was.t1X, 1) };
    const change = [words(next.stopX, 'stop', 'tighter'), words(next.t1X, 'first target', 'nearer')].filter(Boolean).join(', ') || 'the base rule';
    const why = wins
      ? `${change}: on the newest ${deltas.length} trades it would have made ${gain >= 0 ? '+' : ''}${r2(gain).toFixed(2)}R a trade more (learned on the ${train.length} before them)`
      : isBase ? `${change}: no tighter stop or nearer target did better on the older ${train.length} trades`
        : `${change}: the best on the older trades (${words(best.stopX, 'stop', 'tighter') || 'same stop'}, ${words(best.t1X, 'first target', 'nearer') || 'same target'}) did not beat the base rule on the newest ${deltas.length}`;
    setups[name] = { ...next, n: list.length, hold: { n: deltas.length, gainR: r2(gain), p: r2(boot.p) }, best: { stopX: best.stopX, t1X: best.t1X }, moved: next.stopX !== was.stopX || next.t1X !== was.t1X, why };
  }
  return { v: LEVELS_V, week: weekOf(now), at: now, setups };
}

/** The learned levels score.js applies to a setup → { stopX, t1X } | null (nothing learned, or both back at 1). */
export function levelsOf(cal, setup) {
  const x = cal && cal.levels && cal.levels.v === LEVELS_V && cal.levels.setups ? cal.levels.setups[setup] : null;
  if (!x) return null;
  const stopX = clamp(Number(x.stopX) || 1), t1X = clamp(Number(x.t1X) || 1);
  return stopX < 1 || t1X < 1 ? { stopX, t1X } : null;
}

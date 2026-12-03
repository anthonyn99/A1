// Neo Cortex N5 lifecycle settings (A1-Priv docs/TradeHub/quant/n4-05.md "Rules"): defaults, ranges and the
// patch Tony's Control sends. No imports, so lib/state.js and lib/lifecycle.js can both read it.
// 2026-12-03 (Tony: no shadow testing, far faster strategy testing): the shadow stage and its match rule are gone; more
// strategies run at once (maxLive 10, up to 12), trials are judged sooner, and a trial with no measured edge after
// `bumpAfter` sessions makes room for a waiting strategy with a better backtest.
export const LIFE_DEFAULTS = Object.freeze({
  maxLive: 10, trialMaxSessions: 10, bumpAfter: 3,
  keep: Object.freeze({ minTrades: 10, minSessions: 3, minWinRate: 50, minPF: 1.1 }),
  kill: Object.freeze({ wilsonUpper: 40, minTrades: 10, sleeveDD: 8, driftBand: 25, driftMinSignals: 10 }),
});
// [min, max, whole number?] for each setting Tony may change (N6's Control).
export const LIFE_RANGES = {
  maxLive: [1, 12, true], trialMaxSessions: [3, 60, true], bumpAfter: [1, 20, true],
  'keep.minTrades': [5, 100, true], 'keep.minSessions': [1, 30, true], 'keep.minWinRate': [0, 100, false], 'keep.minPF': [0.5, 5, false],
  'kill.wilsonUpper': [0, 100, false], 'kill.minTrades': [5, 100, true], 'kill.sleeveDD': [1, 50, false],
  'kill.driftBand': [5, 100, false], 'kill.driftMinSignals': [3, 100, true],
};
/** Settings the shadow stage had: dropped on read and ignored in a patch (an old page may still send them). */
const RETIRED = ['shadowSessions', 'matchMin'];
/** Lifecycle settings with every default filled in. */
export function lifeSettings(stored = {}) {
  const out = { ...LIFE_DEFAULTS, ...stored, keep: { ...LIFE_DEFAULTS.keep, ...(stored.keep || {}) }, kill: { ...LIFE_DEFAULTS.kill, ...(stored.kill || {}) } };
  for (const k of RETIRED) delete out[k];
  return out;
}

/** A lifecycle patch → the merged settings, or throws with the reason. */
export function patchLife(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('lifecycle must be an object');
  const next = lifeSettings(current);
  for (const [k, v] of Object.entries(patch)) {
    if (RETIRED.includes(k)) continue;
    if (k === 'keep' || k === 'kill') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('lifecycle.' + k + ' must be an object');
      for (const [kk, vv] of Object.entries(v)) { check(k + '.' + kk, vv); next[k] = { ...next[k], [kk]: vv }; }
    } else { check(k, v); next[k] = v; }
  }
  return next;
}
function check(key, value) {
  const range = LIFE_RANGES[key];
  if (!range) throw new Error('unknown lifecycle setting: ' + key);
  const [lo, hi, whole] = range;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < lo || value > hi || (whole && !Number.isInteger(value))) {
    throw new Error(`lifecycle.${key} must be ${whole ? 'a whole number ' : ''}from ${lo} to ${hi}`);
  }
}


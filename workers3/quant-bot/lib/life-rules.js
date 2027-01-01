// Helios N5 lifecycle settings (A1-Priv docs/TradeHub/quant/n4-05.md "Rules"): defaults, ranges and the
// patch Tony's Control sends. No imports, so lib/state.js and lib/lifecycle.js can both read it.
// 2026-12-03 (Tony: no shadow testing, far faster strategy testing): the shadow stage and its match rule are gone; more
// strategies run at once (maxLive 10, up to 12), trials are judged sooner, and a trial with no measured edge after
// `bumpAfter` sessions makes room for a waiting strategy with a better backtest.
// 2026-12-05 evening (Tony: "ensure the failure threshold for each strat makes sense. Be reasonable"): the old rules judged
// a trial on 5 trades in 3 sessions and asked every strategy for a 50% win rate, which retires a sound 3 R strategy that
// wins 35% of the time and keeps nothing that has not had luck. Now a trial is judged on 20 trades (or 10 sessions and
// 10 trades) by its profit factor and its average R, the win rate floor is a sanity floor (30%), and the early stop
// needs evidence: the win rate's 90% upper bound under the strategy's OWN backtest win rate less 10 points (and under
// 40%), or the average R's 90% upper bound below zero, after 15 trades. A kept strategy that stops working (its last
// `recentN` trades average under `recentMinR`) is stopped too. A stopped strategy is inactive, never deleted: Tony
// reactivates it for a fresh trial (lib/lifecycle.js postStage 'reactivate'), and the PC re-tests inactive ones weekly.
// 2027-01-01 (Tony): a strategy these rules take off paper goes back to shadow with a fresh record and can earn its place
// again (lib/lifecycle.js offPaper); `trialMaxSessions` (too rare to judge) never applies to an invest strategy.
// Batch 7 F4 (docs/TradeHub/quant-roles.md): each desk's Trader has its own strategy slots (`slots`, inside maxLive):
// a desk's shadow strategy takes a paper slot only from its own desk, and makes room only by bumping a trial of its own desk.
// 2027-01-01 (Tony): Day 10, Swing 10, Scalp 10, Invest stays 2, so 32 in all (was 4/3/3/2 in 12). What made it fit the free
// plan: a minute's due strategies go out in packs (lib/paper-tick.js), and the review and the entry step write in one query.
/** How the reason of a strategy taken off paper ends (lib/lifecycle.js offPaper); alerts, the Desk and the brief read it. */
export const BACK_IN_SHADOW = '; back in shadow with a fresh record, and it can earn its paper place again';
/** Was this stage move a strategy taken off paper and put back in shadow? */
export const leftPaper = (stage, why) => stage === 'shadow' && String(why || '').endsWith(BACK_IN_SHADOW);
export const LIFE_DEFAULTS = Object.freeze({
  maxLive: 32, trialMaxSessions: 25, bumpAfter: 8,
  // Batch 12 AQ5: 1 = conviction from the calibrated win chance and payoff (core/forecast.js calibratedConviction, which
  // beat the expected-R rule on the held-back shadow trades: A1-Priv docs/TradeHub/quant/alleq-sizing.json); 0 = the old rule.
  calibratedSizing: 1,
  slots: Object.freeze({ day: 10, swing: 10, invest: 2, scalp: 10 }),
  keep: Object.freeze({ minTrades: 20, minSessions: 10, minWinRate: 30, minPF: 1.15, minExpectancyR: 0.05 }),
  kill: Object.freeze({ wilsonUpper: 40, minTrades: 15, sleeveDD: 10, driftBand: 35, driftMinSignals: 15, recentN: 20, recentMinR: -0.1 }),
  // 2026-12-05 night (Tony: "ensure all new strats are tried on shadow first before moving to paper ... test anything and
  // everything in shadow, it's Helios's playground"): every new strategy starts in shadow (uncapped, no orders) and
  // moves to paper when its OWN forward shadow record earns it: `minTrades` closed shadow trades (or `minSessions` sessions
  // with 10 trades), profit factor `minPF`, win rate `minWinRate`, a profit. It is stopped in shadow only on evidence:
  // after `failMinSessions` sessions and `failMinTrades` trades with a profit factor under `failPF` and a loss, or nearly no
  // trades (under 5) after `rareSessions` sessions.
  // Batch 5 D8: by style. `minTrades` is a swing strategy's count; a day trade needs `dayTrades`, a scalp `scalpTrades`
  // (or `minSessions` sessions with `scalpSessionTrades`: scalps trade often, so ten sessions must carry real numbers).
  // Batch 7 F1: an invest strategy trades rarely and holds for weeks: `investTrades` closed trades, or `investSessions`
  // sessions with `investSessionTrades`; it is never stopped as "too rare" (it trades rarely by design).
  shadow: Object.freeze({ minTrades: 20, dayTrades: 30, scalpTrades: 100, scalpSessionTrades: 60, investTrades: 8, investSessions: 30, investSessionTrades: 5, minSessions: 10, minPF: 1.15, minWinRate: 30, failPF: 0.9, failMinTrades: 30, failMinSessions: 10, rareSessions: 40, minDays: 5, luckFdr: 0.2 }),
  // Batch 11 E1d: `luckFdr` is the share of promotions allowed to be luck when every shadow record races at once
  // (Benjamini-Hochberg over each record's p-value, lib/lifecycle.js luckCheck). 1 turns the check off.
  // Batch 16 HR2: `minDays` is how many different days must have closed a trade before a record is judged either way. One
  // signal from a leader (SOXX) fires on every ticker at once, so 37 trades at 2:05 PM on December 9 were one event, yet
  // they met every trade count.
});
// [min, max, whole number?] for each setting Tony may change (N6's Control).
export const LIFE_RANGES = {
  maxLive: [1, 32, true], trialMaxSessions: [3, 60, true], bumpAfter: [1, 20, true], calibratedSizing: [0, 1, true],
  'slots.day': [0, 12, true], 'slots.swing': [0, 12, true], 'slots.invest': [0, 12, true], 'slots.scalp': [0, 12, true],
  'keep.minTrades': [5, 100, true], 'keep.minSessions': [1, 30, true], 'keep.minWinRate': [0, 100, false], 'keep.minPF': [0.5, 5, false],
  'keep.minExpectancyR': [-1, 2, false],
  'kill.wilsonUpper': [0, 100, false], 'kill.minTrades': [5, 100, true], 'kill.sleeveDD': [1, 50, false],
  'kill.driftBand': [5, 100, false], 'kill.driftMinSignals': [3, 100, true], 'kill.recentN': [10, 100, true], 'kill.recentMinR': [-2, 1, false],
  'shadow.minTrades': [5, 200, true], 'shadow.dayTrades': [5, 300, true], 'shadow.scalpTrades': [20, 1000, true], 'shadow.scalpSessionTrades': [10, 500, true], 'shadow.investTrades': [3, 100, true], 'shadow.investSessions': [5, 250, true], 'shadow.investSessionTrades': [1, 100, true],'shadow.minSessions': [1, 60, true], 'shadow.minPF': [0.5, 5, false], 'shadow.minWinRate': [0, 100, false],
  'shadow.failPF': [0, 2, false], 'shadow.failMinTrades': [5, 500, true], 'shadow.failMinSessions': [1, 120, true], 'shadow.rareSessions': [5, 250, true], 'shadow.minDays': [2, 60, true], 'shadow.luckFdr': [0.01, 1, false],
};
/** Settings the shadow stage had: dropped on read and ignored in a patch (an old page may still send them). */
const RETIRED = ['shadowSessions', 'matchMin'];
/** Lifecycle settings with every default filled in. */
export function lifeSettings(stored = {}) {
  const out = { ...LIFE_DEFAULTS, ...stored, keep: { ...LIFE_DEFAULTS.keep, ...(stored.keep || {}) }, kill: { ...LIFE_DEFAULTS.kill, ...(stored.kill || {}) }, shadow: { ...LIFE_DEFAULTS.shadow, ...(stored.shadow || {}) }, slots: { ...LIFE_DEFAULTS.slots, ...(stored.slots || {}) } };
  for (const k of RETIRED) delete out[k];
  return out;
}

/** A lifecycle patch → the merged settings, or throws with the reason. */
export function patchLife(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('lifecycle must be an object');
  const next = lifeSettings(current);
  for (const [k, v] of Object.entries(patch)) {
    if (RETIRED.includes(k)) continue;
    if (k === 'keep' || k === 'kill' || k === 'shadow' || k === 'slots') {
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


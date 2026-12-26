// COPY of A1-Priv TradeHub/core/scan-cost.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: what the Scanner's signals are worth after trading costs (Batch 16 HR7, docs/TradeHub/helios-refine-6.md §8).
// Pure. grade.js grades a signal before costs; a tight stop makes the cost a big share of the risk, so a setup can look
// fine in the ledger and still lose money. Everything the Scanner learns from its record reads the result after costs.
//
//   MIN_STOP_PCT        a day trade's stop must be at least this far (% of price), or costs eat it (§5: a year replayed)
//   tightStop(s)        the words for a day signal whose stop is nearer than that, or null
//   costR(s)            a round trip's cost in R; netR(s) = the graded result after it (null when never entered)
//   payTable(signals)   the finished record by what could matter: stop width, side, today's session
//   changesOf(a, b)     what the Scanner changed in itself between two calibrations, in words

/** A day signal needs a stop at least this far from its entry, in % of price. */
export const MIN_STOP_PCT = 0.9;
/** Slippage and spread, each way, in hundredths of a percent of price (the replay's figure). */
export const COST_BPS = 2;
const fin = Number.isFinite;
const r3 = (x) => Math.round(x * 1000) / 1000;

/** The stop's distance from the entry, in % of price (null without prices). */
export const stopPctOf = (s) => (s && s.entry > 0 && s.stop > 0 ? Math.abs(s.entry - s.stop) / s.entry * 100 : null);

/** Why a day signal's stop is too near to pay for the trade, or null. Swing and invest signals are not limited here. */
export function tightStop(s) {
  const pct = s && s.horizon === 'day' ? stopPctOf(s) : null;
  return pct == null || pct >= MIN_STOP_PCT - 1e-9 ? null : `the stop is only ${pct.toFixed(2)}% away, so trading costs eat the trade (${MIN_STOP_PCT}% or more pays)`;
}

/** A round trip's cost in R of the signal's own risk (0 when its prices are unknown). */
export function costR(s) {
  const pct = stopPctOf(s);
  return pct > 0 ? 2 * COST_BPS / 100 / pct : 0;
}
/** A finished signal's result in R after costs, or null when it was never entered. */
export const netR = (s) => (s && fin(s.r) ? s.r - costR(s) : null);

/** A group's record: trades, days, the mean after costs and before, and the t of its daily means (same-day signals move together). */
function groupOf(list) {
  const by = new Map();
  let net = 0, gross = 0;
  for (const s of list) {
    const n = netR(s), d = Math.floor(s.at / 86_400_000);
    net += n; gross += s.r;
    const x = by.get(d) || by.set(d, [0, 0]).get(d);
    x[0] += n; x[1]++;
  }
  const days = [...by.values()].map(([sum, k]) => sum / k), m = days.reduce((a, b) => a + b, 0) / (days.length || 1);
  const sd = days.length > 1 ? Math.sqrt(days.reduce((a, b) => a + (b - m) ** 2, 0) / (days.length - 1)) : 0;
  return { n: list.length, days: days.length, net: list.length ? r3(net / list.length) : null, gross: list.length ? r3(gross / list.length) : null,
    t: sd > 0 ? Math.round(m / (sd / Math.sqrt(days.length)) * 10) / 10 : null };
}

/** Entered day signals split by what could matter → { wide, tight, long, short, with, mixed, against } (groupOf each; the
 *  splits after the first read only signals whose stop is wide enough to trade). */
export function payTable(signals = []) {
  const all = (signals || []).filter((s) => s && s.horizon === 'day' && fin(s.r) && fin(s.at) && stopPctOf(s) != null);
  const wide = all.filter((s) => !tightStop(s)), side = (k) => wide.filter((s) => s.today && s.today.side === k);
  return { wide: groupOf(wide), tight: groupOf(all.filter((s) => tightStop(s))), long: groupOf(wide.filter((s) => s.dir === 'long')), short: groupOf(wide.filter((s) => s.dir === 'short')),
    with: groupOf(side('with')), mixed: groupOf(side('mixed')), against: groupOf(side('against')) };
}

/** Is a live cell a losing record: 20 or more trades with a negative average after costs? */
const losing = (c) => !!(c && c.n >= 20 && c.wins * c.avgWinR - (c.n - c.wins) * c.avgLossR < 0);

/** What changed between two calibrations → [{ setup, what }], plain words, at most `max`. */
export function changesOf(before, after, max = 8) {
  const out = [], A = (before && before.live && before.live.v === (after && after.live && after.live.v) && before.live.setups) || null, B = (after && after.live && after.live.setups) || {};
  if (A) for (const [setup, x] of Object.entries(B)) {
    const was = losing(A[setup] && A[setup].all), is = losing(x.all);
    if (was !== is) out.push({ setup, what: is ? 'its live record turned negative after costs, so it counts against new signals and cannot make a GO' : 'its live record is no longer negative after costs' });
  }
  const la = (before && before.levels && before.levels.setups) || {}, lb = (after && after.levels && after.levels.setups) || {};
  for (const [setup, x] of Object.entries(lb)) {
    const p = la[setup] || { stopX: 1, t1X: 1 };
    if (x.stopX !== p.stopX) out.push({ setup, what: `stop moved from ${Math.round(p.stopX * 100)}% to ${Math.round(x.stopX * 100)}% of its rule's distance` });
    if (x.t1X !== p.t1X) out.push({ setup, what: `first target moved from ${Math.round(p.t1X * 100)}% to ${Math.round(x.t1X * 100)}% of its rule's distance` });
  }
  return out.slice(0, max);
}
/** Signals made from the PC's wrong 5-minute bars (December 5 to 24, 2026; docs/TradeHub/scanner-helios.md): kept, never learned from. */
export const BAD_BARS = 'runner-bad-bars';
/** The change log with today's changes on top: the newest 20 kept. */
export function logChanges(log, changes, at) {
  return [...changes.map((c) => ({ at, ...c })), ...(Array.isArray(log) ? log : [])].slice(0, 20);
}

// COPY of A1-Priv TradeHub/core/live-learn.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Learning from the live record (Tony 2026-12-01: "ensure the AI is constantly monitoring its signals for GO, WATCH, NO-GO,
// evaluating after each session, and becoming smarter and adapting based on correctness percentage"). Pure.
//
// After each session the runner grades every open signal (tools/quant-runner.mjs, core/grade.js), then builds this
// table from the graded ledger and stores it beside the weekly backtest's calibration (`calibration.live`): one read and
// one write a trading day, D1 only. score.js calStats blends it into every verdict, so the setups that work live earn
// conviction and the ones that fail lose it, without waiting for Saturday's backtest. Batch 16 HR7: every result is after
// trading costs (scan-cost.js netR; before, a setup with tight stops looked fine and lost money), and the record is the
// whole LIVE_DAYS (before, only the newest 1,000 signals, about six days). Recent evidence counts more:
// each live trade weighs LIVE_W backtest trades, and only the last LIVE_DAYS are read.
//
//   liveTable(signals, { now }) → { v, at, days, from, n, setups: { setup: { all, on, neutral, off, long, short } }, verdicts, pays }
//     a cell = { n, wins, avgWinR, avgLossR } after costs, over signals that were entered and finished (r known)
//     pays = scan-cost.js payTable: what the day signals paid by stop width, side and today's session
//     verdicts = { GO, WATCH, 'NO-GO': { n, right, rate, entered, avgR } }: how often each verdict was right
//       (GO and WATCH: the trade made money; NO-GO: it would have lost, or never set up)
//   blendCell(backtest, live) → the cell the verdict reads (live weighted LIVE_W)
import { bucketOf, BUCKETS } from './score.js';
import { netR, payTable } from './scan-cost.js';

export const LIVE_V = 2, LIVE_DAYS = 90, LIVE_W = 2, LIVE_VETO_N = 20;
const DAY = 86_400_000;
const r3 = (x) => Math.round(x * 1000) / 1000;

function cellOf(list) {
  const won = list.filter((s) => netR(s) > 0), lost = list.filter((s) => !(netR(s) > 0));
  const avg = (a) => (a.length ? a.reduce((t, s) => t + Math.abs(netR(s)), 0) / a.length : 0);
  return { n: list.length, wins: won.length, avgWinR: r3(avg(won)), avgLossR: r3(avg(lost)) };
}

/** The live table from the ledger's signals (any order; only finished ones in the last LIVE_DAYS count). */
export function liveTable(signals = [], { now = Date.now(), days = LIVE_DAYS } = {}) {
  const from = now - days * DAY;
  const done = (signals || []).filter((s) => s && s.done && s.horizon !== 'invest' && Number.isFinite(s.at) && s.at >= from && s.setup);
  const entered = done.filter((s) => Number.isFinite(s.r));
  const setups = {};
  for (const name of [...new Set(entered.map((s) => s.setup))]) {
    const mine = entered.filter((s) => s.setup === name), row = { all: cellOf(mine) };
    for (const b of BUCKETS) {
      const inB = mine.filter((s) => bucketOf(Number(s.regimeScore)) === b);
      if (inB.length) row[b] = cellOf(inB);
    }
    for (const d of ['long', 'short']) { const inD = mine.filter((s) => s.dir === d); if (inD.length) row[d] = cellOf(inD); }
    setups[name] = row;
  }
  const verdicts = {};
  for (const v of ['GO', 'WATCH', 'NO-GO']) {
    const mine = done.filter((s) => s.verdict === v), ent = mine.filter((s) => Number.isFinite(s.r));
    // GO / WATCH were right when the trade made money; NO-GO when it would have lost or never set up.
    const right = v === 'NO-GO' ? mine.filter((s) => !(netR(s) > 0)).length : ent.filter((s) => netR(s) > 0).length;
    const base = v === 'NO-GO' ? mine.length : ent.length;
    verdicts[v] = { n: mine.length, entered: ent.length, right, rate: base ? r3(right / base) : null,
      avgR: ent.length ? r3(ent.reduce((t, s) => t + netR(s), 0) / ent.length) : null };
  }
  return { v: LIVE_V, at: now, days, from: done.length ? Math.min(...done.map((s) => s.at)) : null, n: entered.length, setups, verdicts, pays: payTable(entered) };
}

/** A backtest cell with the live one blended in (each live trade weighs LIVE_W); either may be missing. */
export function blendCell(bt, live, w = LIVE_W) {
  const b = bt && bt.n > 0 ? bt : null, l = live && live.n > 0 ? live : null;
  if (!l) return b;
  const bw = b ? b.wins : 0, bl = b ? b.n - b.wins : 0, lw = w * l.wins, ll = w * (l.n - l.wins);
  const wins = bw + lw, losses = bl + ll;
  return {
    n: (b ? b.n : 0) + w * l.n, wins,
    avgWinR: wins ? ((b ? b.avgWinR * bw : 0) + l.avgWinR * lw) / wins : 0,
    avgLossR: losses ? ((b ? b.avgLossR * bl : 0) + l.avgLossR * ll) / losses : 0,
    significant: !!(b && b.significant),
    liveN: l.n, liveWins: l.wins,
  };
}

/** Did the live record turn against a setup: at least LIVE_VETO_N live trades with a negative EV? */
export function liveAgainst(l) {
  if (!l || !(l.n >= LIVE_VETO_N)) return false;
  const p = l.wins / l.n;
  return p * l.avgWinR - (1 - p) * l.avgLossR < 0;
}

/** verdictOf's stats for `setup` from calibration `cal` in the regime scored
 *  `regimeScore`: that bucket's measured n, wins, average win and loss (net of
 *  costs, so costR = 0), the setup's own hit rate as the prior p₀, and
 *  `bucketN` (a bucket with no history falls back to the setup as a whole,
 *  with bucketN 0, so it can never make GO), the live record blended in (core/live-learn.js). Null when the setup was
 *  measured neither by the backtest nor live. */
export function calStats(cal, setup, regimeScore) {
  const s0 = cal && cal.setups && cal.setups[setup], L = cal && cal.live && cal.live.setups && cal.live.setups[setup];
  const s = s0 && s0.all && s0.all.n > 0 ? s0 : null;
  if (!s && !(L && L.all && L.all.n > 0)) return null;
  const b = bucketOf(regimeScore);
  const cell = s && b && s[b] && s[b].n > 0 ? s[b] : null, row = s ? cell || s.all : null;
  // 2026-12-01: the live record (core/live-learn.js, written after each session) blended in, each live trade weighing two
  // backtest trades: a setup that works live gains conviction, one that fails loses it. A live record that has turned
  // negative over 20+ trades takes away "significant", so it cannot be GO until it earns it back. Live alone (a setup
  // the backtest has not measured) is never significant.
  const lc = L ? (b && L[b] && L[b].n > 0 ? L[b] : null) : null, lr = L ? lc || L.all : null;
  const m = blendCell(row, lr) || row;
  const all = blendCell(s ? s.all : null, L ? L.all : null) || (s && s.all);
  return { n: m.n, wins: m.wins, avgWinR: m.avgWinR || 0, avgLossR: m.avgLossR || 0, p0: all && all.n ? all.wins / all.n : 0.5, costR: 0,
    bucketN: (cell ? cell.n : 0) + (lc ? 2 * lc.n : 0), significant: !!(row && row.significant) && !liveAgainst(lr),
    live: lr ? { n: lr.n, wins: lr.wins } : null };
}

// COPY of A1-Priv TradeHub/core/forecast.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Batch 12 AQ4-AQ5 (docs/TradeHub/helios-alle-quant.md §4c): what Helios expects from a trade, written down before it
// is placed, how the trade did against it, and how honest a set of forecasts was. Pure; the bot (a copy in A1
// workers3/quant-bot/core, tools/sync-core.mjs), the backtest, shadow and the page share it. No API calls.
//
//   forecastOf({ report, life, spec })   the strategy's expectation: { pWin, expR, holdBars, basis }
//   expectAt(forecast, p)                 one entry's record: the forecast + where the idea is wrong (the stop) and the target
//   scoreOf(expect, outcome)              a closed trade against it: { won, r, bars, brier, rErr, holdErr }
//   calibration(rows)                     Brier score with Murphy's decomposition, reliability buckets, expected vs realized R
//   rollingForecasts(trades, report)      each backtest or shadow trade with the forecast it would have had at its entry

const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const num = (x) => (x == null || x === '' ? NaN : Number(x));
/** A backtest is in-sample: it counts as at most this many trades of evidence (paper trades count in full). */
export const BT_WEIGHT = 20;
/** With no backtest at all, the win chance starts at a coin flip worth this many trades. */
export const NEUTRAL_WEIGHT = 10;
/** Backtests overstate: their R per trade counts at half (the same haircut as lifecycle.js convictionOf). */
export const BT_R_HAIRCUT = 0.5;
export const VERSION = 1;

/** A strategy's expectation from its own record. `report` = its backtest (trades, winRate, expectancyR, holdBars?);
 *  `life` = its paper record (trades, wins, rTrades, sumR); `spec` for the time exit when the backtest gives no hold. */
export function forecastOf({ report = null, life = null, spec = null } = {}) {
  const btN = Math.max(0, num(report?.trades)) || 0, btWin = num(report?.winRate), btR = num(report?.expectancyR);
  const wb = btN > 0 && Number.isFinite(btWin) ? Math.min(BT_WEIGHT, btN) : 0;
  const n = Math.max(0, num(life?.trades)) || 0, wins = Math.min(n, Math.max(0, num(life?.wins)) || 0);
  const prior = wb ? btWin : 0.5, w = wb || NEUTRAL_WEIGHT;
  const pWin = (w * prior + wins) / (w + n);
  const rn = Math.max(0, num(life?.rTrades)) || 0, sumR = num(life?.sumR);
  const wr = btN > 0 && Number.isFinite(btR) ? Math.min(BT_WEIGHT, btN) : 0;
  const paperR = rn > 0 && Number.isFinite(sumR) ? sumR / rn : null;
  const expR = wr + (paperR == null ? 0 : rn) > 0 ? (wr * (wr ? btR * BT_R_HAIRCUT : 0) + (paperR == null ? 0 : rn * paperR)) / (wr + (paperR == null ? 0 : rn)) : null;
  const hold = num(report?.holdBars), timeExit = timeExitOf(spec);
  return {
    v: VERSION, pWin: r3(pWin), expR: r3(expR),
    holdBars: Number.isFinite(hold) && hold > 0 ? Math.round(hold) : Number.isFinite(timeExit) && timeExit > 0 ? Math.round(timeExit) : null,
    basis: { backtest: btN, paper: n },
  };
}

/** The time exit's bars in a spec (exit.any's { bars } with no indicator or setup), or NaN. */
export function timeExitOf(spec) {
  const t = (spec?.exit?.any || []).find((x) => x && x.bars != null && x.ind == null && x.setup == null);
  return t ? num(t.bars) : NaN;
}

/** One entry's record: the strategy's forecast, plus the invalidation (the stop), the target and the entry price. */
export function expectAt(forecast, p, timeframe = null) {
  if (!forecast || !Number.isFinite(num(p?.price)) || !Number.isFinite(num(p?.stop))) return null;
  return { ...forecast, entry: num(p.price), invalid: num(p.stop), target: Number.isFinite(num(p.target)) ? num(p.target) : null, ...(timeframe ? { tf: timeframe } : {}) };
}

const TF_MS = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000 };
/** About how many of its own bars a trade was held (open and close in ms). Intraday: elapsed / bar length (a trade held
 *  overnight counts the night, so it reads long); daily: weekdays; weekly: weeks. Null when unknown. */
export function barsHeld(tf, opened, closed) {
  const a = num(opened), b = num(closed);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  if (TF_MS[tf]) return Math.max(1, Math.round((b - a) / TF_MS[tf]));
  if (tf === '1d') return Math.max(1, Math.round((b - a) / 86_400_000 * 5 / 7));
  if (tf === '1w') return Math.max(1, Math.round((b - a) / (7 * 86_400_000)));
  return null;
}

/** A closed trade against what was expected. outcome = { r, bars } (r against the opening stop). */
export function scoreOf(expect, outcome) {
  if (!expect || !Number.isFinite(num(expect.pWin)) || !Number.isFinite(num(outcome?.r))) return null;
  const won = outcome.r > 0 ? 1 : 0, bars = num(outcome.bars);
  return {
    won, r: r3(outcome.r), bars: Number.isFinite(bars) ? bars : null,
    brier: r3((expect.pWin - won) ** 2),
    rErr: Number.isFinite(num(expect.expR)) ? r3(outcome.r - expect.expR) : null,
    holdErr: Number.isFinite(bars) && Number.isFinite(num(expect.holdBars)) ? bars - expect.holdBars : null,
  };
}

/** The reliability buckets (forecast win chance). */
export const BUCKETS = Object.freeze([[0, 0.3], [0.3, 0.45], [0.45, 0.6], [0.6, 1.0001]]);
/** Fewer forecasts than this and calibration says nothing ("too few to judge"). */
export const MIN_CAL = 30;
/** Calibration passes when reliability (the squared gap between forecast and hit rate, Murphy 1973) is at most this. */
export const MAX_RELIABILITY = 0.02;

/** rows = [{ pWin, won, expR?, r? }] → Brier score and its decomposition (Murphy 1973: brier ≈ reliability - resolution +
 *  uncertainty, exact with in-bucket means), reliability buckets, mean expected vs realized R, and a verdict. */
export function calibration(rows = []) {
  const ok = rows.filter((x) => Number.isFinite(num(x.pWin)) && (x.won === 0 || x.won === 1));
  const n = ok.length;
  if (!n) return { n: 0, brier: null, reliability: null, resolution: null, uncertainty: null, buckets: [], expR: null, realR: null, verdict: 'none' };
  const base = ok.reduce((s, x) => s + x.won, 0) / n;
  const brier = ok.reduce((s, x) => s + (x.pWin - x.won) ** 2, 0) / n;
  let rel = 0, res = 0;
  const buckets = BUCKETS.map(([lo, hi]) => {
    const inB = ok.filter((x) => x.pWin >= lo && x.pWin < hi);
    if (!inB.length) return { lo, hi: Math.min(1, hi), n: 0, meanP: null, hit: null };
    const meanP = inB.reduce((s, x) => s + x.pWin, 0) / inB.length, hit = inB.reduce((s, x) => s + x.won, 0) / inB.length;
    rel += inB.length * (meanP - hit) ** 2; res += inB.length * (hit - base) ** 2;
    return { lo, hi: Math.min(1, hi), n: inB.length, meanP: r3(meanP), hit: r3(hit) };
  });
  const withR = ok.filter((x) => Number.isFinite(num(x.expR)) && Number.isFinite(num(x.r)));
  const expR = withR.length ? withR.reduce((s, x) => s + x.expR, 0) / withR.length : null;
  const realR = withR.length ? withR.reduce((s, x) => s + x.r, 0) / withR.length : null;
  const reliability = rel / n;
  const meanP = ok.reduce((s, x) => s + x.pWin, 0) / n;
  const verdict = n < MIN_CAL ? 'too-few' : reliability <= MAX_RELIABILITY ? 'honest' : meanP > base ? 'over-confident' : 'under-confident';
  return { n, brier: r3(brier), reliability: r3(reliability), resolution: r3(res / n), uncertainty: r3(base * (1 - base)), base: r3(base), meanP: r3(meanP), buckets, expR: r3(expR), realR: r3(realR), verdict };
}

/** Each trade (entryT, exitT, r, bars) with the forecast it would have had at its entry: the backtest report as the prior
 *  and, as the record, ONLY the trades that had closed before that entry (no look-ahead). Oldest entry first.
 *  Pass report = null when `trades` are the very trades the report was computed from (it would see their outcomes). */
export function rollingForecasts(trades = [], report = null, spec = null) {
  const byEntry = [...trades].filter((t) => Number.isFinite(t.r)).sort((a, b) => a.entryT - b.entryT);
  const closed = [...byEntry].sort((a, b) => a.exitT - b.exitT);
  let k = 0, n = 0, wins = 0, sumR = 0;
  return byEntry.map((t) => {
    while (k < closed.length && closed[k].exitT <= t.entryT) { const c = closed[k++]; n++; sumR += c.r; if (c.r > 0) wins++; }
    const f = forecastOf({ report, life: { trades: n, wins, rTrades: n, sumR }, spec });
    return { ...t, pWin: f.pWin, expR: f.expR, won: t.r > 0 ? 1 : 0 };
  });
}

/** A report's forecast inputs from its trades (backtest.mjs adds them): the median bars held, average win and loss R. */
export function holdOf(trades = []) {
  const b = trades.map((t) => num(t.bars)).filter((x) => Number.isFinite(x) && x >= 0).sort((a, c) => a - c);
  if (!b.length) return null;
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}

const pct = (x) => Math.round(x * 100) + '%';
const sR = (x) => (x >= 0 ? '+' : '') + x.toFixed(2) + ' R';
/** One line for what was expected: "Expected: 60% win chance, +0.20 R, about 5 bars; wrong below $98.00". */
export function expectWords(e) {
  if (!e || !Number.isFinite(num(e.pWin))) return null;
  const parts = [pct(e.pWin) + ' win chance'];
  if (Number.isFinite(num(e.expR))) parts.push(sR(e.expR));
  if (Number.isFinite(num(e.holdBars))) parts.push('about ' + e.holdBars + ' bar' + (e.holdBars === 1 ? '' : 's'));
  return 'Expected: ' + parts.join(', ') + (Number.isFinite(num(e.invalid)) ? '; wrong past $' + num(e.invalid).toFixed(2) : '');
}
/** One line for how it went against that: "Against the forecast: lost, -1.00 R (1.20 R under), 8 bars (3 longer)". */
export function scoreWords(s) {
  if (!s) return null;
  const out = [(s.won ? 'won' : 'lost') + ', ' + sR(s.r)];
  if (Number.isFinite(s.rErr)) out[0] += ' (' + Math.abs(s.rErr).toFixed(2) + ' R ' + (s.rErr >= 0 ? 'over' : 'under') + ')';
  if (Number.isFinite(s.bars)) out.push(s.bars + ' bar' + (s.bars === 1 ? '' : 's') + (Number.isFinite(s.holdErr) && s.holdErr ? ' (' + Math.abs(s.holdErr) + (s.holdErr > 0 ? ' longer' : ' shorter') + ')' : ''));
  return 'Against the forecast: ' + out.join(', ');
}

/** The Kelly fraction that counts as full conviction (a quarter-Kelly), and the trades it ramps in over. */
export const KELLY_FULL = 0.25, CAL_RAMP = 15;
/** AQ5's sizing (adopted: it won on the held-back shadow trades, docs/TradeHub/quant/alleq-sizing.json): conviction 0..1
 *  from the calibrated win chance and the record's payoff. Kelly f* = p - (1 - p) / b (b = average win R / average loss R),
 *  over KELLY_FULL, ramped in over CAL_RAMP trades like convictionOf. It moves risk only inside Tony's band (risk-book.js
 *  riskPct), never past it. */
export function calibratedConviction(pWin, avgWinR, avgLossR, n) {
  const p = num(pWin), w = num(avgWinR), l = Math.abs(num(avgLossR)), k = Math.max(0, num(n)) || 0;
  if (!Number.isFinite(p) || !(w > 0) || !(l > 0)) return 0;
  const f = p - (1 - p) / (w / l);
  return r3(Math.min(1, Math.max(0, f / KELLY_FULL)) * Math.min(1, k / CAL_RAMP));
}

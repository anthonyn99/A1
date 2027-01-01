// Helios N5 (A1-Priv docs/TradeHub/quant/n4-05.md): each strategy's life and the learning loop.
//   new → shadow → paper (trial) → active, or killed / retired; paused holds a slot. (2026-12-03 to 12-05 there was no
//   shadow stage; see 2026-12-05 below.)
//
//   admit(env, at)                     cron from 09:00 New York to 15 minutes before the close, every 5 minutes: gated →
//                                      shadow; shadow → paper when its shadow record earns it and a slot is free; when
//                                      full, it takes the slot of a trial with no measured edge after `bumpAfter`
//                                      sessions; a newer version replaces the older one when it is promoted
//   liveStrategies(db)                 what the bot evaluates: paper, active (with each one's conviction)
//   review(env, at)                    cron once after the close: paper record → keep / retire / kill, conviction;
//                                      shadow record → stopped on evidence
//   POST /lifecycle/replay             the PC's decision check (tools/strat/replay.mjs): live vs backtest drift kill
//   GET  /lifecycle/fires?day          the bars where the live bot fired, for that check
//   GET  /lifecycle                    every strategy's row, the per-setup conviction table, the last review
//   POST /strategies/stage             pause, resume, retire, kill, reactivate (Tony any; Claude retire; Iris pause;
//                                      the PC's weekly re-test, author cortex, reactivate)
// 2026-12-05 evening: shadow is a stage again (lib/shadow.js); the same night (Tony: "ensure all new strats are tried on
// shadow first before moving to paper ... test anything and everything in shadow, it's Helios's playground") the
// pipeline is new → shadow (uncapped, no orders, no slot; even a spec that failed the Helios Gate) → paper (held to Tony's risk
// limits as if live) when its own shadow record earns it (shadowVerdict) → active, or stopped. The Scanner lanes (lib/scanner.js, spec source 'scanner') trade on paper without a slot; a
// stopped (killed or retired) strategy is "inactive" and Tony can reactivate it for a fresh trial (trial_from).
import { MANUAL_WHY } from './by-hand.js';
import { nyClock, nyMidnight } from '../core/clock.js';
import { forecastOf, scoreOf, barsHeld, calibratedConviction } from '../core/forecast.js';
import { styleOf, costXOf } from '../core/scalp.js';
import { readiness } from '../core/readiness.js';
import { sizeFactor } from '../core/size-learn.js';
import { isTradingDay, nyseHalfDays } from '../core/holidays.js';
import { BOT_MAX_SYMBOLS, checkStrategy, describe, rulesOf, sessionsOf } from '../core/strategy.js';
import { json, regate } from './lab.js';
import { holdOf } from './hold.js';
import { logEvent, logEvents, readSettings } from './state.js';
import { lifeSettings, BACK_IN_SHADOW } from './life-rules.js';
import { following, readWatchlist } from './watchlist.js';
import { followWatchlist } from '../core/strategy.js';
import { feedAgent } from './desk-feed.js';
import { traderOf, pruneBrain } from './desk.js';
import { roleOf } from '../core/roles.js';
import { forecastBlock, usesForecast } from '../core/market-forecast.js';
import { forecastView } from './forecasts.js';
import { settle, rOf, isRebuy, pendingByVersion, LEDGER_HOLD_DAYS, LOCKS_SQL } from './ledger.js';
import { LOCK_WHY } from './orders.js';
export { LIFE_DEFAULTS, LIFE_RANGES, lifeSettings, patchLife } from './life-rules.js';

export const LIVE = ['paper', 'active'];
export const INACTIVE = ['killed', 'retired'];
const INACTIVE_SHOWN = 200;   // stopped strategies listed on /lifecycle and /strategies, newest first
/** A Scanner lane (lib/scanner.js): traded from the signal ledger, not by rules; it takes no rule-strategy slot. */
export const isLane = (spec) => !!spec && spec.source === 'scanner';
/** A lane with its own shadow record (A1-Priv tools/strat/shadow-lanes.mjs, 2026-12-17): spec.record 'signals' (the Scanner's day
 *  signals, as the bot would trade them) or 'streaks' (shorting a long up-streak). `rivals` names one trial: at most one of them goes to paper. */
export const shadowsItself = (spec) => isLane(spec) && !!spec.record;
const HOLDS_SLOT = ['paper', 'active', 'paused'];
/** At most this many strategies are evaluated a tick (lifecycle maxLive's ceiling). */
export const MAX_LIVE = 32;
/** At most this many trials make room for newcomers in one day (no churn). */
const BUMPS_A_DAY = 3;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9][a-z0-9-]{2,39}$/;
const PRIOR_N = 20, E_FULL = 0.4, RAMP = 15;
const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const r2 = (x) => Math.round(x * 100) / 100;
const pct = (x) => Math.round(x * 1000) / 10 + '%';

/** The upper end of the win rate's Wilson interval (90%: z = 1.645), in 0..1. */
export function wilsonUpper(wins, n, z = 1.645) {
  if (!n) return 1;
  const p = wins / n, z2 = z * z, d = 1 + z2 / n;
  return Math.min(1, (p + z2 / (2 * n) + z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / d);
}

/** Conviction 0..1 from the paper record shrunk toward half the backtest (n4-05.md "Learning loop"). */
export function convictionOf({ rTrades = 0, sumR = 0 } = {}, backtestR = null) {
  const n = rTrades, ePaper = n ? sumR / n : 0, prior = Number.isFinite(backtestR) ? backtestR / 2 : 0;
  const e = (n * ePaper + PRIOR_N * prior) / (n + PRIOR_N);
  const c = Math.min(1, Math.max(0, e / E_FULL)) * Math.min(1, n / RAMP);
  return { conviction: Math.round(c * 1000) / 1000, e: Math.round(e * 1000) / 1000, ePaper: n ? Math.round(ePaper * 1000) / 1000 : null };
}

/** Batch 12 AQ5: conviction from the calibrated win chance (core/forecast.js: the backtest worth 20 trades, then the
 *  paper record) and the record's own payoff (average win R / average loss R), ramped in over 15 trades. → the same shape as
 *  convictionOf plus { pWin, payoff, n }. With fewer than one win and one loss there is no payoff yet: conviction 0. */
export function calibratedOf(trades = [], report = null) {
  const rs = trades.map((t) => t.r).filter(Number.isFinite), w = rs.filter((x) => x > 0), l = rs.filter((x) => x <= 0);
  const f = forecastOf({ report, life: { trades: rs.length, wins: w.length } });
  const avgW = w.length ? w.reduce((a, b) => a + b, 0) / w.length : null, avgL = l.length ? l.reduce((a, b) => a + b, 0) / l.length : null;
  const conviction = calibratedConviction(f.pWin, avgW, avgL, rs.length);
  const e = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : 0;
  return { conviction, e: Math.round(e * 1000) / 1000, ePaper: rs.length ? Math.round(e * 1000) / 1000 : null, pWin: f.pWin, n: rs.length,
    payoff: avgW != null && avgL != null && avgL < 0 ? Math.round(avgW / -avgL * 100) / 100 : null };
}

/** A strategy's sleeve: max deployed x its style's share. */
export const sleeveOf = (spec, limits) => limits.maxDeployed * (limits.styleShare?.[spec.horizon] ?? 1);

/** Closed paper trades of one strategy version, from its order intents and fills, oldest first. */
export const tradesOf = async (db, id, version, from = 0) => (await tradesFor(db, [{ id, version, trial_from: from }])).get(id + ':' + version) || [];
/** The same for many strategy versions in ONE read: [{ id, version, trial_from }] → Map 'id:version' → trades. */
export async function tradesFor(db, rows) {
  // Only trades of the current trial (trial_from: admitted to paper, or reactivated): an old record never judges a new one.
  const { results } = await db.prepare(
    // R is measured against the stop the order OPENED with (stop0): a trailed stop moved `stop` (D5), which once shrank the
    // risk and inflated R (D8 found it).
    "SELECT o.strategy, o.version, o.client_id, o.side, o.entry_price, COALESCE(o.stop0, o.stop) AS stop, o.status, " + LOCKS_SQL + ", f.side AS fside, f.qty, f.price, f.ts FROM json_each(?) j JOIN bot_order_intents o ON o.strategy = json_extract(j.value, '$.id') AND o.version = json_extract(j.value, '$.v') " +
    "JOIN bot_fills f ON f.client_id = o.client_id WHERE o.status = 'closed' AND o.requested >= json_extract(j.value, '$.from') ORDER BY f.ts")
    .bind(JSON.stringify(rows.map((r) => ({ id: r.id, v: r.version, from: Number(r.trial_from) || 0 })))).all();
  const fills = new Map();
  for (const f of results) { const k = f.strategy + ':' + f.version; if (!fills.has(k)) fills.set(k, []); fills.get(k).push(f); }
  // Audit 2026-12-22 (finding 1, lib/ledger.js): only trades whose fills balance are graded; one still waiting on its
  // closing fill is left out of every number until it does.
  return new Map([...fills].map(([k, list]) => [k, [...settle(list).values()].filter((t) => t.final).sort((a, b) => a.at - b.at)
    .map((t) => ({ id: t.id, at: t.at, pnl: r2(t.cash), r: rOf(t) }))]));
}

/** Every closed trade whose fills balance, as one row each: { strategy, version, requested, at, pnl } (2026-12-31). */
async function closedBook(db) {
  const { results } = await db.prepare(
    "SELECT o.strategy, o.version, o.requested, MAX(f.ts) AS at, SUM(CASE f.side WHEN 'sell' THEN f.qty * f.price ELSE -f.qty * f.price END) AS cash " +
    "FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id WHERE o.status = 'closed' GROUP BY o.client_id " +
    "HAVING ABS(SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE -f.qty END)) <= 0.000001 ORDER BY at").all();
  return results.map((r) => ({ strategy: r.strategy, version: r.version, requested: r.requested, at: r.at, pnl: r2(r.cash) }));
}
/** The open trades: how many each strategy version holds, and the profit Tony locked in on them (lib/lock.js), which the
 *  Paper Journal counts on the day it was locked and a strategy counts only once the trade closes. */
async function openBook(db) {
  const { results } = await db.prepare("SELECT o.strategy, o.version, " + LOCKS_SQL + " FROM bot_order_intents o WHERE o.status IN ('held','closing')").all();
  return results.map((r) => { let locks = []; try { locks = r.locks ? JSON.parse(r.locks) : []; } catch (e) { locks = []; }
    return { key: r.strategy + ':' + r.version, locked: r2(locks.reduce((s, l) => s + (Number(l.banked) || 0), 0)) }; });
}
/** A stopped strategy's record still takes the trades that closed after it was stopped (2026-12-31: bb-fade-swing was
 *  retired holding AAPL and its result was never counted). Numbers only: its stage never moves here. */
async function recordStopped(db, at) {
  const { results } = await db.prepare("SELECT s.id, s.version, l.trial_from, l.trades FROM strategies s JOIN strategy_life l ON l.id = s.id AND l.version = s.version " +
    "WHERE s.stage IN ('killed','retired') AND EXISTS (SELECT 1 FROM bot_order_intents o WHERE o.strategy = s.id AND o.version = s.version AND o.status = 'closed')").all();
  const trades = results.length ? await tradesFor(db, results) : new Map();   // one read, however many have ever stopped
  for (const r of results) {
    const st = statsOf(trades.get(r.id + ':' + r.version) || []);
    if (st.trades <= (Number(r.trades) || 0)) continue;
    await db.prepare('UPDATE strategy_life SET trades = ?, wins = ?, gross_win = ?, gross_loss = ?, sum_r = ?, r_trades = ?, pnl = ?, peak = ?, updated = ? WHERE id = ? AND version = ?')
      .bind(st.trades, st.wins, st.grossWin, st.grossLoss, st.sumR, st.rTrades, st.pnl, st.peak, at, r.id, r.version).run();
  }
}

/** Trades → the numbers the rules read. */
export function statsOf(trades) {
  let pnl = 0, peak = 0, dd = 0, wins = 0, gw = 0, gl = 0, sumR = 0, sumR2 = 0, rTrades = 0;
  const rs = [];
  for (const t of trades) {
    pnl += t.pnl; peak = Math.max(peak, pnl); dd = Math.max(dd, peak - pnl);
    if (t.pnl > 0) { wins++; gw += t.pnl; } else gl += -t.pnl;
    if (Number.isFinite(t.r)) { sumR += t.r; sumR2 += t.r * t.r; rTrades++; rs.push(t.r); }
  }
  const n = trades.length, meanR = rTrades ? sumR / rTrades : null;
  const sdR = rTrades > 1 ? Math.sqrt(Math.max(0, (sumR2 - rTrades * meanR * meanR) / (rTrades - 1))) : null;
  return { trades: n, wins, winRate: n ? wins / n : null, pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : null, grossWin: r2(gw), grossLoss: r2(gl),
    pnl: r2(pnl), peak: r2(peak), drawdown: r2(dd), sumR, rTrades, meanR, sdR, rs };
}

// Batch 5 D4: the Critic's verdict, read out of the stored gate (two small values, not the whole gate text).
const CRITIC_COLS = "json_extract(s.gate, '$.critic.pass') AS critic_pass, json_extract(s.gate, '$.critic.cause') AS critic_cause, " +
  "json_extract(s.gate, '$.pass') AS gate_pass, json_extract(s.gate, '$.reasons[0]') AS gate_why, json_array_length(json_extract(s.gate, '$.reasons')) AS gate_n";
/** A row's Critic verdict → { pass: true | false | null (not run), cause, gate }. Batch 11 E1a: a strategy that FAILED the
 *  Helios Gate (the Critic never runs on those) is judged as flagged, never as clean: before this, a Gate failure had the
 *  easy road to paper (the sessions shortcut) while a Gate pass the Critic flagged had the hard one. It still runs in
 *  shadow (Tony 2026-12-05: shadow is the playground); only its road to paper is the stricter one. `gate` is false then. */
export const criticOf = (r) => {
  // 2026-12-23 (Tony): a near miss, refused by the deflated Sharpe alone at 0.1 or more (it passed every other test), is
  // judged in shadow like a Gate pass; the shadow luck check (luckCheck) still guards its road to paper.
  if (r.critic_pass == null && (r.gate_pass === 0 || r.gate_pass === false) && nearMiss(r)) return { pass: null, cause: null, gate: true, nearMiss: true };
  if (r.critic_pass == null && (r.gate_pass === 0 || r.gate_pass === false)) {
    return { pass: false, cause: 'it failed the Helios Gate' + (r.gate_why ? ` (${String(r.gate_why).slice(0, 120)})` : ''), gate: false };
  }
  return { pass: r.critic_pass == null ? null : !!r.critic_pass, cause: r.critic_cause || null, gate: r.gate_pass == null ? null : !!r.gate_pass };
};
/** A Gate refusal whose only reason is the deflated Sharpe, at NEAR_MISS_DSR or more. */
export const NEAR_MISS_DSR = 0.1;
export function nearMiss(r) {
  const m = /^deflated Sharpe (-?[\d.]+)/.exec(String(r.gate_why || ''));
  return Number(r.gate_n) === 1 && !!m && Number(m[1]) >= NEAR_MISS_DSR;
}
/** A strategy the Critic flagged moves to paper only on a stronger shadow record: twice the trades, profit factor +0.15. */
export const CRITIC_OVERRIDE = Object.freeze({ tradesX: 2, pfPlus: 0.15 });

/** Every strategy row that holds or wants a slot, all versions, with its life row. */
async function rowsOf(db) {
  const { results } = await db.prepare(
    "SELECT s.id, s.version, s.stage, s.spec, s.report, s.updated, " + CRITIC_COLS + ", l.since, l.prior_stage, l.shadow_day, l.shadow_fails, l.paper_days, l.last_day, l.trial_from, " +
    "l.signals, l.matched, l.conviction, l.size_x, l.trades AS life_trades FROM strategies s LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version " +
    "WHERE s.stage IN ('gated','shadow','paper','active','paused') ORDER BY s.updated DESC, s.id").all();   // 'shadow': rows left from before 2026-12-03
  return results.map((r) => ({ ...r, spec: JSON.parse(r.spec), report: r.report ? JSON.parse(r.report) : null }));
}

/** One stage move: the strategy, its life row and a `stage` event, together. */
function moveStatements(db, row, stage, why, at, life = {}) {
  const day = nyClock(at).date;
  const fields = { prior_stage: null, shadow_day: null, shadow_fails: 0, paper_days: 0, last_day: null, trial_from: null, ...lifeOf(row), ...life };
  return [
    db.prepare('UPDATE strategies SET stage = ?, updated = ? WHERE id = ? AND version = ? AND stage = ?').bind(stage, at, row.id, row.version, row.stage),
    db.prepare('INSERT INTO strategy_life (id, version, stage, since, prior_stage, shadow_day, shadow_fails, paper_days, last_day, conviction, why, updated, trial_from) ' +
      'SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() = 1 ON CONFLICT(id, version) DO UPDATE SET stage = excluded.stage, since = excluded.since, prior_stage = excluded.prior_stage, ' +
      'shadow_day = excluded.shadow_day, shadow_fails = excluded.shadow_fails, paper_days = excluded.paper_days, last_day = excluded.last_day, why = excluded.why, updated = excluded.updated, ' +
      'trial_from = excluded.trial_from, conviction = excluded.conviction')
      .bind(row.id, row.version, stage, at, fields.prior_stage, fields.shadow_day, fields.shadow_fails, fields.paper_days, fields.last_day, fields.conviction ?? 0, why, at, fields.trial_from),
    db.prepare("INSERT OR IGNORE INTO bot_events (event_key, ts, day, kind, strategy, version, why) SELECT ?, ?, ?, 'stage', ?, ?, ? WHERE changes() = 1")
      .bind(['stage', row.id, row.version, stage, at].join('-'), at, day, row.id, row.version, why),
  ];
}
const safeDescribe = (spec) => { try { return describe(spec); } catch { return null; } };
const lifeOf = (row) => Object.fromEntries(['prior_stage', 'shadow_day', 'shadow_fails', 'paper_days', 'last_day', 'conviction', 'trial_from'].filter((k) => row[k] != null).map((k) => [k, row[k]]));

async function move(db, row, stage, why, at, life) {
  const res = await db.batch(moveStatements(db, row, stage, why, at, life));
  return res[0].meta.changes === 1;
}

/** A clean start at stage `to` after a move there at `at`: counters, size and the shadow record go, so only new trades count.
 *  Every statement waits for that move (a lost race changes nothing); the last one moves the shadow list's stamp (lib/shadow.js). */
function freshStart(db, row, to, at) {
  const ok = ' AND EXISTS (SELECT 1 FROM strategies g WHERE g.id = ? AND g.version = ? AND g.stage = ? AND g.updated = ?)', k = [row.id, row.version], g = [...k, to, at];
  return [
    db.prepare('UPDATE strategy_life SET signals = 0, matched = 0, trades = 0, wins = 0, gross_win = 0, gross_loss = 0, sum_r = 0, r_trades = 0, pnl = 0, peak = 0, size_x = 1, updated = ? WHERE id = ? AND version = ?' + ok).bind(at, ...k, ...g),
    db.prepare('DELETE FROM shadow_days WHERE id = ? AND version = ?' + ok).bind(...k, ...g),
    db.prepare('DELETE FROM shadow_open WHERE id = ? AND version = ?' + ok).bind(...k, ...g),
    db.prepare('UPDATE strategies SET updated = updated + 1 WHERE id = ? AND version = ? AND stage = ? AND updated = ?').bind(...g),
  ];
}
/** A strategy the rules take off paper (Tony 2027-01-01: "make sure paper trials stopped still trade in shadow and can regain
 *  spot"): back to shadow with a fresh record, so it earns paper again on new trades only, never on the ones already judged.
 *  It stops for good (`stage`) only when it cannot run in shadow (a plain Scanner lane, a spec that fails the checks) or a
 *  newer version of it already waits there. Its open positions keep their own stop and exits either way, and their trades
 *  stay in the Journal under the old trial. → the stage it went to, or null when it had already moved. */
async function offPaper(db, row, stage, why, at) {
  const newer = reactivateTo(row.spec) !== 'shadow' ? null
    : await db.prepare("SELECT MAX(version) AS v FROM strategies WHERE id = ? AND version > ? AND stage IN ('gated','shadow')").bind(row.id, row.version).first();
  if (!newer || newer.v) return (await move(db, row, stage, why + (newer ? `; version ${newer.v} carries on in shadow` : ''), at)) ? stage : null;
  const res = await db.batch([...moveStatements(db, row, 'shadow', why + BACK_IN_SHADOW, at, { prior_stage: null, paper_days: 0, last_day: null, conviction: 0, trial_from: null }), ...freshStart(db, row, 'shadow', at)]);
  return res[0].meta.changes === 1 ? 'shadow' : null;
}

/** A shadow record's totals (shadow_open, written by the PC) → its numbers. */
export function shadowStats(t) {
  const trades = Number(t?.trades) || 0, wins = Number(t?.wins) || 0, gw = Number(t?.gross_win) || 0, gl = Number(t?.gross_loss) || 0;
  return { days: Number(t?.days) || 0, trades, wins, winRate: trades ? wins / trades : null, pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : null, pnl: Number(t?.pnl) || 0, grossWin: gw, grossLoss: gl,
    activeDays: t?.active_days == null ? null : Number(t.active_days) || 0, daySq: Number(t?.day_sq) || 0 };   // null: its host has not sent them yet
}

/** Batch 11 E1d. A shadow record's luck p-value: how likely its wins are if it had no edge. Under no edge, with its own
 *  average win and loss, a trade wins with the break-even rate p0 = avgLoss / (avgWin + avgLoss); p = P(X >= wins) for
 *  X ~ Binomial(trades, p0). No losses yet: p0 = 0.5. An approximation (p0 is read from the same trades, and trades on
 *  one day move together), used only as a filter on top of the trade counts.
 *  Batch 16 HR2: trades of one day are often one event (a leader's signal fires on every ticker), so the record must
 *  also stand out by DAY: a one-sided t test of the daily results over the days that closed a trade. The larger of the two
 *  p-values counts; 1 until the day counts are known. */
export function luckP(st) {
  const n = Number(st?.trades) || 0, w = Number(st?.wins) || 0;
  if (!n || w <= 0) return 1;
  const byDay = dayP(st);
  if (byDay >= 1) return 1;
  let p0 = 0.5;
  if (w < n && st.grossWin > 0 && st.grossLoss > 0) { const aw = st.grossWin / w, al = st.grossLoss / (n - w); p0 = al / (aw + al); }
  p0 = Math.min(0.99, Math.max(0.01, p0));
  const lg = (k) => { let r = 0; for (let i = 2; i <= k; i++) r += Math.log(i); return r; };
  const ln = lg(n), lp = Math.log(p0), lq = Math.log(1 - p0);
  let t = 0;
  for (let k = w; k <= n; k++) t += Math.exp(ln - lg(k) - lg(n - k) + k * lp + (n - k) * lq);
  return Math.min(1, Math.max(t, byDay));
}
/** How likely daily results this good are with no edge (one-sided t test over the active days); 1 with under two days. */
export function dayP(st) {
  const n = Number(st?.activeDays) || 0, sum = Number(st?.pnl) || 0;
  if (n < 2 || sum <= 0) return 1;
  const mean = sum / n, sd = Math.sqrt(Math.max(0, (Number(st.daySq) || 0) - n * mean * mean) / (n - 1));
  return 1 - tLower(mean / Math.max(sd / Math.sqrt(n), mean * 1e-6), n - 1);
}
/** Benjamini-Hochberg over every shadow record racing (`entries` = [{ key, st, judged }]) at false-discovery share `fdr` →
 *  Map key → { p, pass, bar } (bar = the p it had to beat at its rank). With hundreds of records racing on 10 to 30
 *  trades, the best-looking few are mostly luck; this keeps only the ones that stand out from the crowd. Only records with
 *  enough trades and days race (`judged` is false for the rest): an empty record is no attempt, and counting the 91 that had
 *  never traded set the bar too high for the ones that had (Batch 16 HR2). */
export function luckCheck(entries, fdr = 0.2) {
  const out = new Map(entries.filter((e) => e.judged === false).map((e) => [e.key, { p: luckP(e.st), pass: fdr >= 1, bar: null }]));
  const rows = entries.filter((e) => e.judged !== false).map((e) => ({ key: e.key, p: luckP(e.st) })).sort((a, b) => a.p - b.p), m = rows.length;
  let cut = -1;
  rows.forEach((r, i) => { r.bar = ((i + 1) * fdr) / m; if (r.p <= r.bar) cut = i; });
  rows.forEach((r, i) => out.set(r.key, { p: r.p, pass: fdr >= 1 || i <= cut, bar: r.bar }));
  return out;
}
const pText = (p) => (p < 0.001 ? p.toExponential(1) : p.toFixed(3));
/** Can the bot trade this spec on paper, inside Tony's limits? → null, or why not (a buy at the close stays in shadow). */
export function paperBlock(spec, limits, forecasts = null) {
  if (spec && spec.record === 'streaks') return 'Shadow only: it holds shorts overnight on stocks outside your watchlist, which Helios does not trade on paper';
  if (isLane(spec)) return null;
  const unearned = forecastBlock(spec, forecasts);   // Batch 16 HR5
  if (unearned) return unearned;
  const why = regate(spec, { pass: true }, limits);   // the bot check and Tony's limits (a shadow spec skipped both)
  return why.length ? 'the bot cannot trade it on paper as written (' + why[0] + '), so it stays in shadow' : null;
}
/** The shadow stage's verdict on a shadow record (2026-12-05 night, Tony: "ensure all new strats are tried on shadow first
 *  before moving to paper") → { promote, stop, need }. Promoted on its own forward record: `minTrades` closed shadow trades
 *  (or `minSessions` sessions with 10), profit factor `minPF`, win rate `minWinRate`, a profit. Stopped only on evidence.
 *  Batch 5 D8: the count follows the spec's style (swing `minTrades`, day `dayTrades`, scalp `scalpTrades` or `minSessions`
 *  sessions with `scalpSessionTrades`), and `progress` (0 to 1) is how far it is toward paper, for the tab's bar. */
export function shadowVerdict(st, life, critic = null, spec = null) {
  const flagged = !!(critic && critic.pass === false), style = styleOf(spec), S = life.shadow;
  // Batch 7 F1: invest has its own count and session window (core/roles.js; it trades rarely and holds for weeks).
  const inv = style === 'invest';
  const base = { ...S, minTrades: (style === 'scalp' ? S.scalpTrades : style === 'day' ? S.dayTrades : inv ? S.investTrades : S.minTrades) || S.minTrades,
    sessTrades: style === 'scalp' ? S.scalpSessionTrades || 60 : inv ? S.investSessionTrades || 5 : 10,
    minSessions: inv ? S.investSessions || 30 : S.minSessions, rareSessions: inv ? Infinity : S.rareSessions };
  const k = flagged ? { ...base, minTrades: base.minTrades * CRITIC_OVERRIDE.tradesX, minPF: Math.round((base.minPF + CRITIC_OVERRIDE.pfPlus) * 100) / 100 } : base, pfText = st.pf == null ? 'n/a' : st.pf === Infinity ? 'no losses' : st.pf.toFixed(2);
  const minDays = S.minDays ?? 5, spread = (st.activeDays ?? 0) >= minDays;   // Batch 16 HR2: enough different days, either way
  const nums = `${st.trades} shadow trades in ${st.days} sessions${st.activeDays == null ? '' : ` (${st.activeDays} with a trade)`}, PF ${pfText}, ${st.winRate == null ? 'n/a' : pct(st.winRate)} won, ${st.pnl >= 0 ? '+' : '−'}$${Math.abs(st.pnl).toFixed(2)}`;
  const need = `moves to paper at ${k.minTrades} trades` + (flagged ? '' : ` (or ${k.minSessions} sessions and ${k.sessTrades} trades)`) + ` with PF ${k.minPF}, ${k.minWinRate}% won and a profit, from at least ${minDays} different days` + (flagged ? (critic.gate === false ? ` (stricter: ${critic.cause})` : ` (stricter: the Critic flagged it, ${critic.cause || 'see the Critic notes'})`) : critic && critic.nearMiss ? ' (a near miss: only the luck test failed, so it is judged like a Gate pass)' : '');
  // A flagged strategy has no sessions shortcut: only the full, stricter trade count overrides the Critic.
  const judged = spread && (st.trades >= k.minTrades || (!flagged && st.days >= k.minSessions && st.trades >= k.sessTrades));
  const progress = Math.round(Math.min(1, (st.activeDays ?? minDays) / minDays, Math.max(st.trades / k.minTrades, flagged ? 0 : Math.min(st.days / k.minSessions, st.trades / k.sessTrades))) * 100) / 100;
  const x = { need, nums, style, progress, judged };
  if (judged && st.pf >= k.minPF && st.winRate * 100 >= k.minWinRate && st.pnl > 0) return { promote: true, stop: null, ...x, overrode: flagged };
  if (spread && st.days >= k.failMinSessions && st.trades >= k.failMinTrades && st.pf != null && st.pf < k.failPF && st.pnl < 0) return { promote: false, stop: `Stopped in shadow: ${nums}; under PF ${k.failPF} after ${k.failMinSessions}+ sessions`, ...x };
  if (st.days >= k.rareSessions && st.trades < 5) return { promote: false, stop: `Stopped in shadow: too rare to judge (${st.trades} trades in ${st.days} sessions)`, ...x };
  return { promote: false, stop: null, ...x };
}
function eligibleShadow(spec, total) {
  return spec.side !== 'short' || total?.intraday_verified === 1 ? total : null;
}

async function shadowTotals(db) {
  const { results } = await db.prepare("SELECT id, version, days, trades, wins, gross_win, gross_loss, pnl, intraday_verified, json_extract(summary, '$.activeDays') AS active_days, json_extract(summary, '$.daySq') AS day_sq FROM shadow_open").all();
  return new Map(results.map((r) => [r.id + ':' + r.version, r]));
}

/** Admission (2026-12-05 night): every new strategy goes into shadow (no slot, no orders, uncapped); a shadow strategy
 *  whose own shadow record earns it moves to a paper trial while slots are free (best shadow profit factor first); when
 *  full, it takes the slot of a trial with no measured edge after `bumpAfter` sessions (which goes back to shadow); a newer version replaces the older
 *  one when it is promoted. Idempotent; one read when idle. Batch 7 F4: each desk has its own slots (life.slots): a
 *  strategy waits while its desk is full, and makes room only by bumping a trial of its own desk. */
export async function admit(env, at) {
  const db = env.DB, day = nyClock(at).date;
  const { settings } = await readSettings(db);
  if (settings.mode !== 'paper') return [];   // nothing trades: nothing to admit to
  const life = lifeSettings(settings.lifecycle);
  // Every strategy trades the current watchlist (lib/watchlist.js). Scanner lanes take no slot and have no shadow.
  const all = await rowsOf(db), rows = (await following(db, all)).filter((r) => !isLane(r.spec) || (shadowsItself(r.spec) && r.stage === 'shadow'));
  const moved = [];
  const latest = new Map();
  for (const r of rows) if (!latest.has(r.id) || latest.get(r.id).version < r.version) latest.set(r.id, r);
  // Older versions: a waiting or shadow one under a newer version is superseded; a live one stays until its successor is promoted.
  for (const r of rows) {
    if (latest.get(r.id) === r || !['gated', 'shadow'].includes(r.stage)) continue;
    if (await move(db, r, 'retired', `Superseded by version ${latest.get(r.id).version} before it ran on paper`, at)) { moved.push([r.id, r.version, 'retired']); r.stage = 'retired'; }
  }
  // Every waiting strategy that runs goes into shadow first.
  for (const r of latest.values()) {
    if (r.stage !== 'gated' || !checkStrategy(r.spec, { bot: true, shadow: true }).ok) continue;
    const bt = r.report && Number.isFinite(r.report.expectancyR) ? ` (backtest ${r.report.trades} trades, ${r.report.expectancyR.toFixed(2)} R a trade)` : '';
    if (await move(db, r, 'shadow', `Into shadow on ${day}: every signal, no orders, no limit${bt}; it moves to paper when its shadow record earns it`, at)) { moved.push([r.id, r.version, 'shadow']); r.stage = 'shadow'; }
  }
  const holding = new Set(rows.filter((r) => HOLDS_SLOT.includes(r.stage)).map((r) => r.id));
  const deskOf = new Map(rows.map((r) => [r.id, roleOf(r.spec)]));
  const used = (desk) => [...holding].filter((id) => deskOf.get(id) === desk).length;
  const symbolsBy = new Map(rows.filter((r) => HOLDS_SLOT.includes(r.stage)).map((r) => [r.id, r.spec.universe?.symbols || []]));
  const totals = await shadowTotals(db);
  const btR = (r) => (Number.isFinite(r.report?.expectancyR) ? r.report.expectancyR : -1);
  const racing = [...latest.values()].filter((r) => r.stage === 'shadow')
    .map((r) => ({ r, key: r.id + ':' + r.version, st: shadowStats(eligibleShadow(r.spec, totals.get(r.id + ':' + r.version))) }))
    .map((x) => { const v = shadowVerdict(x.st, life, criticOf(x.r), x.r.spec); return { ...x, v, judged: v.judged }; });
  // E1d: every judged shadow record races at once; only one that stands out from the crowd (Benjamini-Hochberg) may move on.
  const luck = luckCheck(racing, life.shadow.luckFdr ?? 0.2);
  const inRace = racing.filter((x) => x.judged).length;
  const forecasts = racing.some((x) => x.v.promote && usesForecast(x.r.spec)) ? await forecastView(db) : null;
  const ready = racing.map((x) => ({ ...x, luck: luck.get(x.key) }))
    .filter((x) => x.v.promote && x.luck.pass && !paperBlock(x.r.spec, settings.limits, forecasts))
    .sort((a, b) => (b.st.pf === Infinity ? 99 : b.st.pf) - (a.st.pf === Infinity ? 99 : a.st.pf));
  let bumps = await bumpsToday(db, day);
  for (const { r, v, luck: lk } of ready) {
    if (isLane(r.spec)) {   // no slot and no symbols of its own; one of its rivals goes, the best, once every one still in shadow is judged
      const same = (x) => r.spec.rivals && x.spec.rivals === r.spec.rivals && x.id !== r.id;
      if (all.some((o) => same(o) && HOLDS_SLOT.includes(o.stage)) || racing.some((x) => same(x.r) && x.r.stage === 'shadow' && !x.judged)) continue;
      if (await move(db, r, 'paper', `To a paper trial on ${day}: its shadow record earned it (${v.nums}; luck check p ${pText(lk.p)} among ${inRace} racing)`, at, { paper_days: 0, last_day: null, conviction: 0, trial_from: at })) {
        r.stage = 'paper'; all.find((o) => o.id === r.id && o.version === r.version).stage = 'paper'; moved.push([r.id, r.version, 'paper']);
      }
      continue;
    }
    const older = rows.filter((o) => o.id === r.id && o.version < r.version && HOLDS_SLOT.includes(o.stage));
    // The bot evaluates at most 40 symbols a tick (4 shards of 10): a strategy that would push the union past it waits.
    const union = new Set([...symbolsBy].filter(([id]) => id !== r.id).flatMap(([, list]) => list).concat(r.spec.universe?.symbols || []));
    if (union.size > BOT_MAX_SYMBOLS) continue;
    const desk = roleOf(r.spec), deskFull = used(desk) >= (life.slots[desk] ?? 0);
    if (!older.length && (deskFull || holding.size >= Math.min(life.maxLive, MAX_LIVE))) {
      // Full: the weakest trial that has had its chance (bumpAfter sessions, no measured edge) makes room for a strategy
      // whose shadow record has proved itself; a full desk bumps only its own trials.
      const weak = bumps < BUMPS_A_DAY && rows.filter((o) => o.stage === 'paper' && holding.has(o.id) && (Number(o.paper_days) || 0) >= life.bumpAfter
        && !(Number(o.conviction) > 0) && (!deskFull || deskOf.get(o.id) === desk)).sort((a, b) => btR(a) - btR(b))[0];
      if (!weak) continue;
      const n = Number(weak.life_trades) || 0;
      const to = await offPaper(db, weak, 'retired', `Made room for ${r.id}: ${n} paper trade${n === 1 ? '' : 's'} in ${weak.paper_days} sessions and no measured edge yet; its open positions keep their own stop and exits`, at);
      if (!to) continue;
      holding.delete(weak.id); symbolsBy.delete(weak.id); weak.stage = to; bumps++;
      moved.push([weak.id, weak.version, to]);
    }
    for (const o of older) {
      // Batch 11 E6: its stage is kept (prior_stage) so it can come back if the new version does not hold up (revertParent).
      if (await move(db, o, 'retired', `Replaced by version ${r.version}; its open positions keep their own stop and exits`, at, { prior_stage: o.stage })) moved.push([o.id, o.version, 'retired']);
    }
    if (await move(db, r, 'paper', `To a paper trial on ${day}, held to your risk limits as if live: its shadow record earned it (${v.nums}; luck check p ${pText(lk.p)} among ${inRace} racing)` + (v.overrode ? (criticOf(r).gate === false ? `, strong enough to outweigh its Helios Gate failure (${criticOf(r).cause})` : `, strong enough to override the Critic's flag (${criticOf(r).cause || 'see the Critic notes'})`) : ''), at, { conviction: 0, paper_days: 0, last_day: null, trial_from: at })) {
      holding.add(r.id); symbolsBy.set(r.id, r.spec.universe?.symbols || []); moved.push([r.id, r.version, 'paper']);
    }
  }
  return moved;
}

/** How many trials made room for a newcomer today (their stage events say "Made room"). */
async function bumpsToday(db, day) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM bot_events WHERE day = ? AND kind = 'stage' AND why LIKE 'Made room for %'").bind(day).first();
  return Number(row?.n) || 0;
}

/** What the bot evaluates: per strategy, the newest version that is paper or active (a newer gated version does not
 *  stop it: it keeps running until its successor is admitted), with its conviction. */
export async function liveStrategies(db, limit = MAX_LIVE) {
  const { results } = await db.prepare(
    "SELECT s.id, s.version, s.stage, s.spec, s.report, l.conviction, l.size_x, l.trades, l.wins, l.r_trades, l.sum_r, a.sessions AS approved FROM strategies s JOIN (SELECT id, MAX(version) AS version FROM strategies WHERE stage IN ('paper','active') GROUP BY id) latest " +
    "ON latest.id = s.id AND latest.version = s.version LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version LEFT JOIN strategy_approvals a ON a.id = s.id " +
    "ORDER BY s.updated DESC, s.id LIMIT 60").all();
  const out = [];
  for (const row of results) {
    const spec = JSON.parse(row.spec);
    if (isLane(spec) || !checkStrategy(spec, { bot: true, approvedSessions: approvedOf(row.approved) }).ok) continue;   // lanes: lib/scanner.js; sessions: Tony's switch (D9)
    // Batch 12 AQ4: the strategy's forecast (core/forecast.js) from what this read already returns: its backtest and its
    // paper record. Every entry it makes stores it (lib/orders.js submitEntry); no extra read.
    const forecast = forecastOf({ report: parseReport(row.report), life: { trades: row.trades, wins: row.wins, rTrades: row.r_trades, sumR: row.sum_r }, spec });
    out.push({ id: row.id, version: row.version, stage: row.stage, spec, conviction: Number(row.conviction) || 0, sizeX: Number(row.size_x) || 1, forecast });
    if (out.length >= limit) break;
  }
  return following(db, out);   // every strategy trades the current watchlist (lib/watchlist.js)
}

const parseReport = (json) => { try { return json ? JSON.parse(json) : null; } catch (e) { return null; } };

/** D9: Tony's approved sessions (strategy_approvals.sessions JSON) → an array, [] when none or unreadable. */
export function approvedOf(json) { try { const a = JSON.parse(json || '[]'); return Array.isArray(a) ? a.filter((x) => EXTENDED.includes(x)) : []; } catch (e) { return []; } }
export const EXTENDED = ['pre', 'post', 'overnight'];

/** POST /strategies/sessions { id, sessions, why }: Tony's "Allow extended hours" switch for a strategy (every version).
 *  sessions ⊆ pre | post | overnight; [] takes the approval back (regular hours only). Journaled as an edit. */
export async function postSessions(env, body, at = Date.now()) {
  const db = env.DB;
  if (!ID.test(String(body?.id || '')) || !Array.isArray(body.sessions) || body.sessions.some((x) => !EXTENDED.includes(x))) return bad('id and sessions (pre, post, overnight; [] for regular hours only) are needed');
  const row = await db.prepare('SELECT id FROM strategies WHERE id = ? LIMIT 1').bind(body.id).first();
  if (!row) return bad('no strategy ' + body.id, 404);
  const sessions = EXTENDED.filter((x) => body.sessions.includes(x)), why = String(body.why || '').trim().slice(0, 300) || null;
  const before = approvedOf((await db.prepare('SELECT sessions FROM strategy_approvals WHERE id = ?').bind(body.id).first())?.sessions);
  if (before.join() === sessions.join()) return json({ ok: true, id: body.id, sessions, unchanged: true });
  if (sessions.length) await db.prepare('INSERT INTO strategy_approvals (id, sessions, author, why, at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sessions = excluded.sessions, author = excluded.author, why = excluded.why, at = excluded.at').bind(body.id, JSON.stringify(sessions), 'tony', why, at).run();
  else await db.prepare('DELETE FROM strategy_approvals WHERE id = ?').bind(body.id).run();
  const words = { pre: 'pre-market', post: 'after hours', overnight: 'overnight' };
  await logEvent(db, { key: ['sessions', body.id, at].join('-'), ts: at, kind: 'edit', strategy: body.id,
    why: sessions.length ? `Tony allowed extended hours: ${sessions.map((x) => words[x]).join(', ')}${why ? ' (' + why + ')' : ''}` : `Tony took back extended hours: regular hours only${why ? ' (' + why + ')' : ''}` });
  return json({ ok: true, id: body.id, sessions });
}

export const closeOf = (day) => (nyseHalfDays(Number(day.slice(0, 4))).has(day) ? 13 * 60 : 16 * 60);

/** The 90% upper bound of the average R (one-sided, z 1.645), or null under 2 trades with an R. */
export const meanRUpper = (st) => (st.rTrades > 1 && st.sdR != null ? st.meanR + 1.645 * st.sdR / Math.sqrt(st.rTrades) : null);

/** Batch 11 E6. Student's t lower tail P(T <= t) with `df` degrees of freedom, through the regularized incomplete beta
 *  (continued fraction, Numerical Recipes 6.4). Accurate to about 1e-10 for the df a trade record has. */
export function tLower(t, df) {
  if (!Number.isFinite(t) || !(df > 0)) return NaN;
  const x = df / (df + t * t), tail = 0.5 * incBeta(x, df / 2, 0.5);
  return t < 0 ? tail : 1 - tail;
}
function lnGamma(z) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = z, tmp = z + 5.5, ser = 1.000000000190015;
  tmp -= (z + 0.5) * Math.log(tmp);
  for (const k of c) ser += k / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / z);
}
function incBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x > (a + 1) / (a + b + 2)) return 1 - incBeta(1 - x, b, a);
  let f = 1, c = 1, d = 1 - (a + b) * x / (a + 1);
  d = Math.abs(d) < 1e-30 ? 1e30 : 1 / d; f = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let num = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + num * d; d = Math.abs(d) < 1e-30 ? 1e30 : 1 / d; c = 1 + num / c; c = Math.abs(c) < 1e-30 ? 1e-30 : c; f *= d * c;
    num = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + num * d; d = Math.abs(d) < 1e-30 ? 1e30 : 1 / d; c = 1 + num / c; c = Math.abs(c) < 1e-30 ? 1e-30 : c;
    const del = d * c; f *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return front * f / a;
}
/** Batch 11 E6. Did a kept strategy get worse? Welch's t-test of its last `n` trades' R against every earlier one (at least
 *  `minBefore` of them), one-sided: → { before, recent, t, df, p } (p = how likely a drop this big is if nothing changed),
 *  or null when there are too few trades or no spread. The "stopped working" floor (recentMinR) catches a collapse; this
 *  catches a real decline that has not yet gone below it. */
export function gotWorse(rs, n, minBefore = 20) {
  if (!Array.isArray(rs) || n < 5 || rs.length < n + minBefore) return null;
  const a = rs.slice(0, -n), b = rs.slice(-n);
  const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length, vr = (x, mu) => x.reduce((s, y) => s + (y - mu) ** 2, 0) / (x.length - 1);
  const ma = mean(a), mb = mean(b), qa = vr(a, ma) / a.length, qb = vr(b, mb) / b.length, se = Math.sqrt(qa + qb);
  if (!(se > 0)) return null;
  const t = (mb - ma) / se, df = (qa + qb) ** 2 / (qa * qa / (a.length - 1) + qb * qb / (b.length - 1));
  return { before: ma, recent: mb, t, df, p: tLower(t, df) };
}
/** How sure "it got worse" must be (one-sided p) before a kept strategy is stopped on it. */
export const WORSE_P = 0.05;
/** How long a replaced version may wait to come back in place of its successor (revertParent). */
const REVERT_DAYS = 90;

/** Batch 11 E6. A new version (a tune or a fix) that was stopped: the version it replaced comes back, with its own record
 *  carrying on (its trades, sessions and conviction are not reset), so the change is undone rather than lost. Only a
 *  version retired by "Replaced by version N" in the last 90 days, only while nothing else of that strategy runs, only
 *  if it still passes the bot's checks. → { id, version, stage } or null. */
export async function revertParent(db, child, at) {
  const p = await db.prepare("SELECT s.id, s.version, s.stage, s.spec, l.prior_stage, l.paper_days, l.last_day, l.conviction, l.trial_from, l.updated AS retired_at FROM strategies s " +
    "JOIN strategy_life l ON l.id = s.id AND l.version = s.version WHERE s.id = ? AND s.version < ? AND s.stage = 'retired' AND l.why LIKE ? ORDER BY s.version DESC LIMIT 1")
    .bind(child.id, child.version, `Replaced by version ${child.version};%`).first();
  if (!p || !(Number(p.retired_at) >= at - REVERT_DAYS * 864e5)) return null;
  if (await db.prepare("SELECT 1 AS x FROM strategies WHERE id = ? AND stage IN ('paper','active','paused') LIMIT 1").bind(child.id).first()) return null;
  let spec; try { spec = JSON.parse(p.spec); } catch { return null; }
  if (isLane(spec) || !checkStrategy(spec, { bot: true }).ok) return null;
  const to = p.prior_stage === 'active' ? 'active' : p.prior_stage === 'paused' ? 'paused' : 'paper';
  const ok = await move(db, { ...p, spec }, to, `Back in place of version ${child.version}, which did not hold up; its own ${to === 'active' ? 'kept' : 'trial'} record carries on`, at, { prior_stage: to === 'paused' ? 'paper' : null });
  return ok ? { id: p.id, version: p.version, stage: to } : null;
}

/** The stop rules on a paper record → the reason, or null. Each needs evidence, not a bad week (2026-12-05 evening):
 *  the win rate's 90% upper bound under its own backtest's win rate less 10 points (and under kill.wilsonUpper), the
 *  average R's 90% upper bound under zero, the sleeve's drawdown, live-vs-backtest drift, and (a kept strategy) its
 *  last kill.recentN trades averaging under kill.recentMinR, or (Batch 11 E6) clearly worse than its earlier trades
 *  (gotWorse) with the recent ones no longer paying. Stopped = off paper and back in shadow (offPaper). */
export function killReason(st, row, life, limits) {
  const k = life.kill;
  if (st.trades >= k.minTrades) {
    const up = wilsonUpper(st.wins, st.trades), btWin = Number.isFinite(row.report?.winRate) ? row.report.winRate * 100 : null;
    const bar = btWin == null ? k.wilsonUpper : Math.min(k.wilsonUpper, btWin - 10);
    if (up * 100 < bar) return `Stopped: win rate ${pct(st.winRate)} over ${st.trades} trades; even its 90% upper bound ${pct(up)} is under ${Math.round(bar)}%` + (btWin == null ? '' : ` (its backtest won ${Math.round(btWin)}%)`);
    const ru = meanRUpper(st);
    if (st.rTrades >= k.minTrades && ru != null && ru < 0) return `Stopped: it loses ${Math.abs(st.meanR).toFixed(2)} R a trade over ${st.rTrades} trades; even the 90% upper bound (${ru.toFixed(2)} R) is a loss`;
  }
  const sleeve = sleeveOf(row.spec, limits);
  if (sleeve > 0 && st.drawdown > sleeve * k.sleeveDD / 100) {
    return `Stopped: the sleeve fell $${st.drawdown.toFixed(2)} from its peak, over ${k.sleeveDD}% of its $${sleeve.toFixed(0)} sleeve`;
  }
  const signals = Number(row.signals) || 0, matched = Number(row.matched) || 0;
  if (signals >= k.driftMinSignals && (signals - matched) / signals * 100 > k.driftBand) {
    return `Stopped: live decisions disagreed with the backtest on ${signals - matched} of ${signals} signals (over ${k.driftBand}%)`;
  }
  if (row.stage === 'active' && (st.rs || []).length >= Math.max(k.recentN, 30)) {
    const last = st.rs.slice(-k.recentN), m = last.reduce((a, b) => a + b, 0) / last.length;
    if (m < k.recentMinR) return `Stopped: it stopped working: its last ${last.length} trades averaged ${m.toFixed(2)} R (under ${k.recentMinR} R)`;
    // Batch 11 E6: a decline the floor has not caught yet, when it is unlikely to be chance and the recent trades no longer pay.
    const w = gotWorse(st.rs, k.recentN);
    if (w && w.p < WORSE_P && w.recent <= 0) return `Stopped: it got worse: its last ${k.recentN} trades averaged ${w.recent.toFixed(2)} R against ${w.before.toFixed(2)} R before (a drop that big by chance: p ${pText(w.p)})`;
  }
  return null;
}

/** The keep rule at the end of a trial → { stage, why } or null (still on trial). Judged on 20 trades, or 10 sessions
 *  and 10 trades; kept on its profit factor and average R, with a win rate floor that only catches the absurd. An invest
 *  strategy is never "too rare" (Tony 2027-01-01; it trades rarely and holds for months), as in shadow (shadowVerdict). */
export function trialVerdict(st, paperDays, life, spec = null) {
  const k = life.keep;
  const judged = st.trades >= k.minTrades || (paperDays >= k.minSessions && st.trades >= 10);
  const nums = `win rate ${st.winRate == null ? 'n/a' : pct(st.winRate)}, PF ${st.pf == null ? 'n/a' : st.pf === Infinity ? 'no losses' : st.pf.toFixed(2)}, `
    + `${st.meanR == null ? '' : st.meanR.toFixed(2) + ' R a trade, '}${st.trades} trades in ${paperDays} sessions`;
  const needs = `needs PF ${k.minPF}, ${k.minExpectancyR} R a trade and a ${k.minWinRate}% win rate`;
  if (judged) {
    return st.pf >= k.minPF && (st.meanR == null || st.meanR >= k.minExpectancyR) && st.winRate * 100 >= k.minWinRate
      ? { stage: 'active', why: `Kept after its trial: ${nums} (${needs})` }
      : { stage: 'retired', why: `Stopped: the trial did not earn its place: ${nums} (${needs})` };
  }
  if (styleOf(spec) !== 'invest' && paperDays >= life.trialMaxSessions && st.trades < 10) return { stage: 'retired', why: `Stopped: too rare to judge: ${st.trades} trades in ${paperDays} sessions` };
  return null;
}

const SAVE_NUMBERS = 'INSERT INTO strategy_life (id, version, stage, since, trades, wins, gross_win, gross_loss, sum_r, r_trades, pnl, peak, paper_days, last_day, conviction, size_x, updated) SELECT ' +
  ['id', 'v', 'stage', 'since', 'n', 'w', 'gw', 'gl', 'sr', 'rt', 'pnl', 'peak', 'pd', 'ld', 'cv', 'sx'].map((k) => `json_extract(j.value, '$.${k}')`).join(', ') + ', ?2 FROM json_each(?1) j WHERE 1 ' +
  'ON CONFLICT(id, version) DO UPDATE SET ' + ['trades', 'wins', 'gross_win', 'gross_loss', 'sum_r', 'r_trades', 'pnl', 'peak', 'paper_days', 'last_day', 'conviction', 'size_x', 'updated'].map((k) => `${k} = excluded.${k}`).join(', ');
/** The daily review, once per session from the close + 5 minutes (n4-05.md). → the summary, or null when not due. */
export async function review(env, at, { force = false } = {}) {
  const db = env.DB, { date: day, minutes } = nyClock(at);
  if (!force && (!isTradingDay(day) || minutes < closeOf(day) + 5)) return null;
  if (await db.prepare('SELECT 1 AS x FROM bot_reviews WHERE day = ?').bind(day).first()) return null;
  const { settings } = await readSettings(db);
  const life = lifeSettings(settings.lifecycle), limits = settings.limits;
  const rows = (await rowsOf(db)).filter((r) => ['paper', 'active', 'paused'].includes(r.stage) && (r.stage !== 'paused' || ['paper', 'active'].includes(r.prior_stage)));
  const out = [];
  // Audit 2026-12-22 (finding 1): a version with a closed trade still waiting on fills makes no decision today (no stage
  // move, no size or conviction change); its numbers count only the trades that balance. One read for every version. A gap
  // older than LEDGER_HOLD_DAYS stops holding (it stays out of every number, and lib/orders.js repairFills raises it as an
  // incident), so one unrepairable record cannot freeze a strategy for good.
  const unsettled = await pendingByVersion(db, at - LEDGER_HOLD_DAYS * 86_400_000);
  // Everything is worked out first, then written in two statements (numbers, journal), so a review costs the same few queries
  // for 7 strategies or 32; only then do the stages move.
  const closed = await tradesFor(db, rows), numbers = [], events = [], moves = [];
  for (const row of rows) {
    const trades = closed.get(row.id + ':' + row.version) || [], st = statsOf(trades);
    const waiting = (unsettled.get(row.id + ':' + row.version) || []).filter((t) => t.requested >= (Number(row.trial_from) || 0));
    const sx = waiting.length ? { x: Number(row.size_x) || 1, why: null } : sizeFactor(trades.map((t) => t.r));   // D8b: smaller after a losing streak, back up a win at a time
    const tradedToday = row.stage !== 'paused' && (row.since == null || row.since < nyMidnight(day) + closeOf(day) * 60000) && row.last_day !== day;
    const paperDays = (Number(row.paper_days) || 0) + (tradedToday ? 1 : 0);
    const before = Number(row.conviction) || 0;
    const conv = waiting.length ? { conviction: before, pWin: null, e: 0, ePaper: null, n: trades.length }
      : life.calibratedSizing ? calibratedOf(trades, row.report) : convictionOf(st, row.report?.expectancyR);
    if (waiting.length) {
      events.push({ key: ['ledger-hold', row.id, row.version, day].join('-'), ts: at, kind: 'guard', strategy: row.id, version: row.version,
        why: `Review held: ${waiting.length} closed trade${waiting.length === 1 ? '' : 's'} still wait${waiting.length === 1 ? 's' : ''} on ${waiting.length === 1 ? 'its' : 'their'} closing fills (${waiting.slice(0, 3).map((t) => t.id).join(', ')}), so no stage, size or conviction change today` });
    }
    numbers.push({ id: row.id, v: row.version, stage: row.stage, since: row.updated, n: st.trades, w: st.wins, gw: st.grossWin, gl: st.grossLoss, sr: st.sumR, rt: st.rTrades, pnl: st.pnl, peak: st.peak,
      pd: paperDays, ld: (tradedToday ? day : row.last_day) ?? null, cv: conv.conviction, sx: sx.x });
    if (sx.x !== (Number(row.size_x) || 1)) {
      events.push({ key: ['size', row.id, row.version, day].join('-'), ts: at, kind: 'stage', strategy: row.id, version: row.version,
        why: sx.x < (Number(row.size_x) || 1) ? `Trading smaller from tomorrow: ${sx.why}` : `Size back up: ${sx.why}` });
    }
    if (Math.abs(conv.conviction - before) >= 0.05) {
      events.push({ key: ['conviction', row.id, row.version, day].join('-'), ts: at, kind: 'stage', strategy: row.id, version: row.version,
        why: conv.pWin != null
          ? `Conviction ${before.toFixed(2)} → ${conv.conviction.toFixed(2)}: ${conv.n} paper trades, calibrated win chance ${Math.round(conv.pWin * 100)}% at ${conv.payoff == null ? 'n/a' : conv.payoff.toFixed(2)} R won per R lost`
          : `Conviction ${before.toFixed(2)} → ${conv.conviction.toFixed(2)}: ${st.rTrades} paper trades at ${conv.ePaper == null ? 'n/a' : conv.ePaper.toFixed(2)} R, backtest ${Number.isFinite(row.report?.expectancyR) ? row.report.expectancyR.toFixed(2) : 'n/a'} R, shrunk to ${conv.e.toFixed(2)} R` });
    }
    const cur = { ...row, paper_days: paperDays, last_day: tradedToday ? day : row.last_day, conviction: conv.conviction };
    const killed = row.stage === 'paused' || waiting.length ? null : killReason(st, row, life, limits);
    let verdict = killed ? { stage: 'killed', why: killed } : null;
    if (!verdict && row.stage === 'paper' && !waiting.length) verdict = trialVerdict(st, paperDays, life, row.spec);
    moves.push({ row, cur, verdict, st, paperDays, conv, waiting });
  }
  if (numbers.length) await db.prepare(SAVE_NUMBERS).bind(JSON.stringify(numbers), at).run();
  await logEvents(db, events);
  for (const { row, cur, verdict, st, paperDays, conv, waiting } of moves) {
    const off = verdict && INACTIVE.includes(verdict.stage) ? await offPaper(db, cur, verdict.stage, verdict.why, at) : null;
    if (verdict && !INACTIVE.includes(verdict.stage)) await move(db, cur, verdict.stage, verdict.why, at);
    const back = off ? await revertParent(db, row, at) : null;
    out.push({ id: row.id, version: row.version, stage: off || (verdict ? verdict.stage : row.stage), ...(off ? { offPaper: true } : {}), ...(back ? { reverted: back } : {}), ...(({ rs, sdR, ...x }) => x)(st), pf: st.pf === Infinity ? null : st.pf, paperDays, conviction: conv.conviction, why: verdict?.why || null, ...(waiting.length ? { held: 'accounting', waiting: waiting.length } : {}) });
  }
  await recordStopped(db, at);
  // Shadow records (2026-12-05 night): stopped only on evidence (shadowVerdict); the promotions happen in admit.
  const totals = await shadowTotals(db), shadows = [];
  for (const row of (await rowsOf(db)).filter((r) => r.stage === 'shadow')) {
    const st = shadowStats(eligibleShadow(row.spec, totals.get(row.id + ':' + row.version))), v = shadowVerdict(st, life, criticOf(row), row.spec);
    if (v.stop) await move(db, row, 'retired', v.stop, at);
    shadows.push({ id: row.id, version: row.version, stage: v.stop ? 'retired' : 'shadow', trades: st.trades, days: st.days, pnl: Math.round(st.pnl * 100) / 100, why: v.stop || null });
  }
  const body = { day, strategies: out, shadows };
  await pruneBrain(db).catch(() => 0);   // Batch 11 E6: the brain's only-growing kinds, trimmed once a day
  await db.prepare('INSERT OR IGNORE INTO bot_reviews (day, at, body) VALUES (?, ?, ?)').bind(day, at, JSON.stringify(body)).run();
  return body;
}

/** Bars where the live bot fired on `day`: post-fire skip events (and shadow events of old days), and paper order intents.
 *  Intents are picked by when the bot placed them, not by their bar: a daily strategy acts at 9:31 on the previous
 *  session's bar, so a bar_time window on `day` dropped every daily paper trade and the replay scored it "missed live"
 *  (MSFT, 2026-12-04).
 *  Batch 16 HR2: `gaps` are the bars the bot could not evaluate (no fresh bar, no volume baseline, too little history) and
 *  `regime` is the day's Desk regime, so the check never blames a strategy for a bar or a day it was not run on. */
export async function getFires({ DB }, url) {
  const day = url.searchParams.get('day');
  if (!DAY.test(day || '')) return bad('day is YYYY-MM-DD');
  const from = nyMidnight(day), to = from + 86_400_000;
  const { results } = await DB.prepare(
    'SELECT strategy, version, symbol, bar_time FROM bot_events WHERE day = ? AND fired = 1 AND bar_time IS NOT NULL AND strategy IS NOT NULL ' +
    'UNION SELECT strategy, version, symbol, bar_time FROM bot_order_intents WHERE requested >= ? AND requested < ?').bind(day, from, to).all();
  const gaps = (await DB.prepare("SELECT strategy, version, symbol, bar_time, ts FROM bot_events WHERE day = ? AND kind = 'skip' AND fired = 0 AND strategy IS NOT NULL").bind(day).all()).results || [];
  const row = await DB.prepare("SELECT v FROM bot_meta WHERE k = 'desk:regime'").first().catch(() => null);
  let regime = null;
  try { const r = row && JSON.parse(row.v); regime = r && r.date === day ? r.label || null : null; } catch (e) { regime = null; }
  return json({ ok: true, day, fires: results, gaps, regime });
}

/** Did the bot evaluate (almost) the whole session of `day`? Checkpoints are noted every 15 minutes while strategies
 *  were actually evaluated (lib/paper-cycle.js); one miss is tolerated. → { ok, slots, need } */
export async function sessionCovered(db, day) {
  const need = Math.max(1, Math.ceil((closeOf(day) - 570) / 15) - 1);
  const row = await db.prepare('SELECT COUNT(*) AS n FROM bot_session_slots WHERE day = ?').bind(day).first();
  return { ok: Number(row?.n) >= need, slots: Number(row?.n) || 0, need };
}

/** Note one evaluated 15-minute checkpoint (idempotent: one row per slot). */
export function noteSlot(db, day, slot) {
  return db.prepare('INSERT OR IGNORE INTO bot_session_slots (day, slot) VALUES (?, ?)').bind(day, slot).run();
}

/** The PC's decision check for one day (tools/strat/replay.mjs): the live bot's decisions against the backtest's, the
 *  drift kill for paper and active strategies. Applied once per strategy version and day; a day the bot did not fully
 *  evaluate (off, paused, halted, a guard) is recorded but judges nothing. */
export async function postReplay(env, body, at = Date.now()) {
  const db = env.DB;
  if (!body || !DAY.test(String(body.day || '')) || !Array.isArray(body.results) || body.results.length > 12) return bad('a replay needs a day and up to 12 results');
  const whole = (x) => Number.isInteger(x) && x >= 0 && x <= 100000;
  for (const r of body.results) {
    if (!r || !ID.test(String(r.id || '')) || !Number.isInteger(r.version) || ![r.signals, r.matched, r.missedLive, r.extraLive].every(whole) || r.matched > r.signals) {
      return bad('each result needs id, version, signals, matched, missedLive, extraLive (whole numbers, matched ≤ signals)');
    }
  }
  const { settings } = await readSettings(db);
  const life = lifeSettings(settings.lifecycle);
  const errored = await db.prepare("SELECT 1 AS x FROM bot_events WHERE day = ? AND kind = 'guard' AND (event_key LIKE 'broker-guard-%' OR event_key LIKE 'paper-broker-guard-%') LIMIT 1").bind(body.day).first();
  const covered = await sessionCovered(db, body.day);
  const rows = await rowsOf(db);
  const out = [];
  for (const r of body.results) {
    const add = await db.prepare('INSERT OR IGNORE INTO bot_replays (day, id, version, at, signals, matched, missed_live, extra_live, notes) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(body.day, r.id, r.version, at, r.signals, r.matched, r.missedLive, r.extraLive, String(r.notes || '').slice(0, 500)).run();
    if (add.meta.changes !== 1) { out.push({ id: r.id, version: r.version, already: true }); continue; }
    const row = rows.find((x) => x.id === r.id && x.version === r.version);
    if (!row) { out.push({ id: r.id, version: r.version, stage: null }); continue; }
    if (!covered.ok) { out.push({ id: r.id, version: r.version, stage: row.stage, unjudged: `the bot evaluated ${covered.slots} of ${covered.need} checkpoints` }); continue; }
    if (errored) { out.push({ id: r.id, version: r.version, stage: row.stage, unjudged: 'the session had a data or broker error' }); continue; }
    if (['paper', 'active'].includes(row.stage)) {
      await db.prepare('UPDATE strategy_life SET matched = matched + ?, signals = signals + ?, updated = ? WHERE id = ? AND version = ?').bind(r.matched, r.signals, at, r.id, r.version).run();
      const cur = { ...row, signals: (Number(row.signals) || 0) + r.signals, matched: (Number(row.matched) || 0) + r.matched };
      const k = life.kill, sig = cur.signals;
      if (sig >= k.driftMinSignals && (sig - cur.matched) / sig * 100 > k.driftBand) {
        const off = await offPaper(db, cur, 'killed', `Stopped: live decisions disagreed with the backtest on ${sig - cur.matched} of ${sig} signals (over ${k.driftBand}%)`, at), back = off ? await revertParent(db, row, at) : null;
        out.push({ id: r.id, version: r.version, stage: off || row.stage, ...(back ? { reverted: back } : {}) });
      } else out.push({ id: r.id, version: r.version, stage: row.stage });
      continue;
    }
    out.push({ id: r.id, version: r.version, stage: row.stage });
  }
  // D3, by desk since Batch 7 F2: each Trader's line says how its own strategies' live decisions matched the backtest.
  const byDesk = new Map();
  for (const r of body.results) {
    const row = rows.find((x) => x.id === r.id && x.version === r.version), d = row ? roleOf(row.spec) : null;
    if (!d) continue;
    const c = byDesk.get(d) || { sig: 0, hit: 0 };
    c.sig += r.signals; c.hit += r.matched; byDesk.set(d, c);
  }
  for (const [d, c] of byDesk) await feedAgent(env, { id: traderOf(d), status: 'ok', msg: `Decision check ${body.day}: live matched the backtest on ${c.hit} of ${c.sig} signals` }, at).catch(() => {});
  return json({ ok: true, day: body.day, results: out });
}

const WHO = { tony: ['paused', 'resume', 'retired', 'killed', 'reactivate'], claude: ['retired'], neo: ['paused'], cortex: ['reactivate'] };
/** Where a reactivated strategy goes: a Scanner lane straight to a paper trial; every rule strategy back to shadow first
 *  (2026-12-05 night: shadow first, paper when its shadow record earns it). */
export function reactivateTo(spec) {
  if (isLane(spec)) return shadowsItself(spec) ? 'shadow' : 'paper';
  return checkStrategy(spec, { bot: true, shadow: true }).ok ? 'shadow' : null;
}
/** Tony, Claude or Iris moves one strategy by hand (n4-05.md "Rules"); the PC's weekly re-test reactivates (author cortex). */
export async function postStage(env, body, at = Date.now()) {
  const db = env.DB;
  const allowed = WHO[body?.author];
  if (!allowed || !ID.test(String(body.id || '')) || typeof body.why !== 'string' || !body.why.trim()) return bad('id, stage, why and author (tony, claude, neo or cortex) are needed');
  if (!allowed.includes(body.stage)) return bad(`${body.author} may only ${allowed.join(' or ')} a strategy`, 403);
  const version = body.version == null ? null : Number(body.version);
  if (version != null && !Number.isInteger(version)) return bad('version must be a whole number');
  if (body.stage === 'reactivate') return reactivate(db, body, version, at);
  // Without a version: the running (or paused) version first, a waiting gated one only when nothing runs.
  const rank = (r) => (HOLDS_SLOT.includes(r.stage) ? 1e6 : 0) + r.version;
  const rows = (await rowsOf(db)).filter((r) => r.id === body.id && (version == null || r.version === version) && HOLDS_SLOT.concat('gated', 'shadow').includes(r.stage));
  const row = rows.sort((a, b) => rank(b) - rank(a))[0];
  if (!row) return bad('no running, shadow or waiting strategy ' + body.id, 404);
  if (row.stage === 'shadow' && !['retired', 'killed'].includes(body.stage)) return bad('a shadow strategy can only be stopped (retire it)', 409);
  const who = WHO_NAME[body.author], why = `${who}: ${body.why.trim().slice(0, 300)}`;
  let ok;
  if (body.stage === 'resume') {
    if (row.stage !== 'paused') return bad('only a paused strategy resumes', 409);
    ok = await move(db, row, row.prior_stage || 'paper', `Resumed (${why})`, at, { prior_stage: null });
  } else if (body.stage === 'paused') {
    if (!LIVE.includes(row.stage)) return bad('only a paper or active strategy pauses', 409);
    ok = await move(db, row, 'paused', `Paused: no new entries; stops and exits keep working (${why})`, at, { prior_stage: row.stage });
  } else {
    ok = await move(db, row, body.stage, `${body.stage === 'killed' ? 'Killed' : 'Retired'} (${why}); open positions keep their own stop and exits`, at);
  }
  return ok ? json({ ok: true, id: row.id, version: row.version, stage: body.stage === 'resume' ? row.prior_stage || 'paper' : body.stage }) : bad('the strategy changed, reload and retry', 409);
}

const WHO_NAME = { tony: 'Tony', claude: 'Claude', neo: 'Iris', cortex: 'Helios' };

/** An inactive (killed or retired) strategy back for a fresh trial: its newest version, unless a newer one already runs or
 *  waits. Its trial record starts again (trades before trial_from no longer count; drift counters and conviction reset). */
async function reactivate(db, body, version, at) {
  const { results } = await db.prepare("SELECT s.id, s.version, s.stage, s.spec, s.report, s.updated, l.paper_days, l.conviction FROM strategies s " +
    "LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version WHERE s.id = ? ORDER BY s.version DESC").bind(body.id).all();
  if (!results.length) return bad('no strategy ' + body.id, 404);
  const live = results.find((r) => !INACTIVE.includes(r.stage));
  if (live) return bad(`${body.id} version ${live.version} is ${live.stage}: only an inactive strategy is reactivated`, 409);
  const row = version == null ? results[0] : results.find((r) => r.version === version);
  if (!row) return bad(`no version ${version} of ${body.id}`, 404);
  const spec = JSON.parse(row.spec), to = reactivateTo(spec);
  if (!to) return bad(`${body.id} no longer passes the strategy checks: it cannot run again as written`, 409);
  const why = `Reactivated (${WHO_NAME[body.author]}: ${body.why.trim().slice(0, 300)}): ` + (to === 'paper' ? 'a fresh paper trial starts now' : 'back in shadow first, then paper when its shadow record earns it');
  const r = { ...row, spec };
  // A fresh trial or shadow starts a fresh shadow record (the twin of a trial included).
  const res = await db.batch([...moveStatements(db, r, to, why, at, { prior_stage: null, paper_days: 0, last_day: null, conviction: 0, trial_from: to === 'paper' ? at : null }), ...freshStart(db, r, to, at)]);
  if (res[0].meta.changes !== 1) return bad('the strategy changed, reload and retry', 409);
  return json({ ok: true, id: row.id, version: row.version, stage: to });
}

/** A shadow strategy's progress toward paper, for the tab: its record, what it needs, and whether the bot can trade it. */
export function shadowView(spec, total, life, limits, critic = null, luck = null, forecasts = null) {
  const eligible = eligibleShadow(spec, total);
  const st = shadowStats(eligible), v = shadowVerdict(st, life, critic, spec);
  const block = paperBlock(spec, limits, forecasts) || (spec.side === 'short' && !eligible ? 'Waiting for a verified same-session short record.' : null);
  // E1d: the luck check (null = not computed by the caller: no change).
  const lucky = luck && !luck.pass;
  return { days: st.days, activeDays: st.activeDays, trades: st.trades, winRate: st.winRate, pf: st.pf === Infinity ? null : st.pf, pnl: Math.round(st.pnl * 100) / 100,
    ready: v.promote && !block && !lucky, need: v.need + (luck ? ', and it must stand out from every record racing in shadow (the luck check)' : ''), paperBlock: block, style: v.style, progress: v.progress,
    ...(luck ? { luck: { p: luck.p, pass: luck.pass, bar: luck.bar }, waitingOnLuck: v.promote && !block && lucky } : {}) };
}

/** Every strategy's life, the per-setup conviction table and the last review. */
/** Batch 5 D8: the paper detail live readiness reads, for every strategy holding a slot, in ONE query (the tab reads
 *  /lifecycle when it opens, not on its 30-second tick): each closed trial trade's R against its opening stop, the
 *  opening fill's adverse slippage against the signal price, and whether a trailed stop moved. → Map id:version → detail. */
export async function paperDetail(db, rows) {
  const out = new Map();
  if (!rows.length) return out;
  const ids = [...new Set(rows.map((r) => r.id))].slice(0, 40);
  const { results } = await db.prepare(
    'SELECT o.client_id, o.strategy, o.version, o.side, o.entry_price, o.stop, o.stop0, o.requested, o.order_body, ' + LOCKS_SQL + ', f.side AS fside, f.qty, f.price, f.ts FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id ' +
    `WHERE o.status = 'closed' AND o.strategy IN (${ids.map(() => '?').join(',')}) ORDER BY f.ts`).bind(...ids).all();
  const from = new Map(rows.map((r) => [r.id + ':' + r.version, Number(r.trial_from) || 0]));
  const kept = results.filter((r) => from.has(r.strategy + ':' + r.version) && r.requested >= from.get(r.strategy + ':' + r.version));
  const info = new Map(kept.map((r) => [r.client_id, r]));
  for (const t of settle(kept.map((r) => ({ ...r, stop: r.stop0 ?? r.stop, status: 'closed' }))).values()) {
    if (!t.final) continue;   // audit finding 1: a trade still waiting on fills is not evidence yet
    const r = info.get(t.id), key = r.strategy + ':' + r.version;
    const d = out.get(key) || { rs: [], slipSum: 0, fills: 0, benchSum: 0, benched: 0, moved: 0, trades: 0 };
    const risk = Math.abs(t.entry - t.stop) * t.size, avgIn = t.sizeCost / t.size;
    if (risk > 0) d.rs.push(t.cash / risk);
    // Audit 2026-12-22 (finding 17): against its own limit a limit fill always looks free (slipSum, kept as price
    // improvement); the readiness check reads the shortfall against the price Helios decided at (order_body.bench).
    d.slipSum += (t.side === 'long' ? avgIn - t.entry : t.entry - avgIn); d.fills++;
    const bench = benchPrice(r.order_body);
    if (bench) { d.benchSum += (t.side === 'long' ? avgIn - bench : bench - avgIn); d.benched++; }
    if (r.stop0 != null && r.stop !== r.stop0) d.moved++;
    d.trades++;
    out.set(key, d);
  }
  return out;
}

const benchPrice = (body) => { try { const b = body && JSON.parse(body).bench; return b && Number(b.price) > 0 ? Number(b.price) : null; } catch (e) { return null; } };
/** Finding 17: readiness's fills figure. `fills`/`avg` count only fills with a decision price (shortfall a share, adverse
 *  positive); `vsLimit` is the old figure against the limit (price improvement shows negative); `unknown` the fills from
 *  before the decision price was kept. Too few measured fills reads as "not enough fills yet", never as a pass. */
export function slipOf(d, model) {
  if (!d || !d.fills) return null;
  return { fills: d.benched || 0, avg: d.benched ? d.benchSum / d.benched : 0, model, vsLimit: d.slipSum / d.fills, unknown: d.fills - (d.benched || 0) };
}

/** One paper strategy's live readiness (core/readiness.js): its life row, its paper detail and its shadow twin's record.
 *  The trade count it needs is the one its style needs to leave shadow (life.shadow, by style). */
export function readinessOf(r, spec, d, total, life) {
  const style = styleOf(spec) || 'swing', S = life.shadow, n = r.trades || 0;
  const need = style === 'scalp' ? S.scalpTrades : style === 'day' ? S.dayTrades : style === 'invest' ? S.investTrades || 8 : S.minTrades;
  const model = ((spec.costs && spec.costs.slippageCents) || 0) / 100 * costXOf(spec);
  const pf = r.gross_loss > 0 ? r.gross_win / r.gross_loss : r.gross_win > 0 ? Infinity : null;
  return readiness({ style, need, sessions: r.paper_days || 0, critic: criticOf(r), replay: { signals: r.signals || 0, matched: r.matched || 0 },
    paper: { trades: n, wins: r.wins || 0, pf, pnl: r.pnl || 0, rs: d ? d.rs : [] }, shadow: total ? shadowStats(total) : null,
    slip: slipOf(d, model),
    trail: spec.exit && Array.isArray(spec.exit.trail) && spec.exit.trail.length ? { on: true, moved: d ? d.moved : 0, trades: d ? d.trades : 0 } : null });
}

export async function getLifecycle({ DB }) {
  const { results } = await DB.prepare(
    "SELECT s.id, s.version, s.name, s.stage, s.spec, s.report, s.updated, " + CRITIC_COLS + ", l.since, l.trial_from, l.shadow_day, l.shadow_fails, l.paper_days, l.trades, l.wins, l.gross_win, l.gross_loss, " +
    "l.sum_r, l.r_trades, l.pnl, l.peak, l.signals, l.matched, l.conviction, l.size_x, l.why FROM strategies s " +
    "LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version " +
    // Every strategy still in play, uncapped (2026-12-08: a hidden page size once dropped shadow strategies); of the
    // stopped ones, the newest INACTIVE_SHOWN.
    "WHERE s.stage NOT IN ('killed','retired') OR s.rowid IN (SELECT rowid FROM strategies WHERE stage IN ('killed','retired') ORDER BY updated DESC LIMIT " + INACTIVE_SHOWN + ") " +
    "ORDER BY s.updated DESC").all();
  const wl = await readWatchlist(DB);
  // One row per strategy: its running (or paused) version, else its newest; a waiting newer version is named in `next`.
  const pick = new Map(), newest = new Map();
  const rank = (r) => (HOLDS_SLOT.includes(r.stage) ? 1e6 : 0) + r.version;
  for (const r of results) {
    if (!pick.has(r.id) || rank(r) > rank(pick.get(r.id))) pick.set(r.id, r);
    if (!newest.has(r.id) || r.version > newest.get(r.id).version) newest.set(r.id, r);
  }
  const { settings } = await readSettings(DB), totals = await shadowTotals(DB), life = lifeSettings(settings.lifecycle), limits = settings.limits;
  const approvals = new Map(((await DB.prepare('SELECT id, sessions FROM strategy_approvals').all()).results || []).map((a) => [a.id, approvedOf(a.sessions)]));
  const onPaper = [...pick.values()].filter((r) => HOLDS_SLOT.includes(r.stage));
  const detail = await paperDetail(DB, onPaper);
  // 2026-12-31: the trades shown are the ones closed so far, not the last evening review's count, so this page and the
  // Paper Journal agree as soon as a trade closes. The stage rules still read the review's own record.
  const [closed, open] = await Promise.all([closedBook(DB), openBook(DB)]);
  const nowOf = (r) => {
    const mine = closed.filter((t) => t.strategy === r.id && t.version === r.version && t.requested >= (Number(r.trial_from) || 0));
    if (mine.length <= (r.trades || 0)) return r;
    const st = statsOf(mine), d = detail.get(r.id + ':' + r.version);
    return { ...r, trades: st.trades, wins: st.wins, gross_win: st.grossWin, gross_loss: st.grossLoss, pnl: st.pnl, ...(d && d.rs.length ? { sum_r: d.rs.reduce((a, b) => a + b, 0), r_trades: d.rs.length } : {}) };
  };
  // E1d: the same luck check admit runs, over every shadow record shown (one per strategy, as admit races them).
  const luck = luckCheck([...pick.values()].filter((r) => r.stage === 'shadow')
    .map((r) => { const spec = JSON.parse(r.spec), st = shadowStats(eligibleShadow(spec, totals.get(r.id + ':' + r.version))); return { key: r.id + ':' + r.version, st, judged: shadowVerdict(st, life, criticOf(r), spec).judged }; }), life.shadow.luckFdr ?? 0.2);
  const forecasts = [...pick.values()].some((r) => r.stage === 'shadow' && String(r.spec).includes('"forecast.market"')) ? await forecastView(DB) : null;
  const strategies = [...pick.values()].map(nowOf).map((r) => {
    const held = open.filter((o) => o.key === r.id + ':' + r.version);
    const nx = newest.get(r.id);
    const spec = followWatchlist(JSON.parse(r.spec), wl && wl.symbols), report = r.report ? JSON.parse(r.report) : null, n = r.trades || 0;
    return { id: r.id, version: r.version, name: r.name, stage: r.stage, style: styleOf(spec), side: spec.side, timeframe: spec.timeframe, symbols: spec.universe?.symbols || [],
      since: r.since ?? r.updated, paperDays: r.paper_days || 0, trades: n, winRate: n ? r.wins / n : null,
      pf: r.gross_loss > 0 ? r.gross_win / r.gross_loss : null, pnl: r.pnl || 0, expectancyR: r.r_trades ? r.sum_r / r.r_trades : null,
      open: held.length, lockedIn: r2(held.reduce((s, o) => s + o.locked, 0)),
      backtest: report && { trades: report.trades, winRate: report.winRate, pf: report.profitFactor, expectancyR: report.expectancyR },
      replay: { signals: r.signals || 0, matched: r.matched || 0 }, conviction: r.conviction || 0, sizeX: Number(r.size_x) || 1, why: r.why || null,
      source: spec.source || (spec.sources && spec.sources.length ? 'content' : 'strategist'), inactive: INACTIVE.includes(r.stage), trialFrom: r.trial_from || null,
      thesis: spec.thesis || null, describe: isLane(spec) ? spec.thesis || null : safeDescribe(spec), canReactivate: INACTIVE.includes(r.stage) && !!reactivateTo(spec) && !results.some((x) => x.id === r.id && x.version > r.version && !INACTIVE.includes(x.stage)),
      setups: [...new Set(rulesOf(spec).map((x) => x.setup).filter(Boolean))],
      sessions: sessionsOf(spec), approvedSessions: approvals.get(r.id) || [],
      shadow: r.stage === 'shadow' ? shadowView(spec, totals.get(r.id + ':' + r.version), life, limits, criticOf(r), luck.get(r.id + ':' + r.version), forecasts) : null, critic: criticOf(r),
      readiness: HOLDS_SLOT.includes(r.stage) && !isLane(spec) ? readinessOf(r, spec, detail.get(r.id + ':' + r.version), totals.get(r.id + ':' + r.version), life) : null,
      next: nx.version > r.version ? { version: nx.version, stage: nx.stage } : null };
  });
  const by = new Map();
  for (const s of strategies) for (const k of s.setups.length ? s.setups : ['rules']) {
    const a = by.get(k) || { setup: k, strategies: 0, trades: 0, weighted: 0, weight: 0 }, w = Math.max(1, s.trades);
    a.strategies++; a.trades += s.trades; a.weighted += s.conviction * w; a.weight += w; by.set(k, a);
  }
  const setups = [...by.values()].map((a) => ({ setup: a.setup, strategies: a.strategies, trades: a.trades, conviction: Math.round(a.weighted / a.weight * 1000) / 1000 }));
  const last = await DB.prepare('SELECT day, at, body FROM bot_reviews ORDER BY day DESC LIMIT 1').first();
  // The whole paper book, every strategy that ever traded: closed + locked in = what the Paper Journal shows as realized.
  const book = { trades: closed.length, closed: r2(closed.reduce((s, t) => s + t.pnl, 0)), open: open.length, lockedIn: r2(open.reduce((s, o) => s + o.locked, 0)) };
  return json({ ok: true, strategies, book, setups, slots: life.slots, review: last ? { day: last.day, at: last.at, ...JSON.parse(last.body) } : null });   // slots: each desk's Trader (F10 Strategies)
}

/** The Activity line that says why trade `t` ended: its own last closing fill's (an event's key names its fill), else the
 *  last one before it closed. By time alone a stock traded again within ten minutes lent this trade its own reason. */
export function exitOf(ev, t) {
  const exits = ev.filter((e) => e.kind === 'exit' && !String(e.event_key).startsWith('fill-split-')), own = new Set((t.fills || []).map((f) => 'fill-' + f.id));
  return exits.filter((e) => own.has(e.event_key)).pop() || (t.status === 'closed' ? exits.filter((e) => e.ts <= t.closed + 1000).pop() || exits[0] : exits.pop());
}

/** Closed paper trades of every strategy (N7 Scorecard): symbol, side, open and close time, P&L and R. With journal=1 (the
 *  Helios journal's Paper sub-tab, D9 A20: every stored field) also the open ones, each fill, the target, the stop now,
 *  why it entered, the thesis, why it left and every stop move (one more read: the exit and stop-move events). */
export async function getTrades({ DB }, url) {
  const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365), since = Date.now() - days * 86_400_000;
  const journal = url.searchParams.get('journal') === '1';
  const { results } = await DB.prepare(
    "SELECT o.client_id, o.strategy, o.version, o.symbol, o.side, o.entry_price, COALESCE(o.stop0, o.stop) AS stop, o.stop AS stop_now, o.target, o.why, o.thesis, o.expect, o.opened, o.status, o.style, json_extract(o.order_body, '$.manual.at') AS asked, json_extract(o.order_body, '$.manual.note') AS note, json_extract(o.order_body, '$.hand') AS hand, json_extract(o.order_body, '$.splits') AS splits, json_extract(o.order_body, '$.lock') AS locking, " + LOCKS_SQL + ", CASE WHEN o.status = 'closed' AND json_extract(o.order_body, '$.manual') IS NULL AND json_extract(o.order_body, '$.hand') IS NULL AND json_extract(o.order_body, '$.locks') IS NULL THEN NULL ELSE o.spec END AS spec, f.id AS fill_id, f.side AS fside, f.qty, f.price, f.ts FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id " +
    (journal ? "WHERE (o.status = 'closed' AND o.client_id IN (SELECT client_id FROM bot_fills GROUP BY client_id HAVING MAX(ts) >= ?)) OR o.status IN ('working','held','closing') " :
      "WHERE o.status = 'closed' AND o.client_id IN (SELECT client_id FROM bot_fills GROUP BY client_id HAVING MAX(ts) >= ? ORDER BY MAX(ts) DESC LIMIT 1000) ") +
    "ORDER BY f.ts, f.id").bind(journal ? 0 : since).all();
  const by = new Map();
  for (const r of results) {
    const t = by.get(r.client_id) || { id: r.client_id, strategy: r.strategy, version: r.version, symbol: r.symbol, side: r.side, entry: r.entry_price, stop: r.stop, stopNow: r.stop_now, target: r.target, why: r.why, thesis: r.thesis, expect: r.expect, opened: r.opened, qty: 0, cash: 0, closed: 0, status: r.status, asked: r.asked, note: r.note, hand: parseReport(r.hand), splits: parseReport(r.splits), locks: parseReport(r.locks) || [], locking: parseReport(r.locking), size: 0, style: r.style, spec: r.spec, fills: [] };
    if ((r.side === 'long') === (r.fside === 'buy')) { t.qty += r.qty; if (!isRebuy(t.locks, r.ts)) t.size += r.qty; } else t.out = (t.out || 0) + r.qty;
    t.cash += (r.fside === 'sell' ? 1 : -1) * r.qty * r.price;
    t.closed = Math.max(t.closed, r.ts);
    if (journal) t.fills.push({ id: r.fill_id, side: r.fside, at: r.ts, qty: r.qty, price: r.price });
    by.set(r.client_id, t);
  }
  const list = [...by.values()].filter((t) => t.qty > 0);
  // The journal's exit reasons and stop moves: one read of those events since the oldest trade, matched by strategy,
  // ticker and time (a move between the opening and ten minutes after the last fill belongs to the trade).
  const moves = new Map();
  if (journal && list.length) {
    const from = Math.min(...list.map((t) => t.opened || t.closed || Date.now()));
    const { results: ev } = await DB.prepare("SELECT event_key, ts, kind, symbol, strategy, version, why FROM bot_events WHERE kind IN ('exit','stop-move') AND strategy IS NOT NULL AND ts >= ? ORDER BY ts").bind(from).all();
    for (const t of list) {
      const end = t.status === 'closed' ? t.closed + 600_000 : Infinity;
      moves.set(t.id, ev.filter((e) => e.strategy === t.strategy && e.symbol === t.symbol && e.ts >= (t.opened || 0) && e.ts <= end));
    }
  }
  const trades = list.map((t) => {
    const risk = Math.abs(t.entry - t.stop) * t.size, ev = moves.get(t.id) || [], exit = exitOf(t.status === 'closed' ? ev : ev.filter((e) => !String(e.why).startsWith(LOCK_WHY)), t);   // a lock's sale is not an open trade's exit
    // Batch 12 AQ4: what Helios expected (stored at entry) and, once closed, how the trade did against it.
    // 2026-12-17: an open trade has no result yet. Its cash is only the purchase, which read as a loss of the whole position.
    // Audit 2026-12-22 (finding 1, lib/ledger.js): a closed trade whose closing shares do not equal its opening shares is
    // broker-flat but not final; it shows as pending accounting, with no P&L, R or grade until its fills balance.
    const flat = t.status === 'closed', balanced = Math.abs((t.out || 0) - t.qty) <= 1e-6, done = flat && balanced;
    const r = done && risk > 0 ? t.cash / risk : null, expect = parseReport(t.expect);
    const score = expect && done ? scoreOf(expect, { r, bars: barsHeld(expect.tf, t.opened, t.closed) }) : null;
    return { id: t.id, strategy: t.strategy, version: t.version, symbol: t.symbol, side: t.side, opened: t.opened, closed: flat ? t.closed : null, pnl: done ? Math.round(t.cash * 100) / 100 : null, r,
      ...(flat && !balanced ? { pending: true, pendingWhy: (t.out || 0) > t.qty ? `${+(((t.out || 0) - t.qty).toFixed(4))} more shares closed than opened (a duplicated fill); no result until it is reconciled`
        : `${+((t.qty - (t.out || 0)).toFixed(4))} of ${t.qty} shares have no closing fill recorded yet; no result until they do` } : {}),
      ...(expect ? { expect, score } : {}),
      ...(journal && t.spec ? { hold: holdOf(t.spec, { style: t.style, side: t.side }) } : {}),   // when an open trade runs out of time, and when one Tony touched would have (2026-12-28)
      ...(journal ? { status: t.status, stop: t.stop, stopNow: t.stopNow, target: t.target, entry: t.entry, why: t.why, thesis: t.thesis, exitWhy: exit ? exit.why : null,
        ...(flat ? (exit && String(exit.why).startsWith(MANUAL_WHY) ? { closedBy: 'tony', ...(t.note ? { closeNote: t.note } : {}) } : exit && String(exit.why).startsWith(LOCK_WHY) ? { closedBy: 'tony', ...(t.locks.at(-1)?.note ? { closeNote: t.locks.at(-1).note } : {}) } : {}) : t.asked ? { closeAsked: t.asked, ...(t.note ? { closeNote: t.note } : {}) } : {}),   // 2026-12-28: closed, or asked to be, by Tony (lib/by-hand.js)
        ...(t.splits?.length ? { splits: t.splits.map((s) => ({ at: s.at, ratio: s.ratio })) } : {}),   // the fills below are already on these shares (lib/splits.js)
        // Lock in profit (lib/lock.js): each time Tony sold and bought back, and one under way.
        ...(t.locks.length ? { locks: t.locks.map(({ n, from, qty, avg, sold, bought, back, banked, cost, note, result, why }) => ({ n, at: from, qty, avg, sold, bought, back, banked, cost, note, result, ...(why ? { why } : {}) })) } : {}),
        ...(t.locking ? { locking: { step: t.locking.step, at: t.locking.at, qty: t.locking.qty, ...(t.locking.sold ? { sold: t.locking.sold } : {}), ...(t.locking.note ? { note: t.locking.note } : {}) } } : {}),
        ...(t.hand ? { hand: { stop: t.hand.stop ?? null, target: t.hand.target ?? null } } : {}),
        stopMoves: ev.filter((e) => e.kind === 'stop-move').map((e) => ({ at: e.ts, why: e.why })), fills: t.fills } : {}) };
  });
  return json({ ok: true, days, trades });
}

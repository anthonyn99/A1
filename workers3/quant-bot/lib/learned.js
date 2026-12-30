// Batch 5 D8b: the weekly "what I learned" review (Reporter), carried by the week's last brief beside its roll-up.
// From the bot's own D1, nothing fetched: the repeated mistakes the miner confirmed this week (brain lessons
// mistake:*), each fix tune.mjs tried and whether it was kept (tune:*), the size steps (bot_events size-*), the brain's
// lesson count, and how the win rate and the average R a trade moved against the four weeks before.
// Cost: four D1 reads, once a week (the last trading day's brief).
import { dayTrades } from './brief.js';
import { settle, rOf, LOCKS_SQL } from './ledger.js';
import { nyMidnight } from '../core/clock.js';
import { calibration, MIN_CAL } from '../core/forecast.js';

const r2 = (x) => Math.round(x * 100) / 100;
const WEEK = 7 * 86_400_000;
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch (e) { return {}; } };

/** Closed trades → { trades, winRate, avgR } (avgR over the trades that carry an R). */
export function rateOf(trades) {
  const rs = trades.map((t) => t.r).filter(Number.isFinite);
  return { trades: trades.length, winRate: trades.length ? r2(trades.filter((t) => t.pnl > 0).length / trades.length) : null, avgR: rs.length ? r2(rs.reduce((s, x) => s + x, 0) / rs.length) : null };
}

/** The lessons, fixes and size steps → the review's lists (pure; rows as D1 returns them). */
export function reviewOf(lessons, sizes, now, before, total) {
  const mistakes = [], kept = [], dropped = [];
  for (const l of lessons) {
    const m = parse(l.metrics);
    if (l.hash.startsWith('mistake:')) mistakes.push({ title: l.title, n: m.affected ?? m.n ?? null, costR: Number.isFinite(m.costR) ? r2(m.costR) : null, times: l.count });
    else if (l.hash.startsWith('tune:')) (m.kept ? kept : dropped).push({ title: l.title, why: l.body || '' });
  }
  mistakes.sort((a, b) => (b.costR ?? 0) - (a.costR ?? 0));
  const size = sizes.map((e) => ({ id: e.strategy, why: e.why }));
  const parts = [];
  parts.push(mistakes.length ? `Found ${mistakes.length} repeated mistake${mistakes.length === 1 ? '' : 's'}` : 'Found no mistake that repeats more than chance');
  if (kept.length || dropped.length) parts.push(`tried ${kept.length + dropped.length} fix${kept.length + dropped.length === 1 ? '' : 'es'}: ${kept.length} kept for shadow, ${dropped.length} dropped`);
  if (size.length) parts.push(`${size.length} size step${size.length === 1 ? '' : 's'}`);
  let line = parts.join('; ') + '.';
  if (now.trades) {
    const w = (x) => Math.round(x * 100) + '%', R = (x) => (x > 0 ? '+' : '') + x.toFixed(2) + ' R';
    line += ` Won ${w(now.winRate)} of ${now.trades} trades` + (before.trades ? ` (${w(before.winRate)} the four weeks before)` : '');
    if (now.avgR != null) line += `, ${R(now.avgR)} a trade` + (before.avgR != null ? ` (was ${R(before.avgR)})` : '');
    line += '.';
  }
  return { summary: line, mistakes: mistakes.slice(0, 8), kept: kept.slice(0, 6), dropped: dropped.slice(0, 6), size: size.slice(0, 8), lessons: total, now, before };
}

/** Batch 12 AQ5: closed paper trades that carry a forecast (bot_order_intents.expect) → [{ style, pWin, expR, won, r }],
 *  R against the opening stop (rows = the intent joined to its fills, as D1 returns them). */
export function forecastRows(rows = []) {
  const info = new Map();
  for (const r of rows) {
    if (info.has(r.client_id)) continue;
    let e = null; try { e = JSON.parse(r.expect); } catch (x) { /* not a forecast */ }
    if (e && Number.isFinite(e.pWin)) info.set(r.client_id, { style: r.style, e });
  }
  // The one ledger (lib/ledger.js, 2026-12-29): only trades whose fills balance are graded, on the first risk.
  return [...settle(rows.filter((r) => info.has(r.client_id)).map((r) => ({ ...r, status: 'closed' }))).values()].map((t) => ({ t, r: rOf(t), ...info.get(t.id) })).filter((x) => x.r != null)
    .map(({ r, style, e }) => ({ style, pWin: e.pWin, expR: Number.isFinite(e.expR) ? e.expR : null, won: r > 0 ? 1 : 0, r }));
}

/** The forecasts' honesty, all desks and by desk, plus ONE thing to try next week. Like a good coach's note it never says
 *  to trade more, to loosen a limit or to switch to real money: it names the biggest gap only. */
export function forecastReview(rows = [], mistakes = []) {
  const all = calibration(rows), desks = {};
  for (const d of [...new Set(rows.map((x) => x.style))].sort()) desks[d] = calibration(rows.filter((x) => x.style === d));
  const pct = (x) => Math.round(x * 100) + '%';
  let tryNext;
  const over = Object.entries(desks).filter(([, c]) => c.verdict === 'over-confident').sort((a, b) => (b[1].meanP - b[1].base) - (a[1].meanP - a[1].base))[0];
  if (over) tryNext = `${over[0][0].toUpperCase() + over[0].slice(1)} forecast ${pct(over[1].meanP)} wins and won ${pct(over[1].base)}: trust its backtests less there, so its sizes stay near the floor until its record earns more.`;
  else if (all.verdict === 'over-confident') tryNext = `The forecasts said ${pct(all.meanP)} and the trades won ${pct(all.base)}: trust the backtests less until the record catches up.`;
  else if (mistakes.length) tryNext = `Fix the costliest repeated mistake: ${mistakes[0].title}.`;
  else if (all.n < MIN_CAL) tryNext = `Nothing to change yet: ${all.n} of the ${MIN_CAL} forecast trades needed to judge the forecasts.`;
  else if (all.verdict === 'under-confident') tryNext = `The forecasts said ${pct(all.meanP)} and the trades won ${pct(all.base)}: the record can count for more than the backtest.`;
  else tryNext = 'Nothing to change: the forecasts were honest and no mistake repeated.';
  return { all, desks, tryNext };
}

/** The week from `monday` to `day` (both 'YYYY-MM-DD') → the review. */
export async function learnedWeek(db, monday, day) {
  const from = nyMidnight(monday), to = nyMidnight(day) + 86_400_000;
  const [lessons, sizes, total, now, before] = await Promise.all([
    db.prepare("SELECT hash, title, body, metrics, count FROM brain WHERE kind = 'lesson' AND at >= ? AND at < ? AND (hash LIKE 'mistake:%' OR hash LIKE 'tune:%') ORDER BY at DESC LIMIT 60").bind(from, to).all(),
    db.prepare("SELECT strategy, why FROM bot_events WHERE day >= ? AND day <= ? AND event_key LIKE 'size-%' ORDER BY ts").bind(monday, day).all(),
    db.prepare("SELECT COUNT(*) AS n FROM brain WHERE kind = 'lesson'").first(),
    dayTrades(db, from, to), dayTrades(db, from - 4 * WEEK, from),
  ]);
  const review = reviewOf(lessons.results || [], sizes.results || [], rateOf(now), rateOf(before), Number(total && total.n) || 0);
  // Batch 12 AQ5: one more read, once a week: the forecasts of the last 12 weeks' closed paper trades.
  const fc = await db.prepare("SELECT o.client_id, o.style, o.side, o.entry_price, COALESCE(o.stop0, o.stop) AS stop, o.expect, " + LOCKS_SQL + ", f.side AS fside, f.qty, f.price, f.ts FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id " +
    "WHERE o.status = 'closed' AND o.expect IS NOT NULL AND o.requested >= ? AND o.requested < ?").bind(to - 12 * WEEK, to).all();
  return { ...review, forecasts: forecastReview(forecastRows(fc.results || []), review.mistakes) };
}

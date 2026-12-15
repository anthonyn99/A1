// Batch 13 L4 + L5: Helios Live (mock)'s daily review (A1-Priv docs/TradeHub/helios-live.md). Once a session, after the
// close, each Live (mock) strategy is held against its paper twin, trade by trade, by the order id they share
// (lib/orders.js clientId):
//   missed   an entry paper took that the live book neither took nor skipped for a stated reason (its caps, its step)
//   drift    the mean of (live R - paper R) over the trades both books closed (R against the opening stop, from fills)
// A break demotes it to paper by itself, says why, and Tony hears it (lib/outbox.js liveItem). Holding up steps it up the
// ramp, 25% -> 50% -> 100% of its live size, at most one step a week. Nothing here ever enrolls a strategy (only Tony's
// Go live (mock) does, lib/live-routes.js), and nothing steps past 100%.
//
//   twinOf(paper, live, explained)   the comparison for one strategy (pure)
//   decide(row, twin, now)           demote | step | hold, with the reason (pure)
//   liveReviewTick(env, at)          the cron step: after 4:10 PM New York on a trading day, once a day
import { nyClock } from '../core/clock.js';
import { isTradingDay } from '../core/holidays.js';
import { logEvent } from './state.js';
import { LIVE_LABEL, liveConfigured } from './live.js';

export const RAMP = Object.freeze([0.25, 0.5, 1]);
export const REVIEW = Object.freeze({
  minBase: 4, missedMax: 0.3,      // demote: over 30% of paper's entries missed, once paper took 4
  minPairs: 5, driftR: -0.25,      // demote: live a quarter R a trade worse than paper, over 5 shared trades
  stepDays: 7, stepPairs: 3,       // step up: a week on this step and 3 shared trades closed on it
  stepDrift: -0.1, stepMissed: 0.1,  // ... with live within a tenth of an R of paper and at most 10% missed
});
const DAY = 86_400_000, REVIEW_FROM = 16 * 60 + 10;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

/** One book's trades of a strategy version since a time: id -> { opened, closed, r }. R from its fills against the
 *  opening stop, as the Helios tab's readiness reads it (lib/lifecycle.js paperDetail). */
export async function tradesOf(db, strategy, version, from) {
  const [intents, fills] = await db.batch([
    db.prepare("SELECT client_id, status, opened FROM bot_order_intents WHERE strategy = ? AND version = ? AND requested >= ? AND opened IS NOT NULL").bind(strategy, version, from),
    db.prepare("SELECT o.client_id, o.side, o.entry_price, o.stop, o.stop0, f.side AS fside, f.qty, f.price FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id " +
      "WHERE o.strategy = ? AND o.version = ? AND o.requested >= ? AND o.status = 'closed' ORDER BY f.ts").bind(strategy, version, from),
  ]);
  const out = new Map((intents.results || []).map((r) => [r.client_id, { closed: r.status === 'closed', r: null }]));
  const acc = new Map();
  for (const f of fills.results || []) {
    const t = acc.get(f.client_id) || { side: f.side, entry: f.entry_price, stop0: f.stop0 ?? f.stop, opened: 0, cash: 0 };
    if ((f.side === 'long') === (f.fside === 'buy')) t.opened += f.qty;
    t.cash += (f.fside === 'sell' ? 1 : -1) * f.qty * f.price;
    acc.set(f.client_id, t);
  }
  for (const [id, t] of acc) {
    const risk = Math.abs(t.entry - t.stop0) * t.opened, row = out.get(id);
    if (row && risk > 0) row.r = t.cash / risk;
  }
  return out;
}

export function twinOf(paper, live, explained = new Set()) {
  const missedIds = [...paper.keys()].filter((id) => !live.has(id) && !explained.has(id));
  const pairs = [...live.entries()].filter(([id, l]) => l.closed && l.r != null && paper.get(id)?.closed && paper.get(id).r != null)
    .map(([id, l]) => ({ id, live: l.r, paper: paper.get(id).r }));
  return { paper: paper.size, live: live.size, missed: missedIds.length, missedIds: missedIds.slice(0, 10), pairs: pairs.length,
    drift: r2(mean(pairs.map((p) => p.live - p.paper))), liveR: r2(mean(pairs.map((p) => p.live))), paperR: r2(mean(pairs.map((p) => p.paper))) };
}

/** row: the live_enroll row; twin: since it was enrolled; onStep: the same since its last step. */
export function decide(row, twin, onStep, now, R = REVIEW) {
  const name = row.strategy + ' v' + row.version;
  if (twin.paper >= R.minBase && twin.missed / twin.paper > R.missedMax) {
    return { decision: 'demote', why: `${LIVE_LABEL}: ${name} missed ${twin.missed} of the ${twin.paper} entries paper took, so it went back to paper` };
  }
  if (twin.pairs >= R.minPairs && twin.drift < R.driftR) {
    return { decision: 'demote', why: `${LIVE_LABEL}: ${name} made ${Math.abs(twin.drift).toFixed(2)} R a trade less than its paper twin over ${twin.pairs} trades, so it went back to paper` };
  }
  const at = RAMP.indexOf(Number(row.step)), next = RAMP[at + 1];
  if (next && now - (row.stepped || row.enrolled) >= R.stepDays * DAY && onStep.pairs >= R.stepPairs && onStep.drift >= R.stepDrift &&
      (onStep.paper === 0 || onStep.missed / onStep.paper <= R.stepMissed)) {
    return { decision: 'step', step: next, why: `${LIVE_LABEL}: ${name} kept up with its paper twin over ${onStep.pairs} trades (${onStep.drift >= 0 ? '+' : ''}${onStep.drift.toFixed(2)} R a trade), so it trades ${Math.round(next * 100)}% of its size now (from ${Math.round(Number(row.step) * 100)}%)` };
  }
  return { decision: 'hold', why: null };
}

async function explainedOf(ldb, strategy, version, from) {
  const { results } = await ldb.prepare("SELECT event_key FROM bot_events WHERE kind = 'skip' AND strategy = ? AND version = ? AND ts >= ?").bind(strategy, version, from).all();
  return new Set((results || []).map((r) => String(r.event_key).replace(/^skip-/, '')));
}

export async function reviewLive(env, now) {
  const ldb = env.LIVE_DB, out = [];
  const { results } = await ldb.prepare("SELECT strategy, version, status, step, enrolled, stepped FROM live_enroll WHERE status = 'live'").all();
  for (const row of results || []) {
    const [paper, live, explained] = await Promise.all([tradesOf(env.DB, row.strategy, row.version, row.enrolled), tradesOf(ldb, row.strategy, row.version, row.enrolled), explainedOf(ldb, row.strategy, row.version, row.enrolled)]);
    const twin = twinOf(paper, live, explained), since = row.stepped || row.enrolled;
    const onStep = since === row.enrolled ? twin
      : twinOf(...await Promise.all([tradesOf(env.DB, row.strategy, row.version, since), tradesOf(ldb, row.strategy, row.version, since)]), explained);
    const d = decide(row, twin, onStep, now);
    if (d.decision === 'demote') {
      await ldb.prepare("UPDATE live_enroll SET status = 'demoted', why = ?, updated = ? WHERE strategy = ? AND version = ? AND status = 'live'").bind(d.why, now, row.strategy, row.version).run();
      await logEvent(ldb, { key: `live-auto-${row.strategy}-${row.version}-${now}`, ts: now, kind: 'stage', strategy: row.strategy, version: row.version, why: d.why });
    } else if (d.decision === 'step') {
      await ldb.prepare("UPDATE live_enroll SET step = ?, stepped = ?, why = ?, updated = ? WHERE strategy = ? AND version = ? AND status = 'live'").bind(d.step, now, d.why, now, row.strategy, row.version).run();
      await logEvent(ldb, { key: `live-step-${row.strategy}-${row.version}-${now}`, ts: now, kind: 'stage', strategy: row.strategy, version: row.version, why: d.why });
    }
    out.push({ strategy: row.strategy, version: row.version, step: d.step || Number(row.step), ...twin, onStep: { pairs: onStep.pairs, drift: onStep.drift }, decision: d.decision, why: d.why });
  }
  return out;
}

/** The cron step. → undefined (nothing to do), null (reviewed), or the error. Once a trading day, from 4:10 PM New York. */
export async function liveReviewTick(env, at) {
  if (!liveConfigured(env)) return undefined;   // nothing to read until the live account is set up
  const { date, minutes } = nyClock(at);
  if (!isTradingDay(date) || minutes < REVIEW_FROM) return undefined;
  const ldb = env.LIVE_DB;
  if (await ldb.prepare('SELECT 1 AS x FROM live_review WHERE day = ?').bind(date).first()) return undefined;
  if (!(await ldb.prepare("SELECT 1 AS x FROM live_enroll WHERE status = 'live' LIMIT 1").first())) return undefined;   // nothing to review
  const strategies = await reviewLive(env, at);
  await ldb.prepare('INSERT OR IGNORE INTO live_review (day, at, body) VALUES (?, ?, ?)').bind(date, at, JSON.stringify({ strategies })).run();
  return null;
}

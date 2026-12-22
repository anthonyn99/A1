// Batch 13 L2: the Live (mock) book's own guards (A1-Priv docs/TradeHub/helios-live.md). Its limits are held under
// LIVE_CAPS where they are read (lib/live.js cappedDb, lib/state.js readSettings); its daily loss is paper's own check
// on those limits (lib/paper-cycle.js markRisk). Here: the weekly loss, and its kill switch.
//
//   weekOf(ms)                     the week's Monday (New York date)
//   weeklyGuard(db, at)            after each live cycle: the week's loss past LIVE_WEEKLY_LOSS_PCT of the book demotes
//                                  every Live (mock) strategy (they go back to paper only; positions keep their stops)
//   killLive(env, body)            Tony's kill for the live book: halt it, cancel its orders, close its positions
import { nyClock } from '../core/clock.js';
import { flattenPaper, latchKill } from './kill.js';
import { json } from './lab.js';
import { readBotState } from './state.js';
import { LIVE_CAPS, LIVE_LABEL, LIVE_WEEKLY_LOSS_PCT, liveBroker, liveConfigured, liveEnv } from './live.js';

export function weekOf(ms) {
  const { date } = nyClock(ms), d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Audit 2026-12-22 (finding 2): `equity` = the book's equity reconciled with the broker THIS cycle (lib/paper-cycle.js
 *  passes it before any entry), so a decline between the 15-minute snapshots can no longer let an order through. Without it
 *  (the old after-cycle call, a test) the stored snapshot is read. The week's reference is the first equity seen that week
 *  (live_week.at says when). At or past the limit: the latch, the demotion and the alert are written before anything else. */
export async function weeklyGuard(db, at, { book = LIVE_CAPS.book, pct = LIVE_WEEKLY_LOSS_PCT, equity = null } = {}) {
  const eq = Number.isFinite(equity) ? equity : (await readBotState(db)).equity;
  if (!Number.isFinite(eq)) return null;
  const week = weekOf(at);
  await db.prepare('INSERT OR IGNORE INTO live_week (week, equity, at) VALUES (?, ?, ?)').bind(week, eq, at).run();
  const anchor = await db.prepare('SELECT equity, hit, at FROM live_week WHERE week = ?').bind(week).first();
  const pnl = Math.round((eq - anchor.equity) * 100) / 100, limit = book * pct / 100;
  if (anchor.hit || pnl > -limit) return { week, pnl, hit: !!anchor.hit, since: anchor.at };
  const why = `${LIVE_LABEL}: this week's loss ($${Math.abs(pnl).toFixed(2)}) passed the weekly limit ($${limit.toFixed(2)}, ${pct}% of the book). Every strategy went back to paper; open positions keep their stops.`;
  await db.batch([
    db.prepare('UPDATE live_week SET hit = ? WHERE week = ? AND hit IS NULL').bind(at, week),
    db.prepare("UPDATE live_enroll SET status = 'demoted', why = ?, updated = ? WHERE status = 'live'").bind(why, at),
    db.prepare('INSERT OR IGNORE INTO bot_events (event_key, ts, day, kind, why) VALUES (?, ?, ?, ?, ?)').bind('live-weekly-' + week, at, nyClock(at).date, 'guard', why),
  ]);
  return { week, pnl, hit: true, demoted: true, why, since: anchor.at };
}

/** The live book's kill switch: the same latch and flatten as paper's (lib/kill.js), on the live book and account. */
export async function killLive(env, body, { now = Date.now(), broker = null, latched = false } = {}) {
  if (body?.confirm !== true) return json({ ok: false, error: 'Confirm the ' + LIVE_LABEL + ' kill switch first' }, 400);
  if (!liveConfigured(env)) return json({ ok: false, error: LIVE_LABEL + ' is not set up' }, 409);
  if (!latched) await latchKill(env.LIVE_DB, now, LIVE_LABEL);
  if (!broker && env.EXECUTION) return env.EXECUTION.getByName('live').liveLiquidate();
  return flattenPaper(liveEnv(env), { broker: broker || liveBroker(env), now });
}

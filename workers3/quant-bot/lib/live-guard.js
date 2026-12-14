// Batch 13 L2: the Live (mock) book's own guards (A1-Priv docs/TradeHub/helios-live.md). Its limits are held under
// LIVE_CAPS where they are read (lib/live.js cappedDb, lib/state.js readSettings); its daily loss is paper's own check
// on those limits (lib/paper-cycle.js markRisk). Here: the weekly loss, and its kill switch.
//
//   weekOf(ms)                     the week's Monday (New York date)
//   weeklyGuard(db, at)            after each live cycle: the week's loss past LIVE_WEEKLY_LOSS_PCT of the book demotes
//                                  every Live (mock) strategy (they go back to paper only; positions keep their stops)
//   killLive(env, body)            Tony's kill for the live book: halt it, cancel its orders, close its positions
import { nyClock } from '../core/clock.js';
import { HALTED, flattenPaper } from './kill.js';
import { json } from './lab.js';
import { readBotState } from './state.js';
import { LIVE_CAPS, LIVE_LABEL, LIVE_WEEKLY_LOSS_PCT, liveBroker, liveConfigured, liveEnv } from './live.js';

export function weekOf(ms) {
  const { date } = nyClock(ms), d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export async function weeklyGuard(db, at, { book = LIVE_CAPS.book, pct = LIVE_WEEKLY_LOSS_PCT } = {}) {
  const st = await readBotState(db);
  if (!Number.isFinite(st.equity)) return null;
  const week = weekOf(at);
  await db.prepare('INSERT OR IGNORE INTO live_week (week, equity, at) VALUES (?, ?, ?)').bind(week, st.equity, at).run();
  const anchor = await db.prepare('SELECT equity, hit FROM live_week WHERE week = ?').bind(week).first();
  const pnl = st.equity - anchor.equity, limit = book * pct / 100;
  if (anchor.hit || pnl > -limit) return { week, pnl, hit: !!anchor.hit };
  const why = `${LIVE_LABEL}: this week's loss ($${Math.abs(pnl).toFixed(2)}) passed the weekly limit ($${limit.toFixed(2)}, ${pct}% of the book). Every strategy went back to paper; open positions keep their stops.`;
  await db.batch([
    db.prepare('UPDATE live_week SET hit = ? WHERE week = ? AND hit IS NULL').bind(at, week),
    db.prepare("UPDATE live_enroll SET status = 'demoted', why = ?, updated = ? WHERE status = 'live'").bind(why, at),
    db.prepare('INSERT OR IGNORE INTO bot_events (event_key, ts, day, kind, why) VALUES (?, ?, ?, ?, ?)').bind('live-weekly-' + week, at, nyClock(at).date, 'guard', why),
  ]);
  return { week, pnl, hit: true, demoted: true, why };
}

/** The live book's kill switch: the same latch and flatten as paper's (lib/kill.js), on the live book and account. */
export async function killLive(env, body, { now = Date.now(), broker = null } = {}) {
  if (body?.confirm !== true) return json({ ok: false, error: 'Confirm the ' + LIVE_LABEL + ' kill switch first' }, 400);
  if (!liveConfigured(env)) return json({ ok: false, error: LIVE_LABEL + ' is not set up' }, 409);
  const db = env.LIVE_DB;
  await db.batch([
    db.prepare('UPDATE bot_state SET halted = ?, kill_pending = 1 WHERE id = 1').bind(HALTED),
    db.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?, ?, ?, ?, ?)')
      .bind('kill-' + crypto.randomUUID(), now, nyClock(now).date, 'guard', HALTED + ' (' + LIVE_LABEL + ')'),
  ]);
  if (!broker && env.EXECUTION) return env.EXECUTION.getByName('live').liveLiquidate();
  return flattenPaper(liveEnv(env), { broker: broker || liveBroker(env) });
}

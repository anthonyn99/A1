// COPY of A1-Priv TradeHub/core/slots.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Snapshot identifiers and their due times in
// New York time, and the two questions asked about them: may this job run
// now (the scheduled runner), and which snapshot should exist by now (the
// page). Pure: every function takes the moment as an argument.
import { nyClock, nyMidnight, session } from './clock.js';
import { isTradingDay, addDays, nyseHolidays, nyseHalfDays } from './holidays.js';

// [name, minutes after New York midnight]. Every half hour of the session (2026-12-08): pre-market, then 10:00
// (open30) to 3:30 every 30 minutes (12:30 keeps its old name, midday), the close and the nightly. The worker keeps
// the same table (A1 workers2/quant-api/worker.js SLOT_MIN) and deletes a past day's intraday builds.
const HALF_HOURS = [600, 630, 660, 690, 720, 750, 780, 810, 840, 870, 900, 930];
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0');
const nameOf = (m) => (m === 600 ? 'open30' : m === 750 ? 'midday' : 'h' + hhmm(m));
export const SLOTS = [['premarket', 8 * 60 + 30], ...HALF_HOURS.map((m) => [nameOf(m), m]), ['close', 16 * 60 + 10], ['nightly', 20 * 60 + 30]];
export const SLOT_NAMES = SLOTS.map((s) => s[0]);
/** The builds inside the regular session: refreshed every half hour, kept only for their own day. */
export const INTRADAY = new Set(HALF_HOURS.map(nameOf));
const SCHEDULED = SLOTS.filter(([name]) => name !== 'nightly');
const minuteOf = (slot) => { const s = SLOTS.find((x) => x[0] === slot); return s ? s[1] : NaN; };
/** Does `slot` happen on `date`? An intraday build at or after a half day's 13:00 close does not. */
export function slotOn(slot, date) {
  return !INTRADAY.has(slot) || minuteOf(slot) < closeMinute(date);
}
/** A slot's name for people: 'pre-market', '10:30 AM ET', 'close', 'nightly'. */
export function slotText(slot) {
  if (slot === 'premarket') return 'pre-market';
  if (!INTRADAY.has(slot)) return slot;
  const m = minuteOf(slot), h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} ET`;
}
// GitHub's cron can start an hour or more late; a job still counts this long after its time.
export const RUN_WINDOW_MIN = 150;

// GitHub's scheduled runs started 4 to 8 hours late, or never, in the week of 2026-11-23 (gh run list), so the close
// snapshot, the paper runs and the ideas were "too late" every day. Their result stays right when built late (the day's
// bars are final), so they may run until the next trading day's premarket, stamped with the day they belong to.
export const LATE_OK = new Set(['close', 'nightly']);

/** The session at `ms` with the NYSE's holidays and half days known:
 *  clock.js's session() given this year's calendar from holidays.js. */
export function marketSession(ms) {
  const y = Number(nyClock(ms).date.slice(0, 4));
  return session(ms, { holidays: nyseHolidays(y), halfDays: nyseHalfDays(y) });
}

/** The regular session's close on `date`, in minutes after New York
 *  midnight: 13:00 on a half day, else 16:00. */
export function closeMinute(date) {
  return nyseHalfDays(Number(date.slice(0, 4))).has(date) ? 13 * 60 : 16 * 60;
}

/** The latest trading day on which `slot` was already due at `ms`, or null. */
export function lastDueDay(slot, ms) {
  const s = SLOTS.find((x) => x[0] === slot);
  if (!s) return null;
  let day = nyClock(ms).date;
  for (let back = 0; back < 12; back++, day = addDays(day, -1)) {
    if (isTradingDay(day) && slotOn(slot, day) && nyMidnight(day) + s[1] * 60_000 <= ms) return day;
  }
  return null;
}

/** When `slot` of New York day `day` is due, as ms; NaN for an unknown slot. */
export function slotTime(day, slot) {
  const s = SLOTS.find((x) => x[0] === slot);
  return s ? nyMidnight(day) + s[1] * 60_000 : NaN;
}

/** May job `slot` run at `ms`? → `{ run, day, reason }`. It runs on a trading
 *  day in New York, from its time until RUN_WINDOW_MIN minutes later; `reason`
 *  says why not ('unknown job', 'not a trading day', 'too early', 'too late'). */
export function jobGate(slot, ms) {
  const s = SLOTS.find((x) => x[0] === slot), c = nyClock(ms);
  if (!s) return { run: false, day: c.date, reason: 'unknown job' };
  if (!isTradingDay(c.date)) return { run: false, day: c.date, reason: 'not a trading day' };
  if (!slotOn(slot, c.date)) return { run: false, day: c.date, reason: 'after the close' };
  if (c.minutes < s[1]) return { run: false, day: c.date, reason: 'too early' };
  // An intraday build is stale once the next half hour's is due.
  if (c.minutes >= s[1] + (INTRADAY.has(slot) ? 30 : RUN_WINDOW_MIN)) return { run: false, day: c.date, reason: 'too late' };
  return { run: true, day: c.date, reason: '' };
}

/** The newest slot that is due at `ms` → `{ day, slot, at }`: today's latest
 *  slot whose time has come, else the last slot of the trading day before. */
export function latestSlot(ms) {
  const c = nyClock(ms);
  let day = c.date;
  for (let back = 0; back < 12; back++, day = addDays(day, -1)) {
    if (!isTradingDay(day)) continue;
    for (let i = SCHEDULED.length - 1; i >= 0; i--) {
      const [slot, minute] = SCHEDULED[i];
      if (!slotOn(slot, day)) continue;
      if (back > 0 || c.minutes >= minute) return { day, slot, at: slotTime(day, slot) };
    }
  }
  return null;
}

/** jobGate, forgiving lateness for the jobs in LATE_OK → `{ run, day, reason, late }`: past its window, a close or
 *  nightly job still runs for the last trading day it was due on, until that day's next trading day's premarket. */
export function lateGate(slot, ms) {
  const g = jobGate(slot, ms);
  if (g.run || !LATE_OK.has(slot)) return g;
  const day = lastDueDay(slot, ms);
  if (!day) return g;
  let next = addDays(day, 1);
  for (let i = 0; i < 12 && !isTradingDay(next); i++) next = addDays(next, 1);
  return ms < slotTime(next, 'premarket') ? { run: true, day, reason: '', late: true } : g;
}

/** Is a snapshot stamped (`day`, `slot`) at least as new as the slot due at
 *  `ms`? `graceMs` lets the runner finish before anyone else steps in: a slot
 *  that came due less than that long ago is not yet expected. */
export function isCurrent(snap, ms, graceMs = 0) {
  if (!snap || !snap.day || !snap.slot) return false;
  const have = slotTime(snap.day, snap.slot);
  if (!Number.isFinite(have)) return false;
  let want = latestSlot(ms);
  if (want && graceMs > 0 && ms - want.at < graceMs) want = latestSlot(want.at - 1);
  return !want || have >= want.at;
}

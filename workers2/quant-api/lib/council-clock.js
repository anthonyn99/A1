// When Tony's three scheduled reports are due, told to Orca's cloud council (A1 workers3/orca-council; A1-Priv
// docs/TradeHub/orca-cloud.md, OC2). This worker's cron already runs every minute, so no new one is spent: the rest of
// the minutes are only arithmetic. The council then leaves the report to the PC while the PC is on.
//   daily   6:00 AM Mountain on a trading day (TradeHub's launcher uses the PC's own clock)
//   movers  an hour after the New York close, on a trading day
//   weekly  Saturday 10:00 AM in New York
import { isTradingDay, nyseHalfDays } from './holidays.js';

const URL_ = 'https://orca-council.anthony-account-3.workers.dev/due';
const AGAIN = 3;   // told again for two more minutes: the first call may fail, and the council keeps one per day
const MIN = 60_000;
const parts = (t, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  .formatToParts(new Date(t)).map((p) => [p.type, p.value]));

/** What came due at minute `t` or the two before it → { what, day, at } or null. */
export function reportDue(t) {
  // Cheap first: every due time falls in the first minutes of an hour.
  if (Math.floor(t / MIN) % 60 >= AGAIN) return null;
  for (const what of ['daily', 'movers', 'weekly']) {
    const p = parts(t, what === 'daily' ? 'America/Denver' : 'America/New_York'), day = `${p.year}-${p.month}-${p.day}`;
    const at = Math.floor(t / MIN) * MIN - Number(p.minute) * MIN, hour = Number(p.hour);
    if (what === 'weekly' ? p.weekday === 'Sat' && hour === 10
      : what === 'daily' ? isTradingDay(day) && hour === 6
        : isTradingDay(day) && hour === (nyseHalfDays(Number(p.year)).has(day) ? 14 : 17)) return { what, day, at };
  }
  return null;
}

export async function tellCouncil(env, t) {
  const due = env.COUNCIL_SECRET ? reportDue(t) : null;
  if (!due) return null;
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + env.COUNCIL_SECRET, 'Content-Type': 'application/json' }, body: JSON.stringify(due), signal: AbortSignal.timeout(15_000) });
  return { ...due, status: r.status };
}

// When Tony's three scheduled reports are due, told to Orca's cloud council (A1 workers3/orca-council; A1-Priv
// docs/TradeHub/orca-cloud.md, OC2). This worker's cron already runs every minute, so no new one is spent: the rest of
// the minutes are only arithmetic. The council then leaves the report to the PC while the PC is on.
//   daily   6:00 AM Mountain on a trading day (TradeHub's launcher uses the PC's own clock)
//   movers  an hour after the New York close, on a trading day
//   weekly  Saturday 10:00 AM in New York
// and (OC5) when Helios's Claude jobs are, on the hour after the PC would have started them:
//   scout   New York: pre-market 9 AM, midday 1 PM (not on a half day), post-close 5 PM (half day 2 PM), Invest 6 PM on a
//           trading Wednesday and Saturday 11 AM
//   study   7 AM Mountain, every day
//   heal    five past every hour (OC6): the council looks whether the PC is away with a Helios issue waiting
import { isTradingDay, nyseHalfDays } from './holidays.js';

const URL_ = 'https://orca-council.anthony-account-3.workers.dev/due';
const AGAIN = 3;   // told again for two more minutes: the first call may fail, and the council keeps one per day
const MIN = 60_000;
const parts = (t, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  .formatToParts(new Date(t)).map((p) => [p.type, p.value]));

/** The Scout run due in New York's hour `hour`, or null. */
function scoutDue(weekday, hour, open, half) {
  if (!open) return weekday === 'Sat' && hour === 11 ? 'invest' : null;
  return hour === 9 ? 'premarket' : hour === 13 && !half ? 'midday' : hour === (half ? 14 : 17) ? 'postclose' : hour === 18 && weekday === 'Wed' ? 'invest' : null;
}
/** What came due at minute `t` or the two before it → [{ what, day, at, session? }]. */
export function allDue(t) {
  if (Math.floor(t / MIN) % 60 === 5) return [{ what: 'heal' }];
  // Cheap first: every due time falls in the first minutes of an hour.
  if (Math.floor(t / MIN) % 60 >= AGAIN) return [];
  const out = [];
  for (const what of ['daily', 'movers', 'weekly', 'scout', 'study']) {
    const p = parts(t, what === 'daily' || what === 'study' ? 'America/Denver' : 'America/New_York'), day = `${p.year}-${p.month}-${p.day}`;
    const at = Math.floor(t / MIN) * MIN - Number(p.minute) * MIN, hour = Number(p.hour);
    if (what === 'scout') {
      const session = scoutDue(p.weekday, hour, isTradingDay(day), nyseHalfDays(Number(p.year)).has(day));
      if (session) out.push({ what, day, at, session });
    } else if (what === 'study') { if (hour === 7) out.push({ what, day, at }); }
    else if (what === 'weekly' ? p.weekday === 'Sat' && hour === 10
      : what === 'daily' ? isTradingDay(day) && hour === 6
        : isTradingDay(day) && hour === (nyseHalfDays(Number(p.year)).has(day) ? 14 : 17)) out.push({ what, day, at });
  }
  return out;
}

export async function tellCouncil(env, t) {
  const due = env.COUNCIL_SECRET ? allDue(t) : [];
  if (!due.length) return null;
  return Promise.all(due.map((d) => tell(env, d)));
}
async function tell(env, due) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + env.COUNCIL_SECRET, 'Content-Type': 'application/json' }, body: JSON.stringify(due), signal: AbortSignal.timeout(15_000) });
  return { ...due, status: r.status };
}

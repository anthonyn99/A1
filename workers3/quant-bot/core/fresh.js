// COPY of A1-Priv TradeHub/core/fresh.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The one refresh broker's rules (Batch 16 HR4; docs/TradeHub/helios-refine-6.md). "Give me X no older than Y": whether a
// source is old, whether a refresh may start, and why not. Helios, Iris and the page all ask quant-bot's /refresh
// (A1 workers3/quant-bot/lib/fresh.js), which keeps the day's record and applies these rules in one place, so callers
// can never add up past a cap. Tony's PC (or the VM) does the work: tools/strat/fresh.mjs. Pure: the moment is an argument.
//
//   SOURCES[id]                          name, its daily cap, how old is too old, how long a refresh may run
//   oldAfter(id, now)                    the oldest time (ms) a copy may carry and still count as current
//   isOld(id, at, now)                   is a copy from `at` too old?
//   decide({ id, at, now, on, day })     → { state: fresh | running | start | refused, why }
import { nyClock, nyMidnight } from './clock.js';
import { isTradingDay, addDays } from './holidays.js';
import { latestSlot, closeMinute } from './slots.js';

const MIN = 60_000, HOUR = 60 * MIN;
/** `cap`: refreshes a day through the broker. `open`: minutes old that is too old in the session; `shut`: outside it
 *  (null = it has its own due times, see oldAfter). Market's 40 is its half-hour build and ten minutes for it to land. `lease`: minutes a refresh may take before it counts as lost.
 *  `gap`: minutes between two starts. `orca`: it asks Tony's chat accounts, so it runs only on his PC. */
export const SOURCES = Object.freeze({
  market: { name: 'Market', what: 'the snapshot behind every Market card, Days like today and Streaks', cap: 4, open: 40, shut: null, lease: 12, gap: 10 },
  scanner: { name: 'Scanner', what: 'the scan of the watchlist', cap: 6, open: 5, shut: null, lease: 10, gap: 5 },
  news: { name: 'News', what: 'the News build', cap: 2, open: 45, shut: 12 * 60, lease: 12, gap: 20 },
  calendar: { name: 'Catalysts', what: 'macro releases, earnings and events', cap: 2, open: 12 * 60, shut: 12 * 60, lease: 12, gap: 20 },
  daily: { name: 'Daily Report', what: 'Analysis, by several AIs on Orca', cap: 1, orca: true, lease: 45, gap: 60 },
  movers: { name: "Today's Movers", what: 'Analysis, by several AIs on Orca', cap: 1, orca: true, lease: 45, gap: 60 },
  weekly: { name: 'Next Week', what: 'Analysis, by several AIs on Orca', cap: 1, orca: true, lease: 45, gap: 60 },
});
export const SOURCE_IDS = Object.freeze(Object.keys(SOURCES));
/** An Orca report is missing only this long after it was due: its own launcher and its own retries come first. */
export const REPORT_GRACE = 90 * MIN;

/** In the regular session? */
export function inSession(now) {
  const { date, minutes } = nyClock(now);
  return isTradingDay(date) && minutes >= 9 * 60 + 30 && minutes < closeMinute(date);
}
const atMinute = (day, m) => nyMidnight(day) + m * MIN;
/** The newest trading day whose minute `m(day)` has passed at `now`. */
function lastDay(now, m) {
  let day = nyClock(now).date;
  for (let i = 0; i < 12; i++, day = addDays(day, -1)) if (isTradingDay(day) && atMinute(day, m(day)) <= now) return day;
  return null;
}
/** When the newest Orca report of `id` came due (ms): the Daily Report at 8:00 AM New York (6:00 in Denver) on a trading
 *  day, Movers an hour after the close, Next Week on Saturday at 10:00 AM. */
export function reportDue(id, now) {
  if (id === 'daily') { const d = lastDay(now, () => 8 * 60); return d && atMinute(d, 8 * 60); }
  if (id === 'movers') { const m = (d) => closeMinute(d) + 60, d = lastDay(now, m); return d && atMinute(d, m(d)); }
  let day = nyClock(now).date;
  for (let i = 0; i < 8; i++, day = addDays(day, -1)) if (new Date(day + 'T12:00:00Z').getUTCDay() === 6 && atMinute(day, 600) <= now) return atMinute(day, 600);
  return null;
}

/** The oldest time a copy of `id` may carry at `now` and still be current. */
export function oldAfter(id, now) {
  const s = SOURCES[id];
  if (!s) return now;
  if (s.orca) return reportDue(id, now) ?? 0;
  // Before the session's first Market build lands (10:00 and ten minutes) the pre-market one is current.
  if (inSession(now) && !(id === 'market' && nyClock(now).minutes < 10 * 60 + 10)) return now - s.open * MIN;
  if (s.shut != null) return now - s.shut * MIN;
  // Market and Scanner outside the session: nothing moves, so the copy of the newest scheduled build is current.
  const slot = latestSlot(now - 10 * MIN);   // ten minutes for a build just due to land
  if (id === 'market') return slot ? slot.at : 0;
  const d = lastDay(now, closeMinute);   // the scan: its last run of the session
  return d ? atMinute(d, closeMinute(d)) - 10 * MIN : 0;
}
/** Is a copy of source `id` from `at` too old to trade on at `now`? */
export const isOld = (id, at, now) => !(Number(at) > 0) || Number(at) < oldAfter(id, now);

const ago = (ms) => { const m = Math.max(1, Math.round(ms / MIN)); return m < 60 ? m + ' min' : Math.round(m / 60) + ' h'; };
/** May a refresh of `id` start? `day`: today's refreshes of it, [{ state, asked, started, ended, ok }]. `at`: the copy's time
 *  (null when the caller does not know it). `force`: Tony asked for it by name, so a current copy is refreshed too (never an
 *  Orca report, and never past the cap). */
export function decide({ id, at = null, now, on = true, day = [], force = false }) {
  const s = SOURCES[id];
  if (!s) return { state: 'refused', why: 'there is no source called ' + id };
  const live = day.find((r) => (r.state === 'queued' || r.state === 'running') && now - (r.started || r.asked) < s.lease * MIN);
  if (live) return { state: 'running', why: `a refresh asked ${ago(now - live.asked)} ago is still going`, id: live.id };
  if (at != null && !isOld(id, at, now) && !(force && !s.orca)) return { state: 'fresh', why: `the copy is ${ago(now - at)} old, new enough` };
  if (!on) return { state: 'refused', why: 'refreshing is switched off in Helios settings' };
  if (s.orca) {
    const due = reportDue(id, now);
    if (id === 'daily' && !isTradingDay(nyClock(now).date)) return { state: 'refused', why: 'the Daily Report runs on trading days only' };
    if (due && now - due < REPORT_GRACE) return { state: 'refused', why: 'it is due now and starts by itself' };
  }
  if (day.length >= s.cap) return { state: 'refused', why: `today's ${s.cap === 1 ? 'one refresh is' : s.cap + ' refreshes are'} used` };
  const last = day.reduce((m, r) => Math.max(m, r.started || r.asked || 0), 0);
  if (last && now - last < s.gap * MIN) return { state: 'refused', why: `it was refreshed ${ago(now - last)} ago; the next can start ${s.gap} minutes after that` };
  return { state: 'start', why: at == null ? 'no copy to go by' : `the copy is ${ago(now - at)} old` };
}

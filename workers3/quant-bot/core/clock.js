// COPY of A1-Priv TradeHub/core/clock.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Market time. The exchange keeps New York time whatever zone the screen
// shows, so sessions are worked out there and only display converts.
// Pure: every function takes the moment as an argument.
import { nyseHolidays, nyseHalfDays, isTradingDay, addDays } from './holidays.js';

const NY = 'America/New_York';
const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: NY, hourCycle: 'h23', weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

// New York's offset from UTC is always a whole number of hours, so the date,
// weekday and hour are the same for a whole UTC hour: worked out once per hour
// (the formatter is slow, and backtests ask for millions of bars).
const HOUR = 3_600_000, byHour = new Map();
/** New York's wall clock at `ms`: { date:'YYYY-MM-DD', dow:0-6 (Sun=0), minutes } */
export function nyClock(ms) {
  const hr = Math.floor(ms / HOUR);
  let c = byHour.get(hr);
  if (!c) {
    const p = Object.fromEntries(partsFmt.formatToParts(new Date(hr * HOUR)).map((x) => [x.type, x.value]));
    c = { date: `${p.year}-${p.month}-${p.day}`, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) };
    if (byHour.size > 400_000) byHour.clear();
    byHour.set(hr, c);
  }
  return { date: c.date, dow: c.dow, minutes: c.minutes + Math.floor((ms - hr * HOUR) / 60_000) };
}

export const PRE_OPEN = 4 * 60, OPEN = 9 * 60 + 30, CLOSE = 16 * 60, POST_CLOSE = 20 * 60;
export const HALF_CLOSE = 13 * 60, HALF_POST_CLOSE = 17 * 60;
/** The 23-hour market (from Sunday 2026-12-06, 21:00 New York; Batch 5 D2, quant-desk.md): Nasdaq, NYSE Arca,
 *  Cboe EDGX, MEMX and 24X trade an overnight session 21:00-04:00 on the nights before a trading day (Sunday to
 *  Thursday), after the 20:00-21:00 break. Overnight takes limit orders only (no stops, no market orders). */
export const OVERNIGHT_OPEN = 21 * 60, OVERNIGHT_START = '2026-12-06';
/** The trading day changes at 20:00 New York: a trade from 20:00 on belongs to the next day's session. */
export const TRADE_DAY_ROLL = 20 * 60;

const tradingOn = (date, holidays) => {
  const [y, m, d] = date.split('-').map(Number), w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w !== 0 && w !== 6 && !(holidays ? holidays.has(date) : nyseHolidays(y).has(date));
};

/** 'pre' | 'regular' | 'post' | 'closed' for US stocks at `ms`, and 'overnight' when `overnight: true` is passed
 *  (21:00-04:00 leading into a trading day, from 2026-12-06). Callers that do not ask for it see the overnight
 *  hours as 'closed', exactly as before, so a poll or a job never wakes up all night by accident (rule 22).
 *  `holidays`: a Set of 'YYYY-MM-DD' full closures; `halfDays`: a Set of dates
 *  that close at 13:00, with after hours ending at 17:00 (both come from the
 *  Catalysts calendar). */
export function session(ms, { holidays, halfDays, overnight = false } = {}) {
  const c = nyClock(ms);
  if (overnight) {
    // Before 04:00 the night belongs to today's session; from 21:00 on, to tomorrow's.
    if (c.minutes < PRE_OPEN && c.date > OVERNIGHT_START && tradingOn(c.date, holidays)) return 'overnight';
    if (c.minutes >= OVERNIGHT_OPEN && c.date >= OVERNIGHT_START && tradingOn(addDays(c.date, 1), holidays)) return 'overnight';
  }
  if (c.dow === 0 || c.dow === 6) return 'closed';
  if (holidays && holidays.has(c.date)) return 'closed';
  const half = !!(halfDays && halfDays.has(c.date)), close = half ? HALF_CLOSE : CLOSE;
  if (c.minutes < PRE_OPEN || c.minutes >= (half ? HALF_POST_CLOSE : POST_CLOSE)) return 'closed';
  if (c.minutes < OPEN) return 'pre';
  if (c.minutes < close) return 'regular';
  return 'post';
}

/** The session at `ms` with the NYSE calendar, overnight included: what a screen shows. */
export function marketSession(ms) {
  const y = Number(nyClock(ms).date.slice(0, 4));
  const holidays = new Set([...nyseHolidays(y), ...nyseHolidays(y + 1)]);
  return session(ms, { holidays, halfDays: nyseHalfDays(y), overnight: true });
}

/** The trade date of a moment ('YYYY-MM-DD'): the industry's 20:00-to-20:00 day, named for the trading day it
 *  leads into (a Monday 22:00 trade is dated Tuesday and settles Wednesday; a Sunday 21:00 trade is Monday's; the
 *  night before a holiday leads into the next trading day). From 2026-12-06 on; before that the calendar date. */
export function tradeDate(ms) {
  const c = nyClock(ms);
  if (!(c.minutes >= TRADE_DAY_ROLL && c.date >= OVERNIGHT_START)) return c.date;
  let d = addDays(c.date, 1);
  for (let i = 0; i < 10 && !tradingOn(d); i++) d = addDays(d, 1);
  return d;
}

/** What a session takes (exchange rules for the 23-hour market): regular takes every order type; pre and post
 *  take limit orders only (extended hours); overnight takes limit orders only and no stop of any kind; closed none. */
export function sessionOrders(sess) {
  if (sess === 'regular') return { market: true, limit: true, stop: true, trailing: true, extended: false };
  if (sess === 'pre' || sess === 'post' || sess === 'overnight') return { market: false, limit: true, stop: false, trailing: false, extended: true };
  return { market: false, limit: false, stop: false, trailing: false, extended: false };
}

/** 00:00 in New York on `date` ('YYYY-MM-DD'), as ms. At 05:00 UTC New York
 *  reads 00:00 (standard time) or 01:00 (daylight time), including on the two
 *  days the clocks change, which both switch later than that. */
export function nyMidnight(date) {
  const [y, m, d] = date.split('-').map(Number);
  const at5 = Date.UTC(y, m - 1, d, 5);
  return at5 - (nyClock(at5).minutes >= 60 ? 3_600_000 : 0);
}
/** New York days for a run of bar times (oldest first): `day[i]` numbers the
 *  date bar `i` falls on (0, 1, 2, ... into `dates`), `minute[i]` is its
 *  minute of that day. One calendar lookup per day, not per bar. */
export function nyDays(times) {
  const day = new Int32Array(times.length), minute = new Int16Array(times.length), dates = [];
  let start = -Infinity, cur = '', shift = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    // A New York day is at least 23 hours long, so inside that the date cannot have changed.
    if (!(t >= start && t < start + 23 * 3_600_000)) {
      const c = nyClock(t);
      if (c.date !== cur) {
        cur = c.date; dates.push(cur); start = nyMidnight(cur);
        // The two days the clocks change: after 02:00 the wall clock is an hour off the hours gone by.
        shift = nyClock(start + 12 * 3_600_000).minutes - 720;
      }
    }
    day[i] = dates.length - 1;
    const gone = Math.round((t - start) / 60_000);
    minute[i] = shift && gone >= (shift > 0 ? 120 : 180) ? gone + shift : gone;
  }
  return { day, minute, dates };
}
/** The New York month holding `ms`: 'YYYY-MM'. */
export const nyMonth = (ms) => nyClock(ms).date.slice(0, 7);
/** Where New York month 'YYYY-MM' begins and the next one begins: [start, end). */
export function nyMonthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return [nyMidnight(month + '-01'), nyMidnight(next + '-01')];
}

/** A price poll's pace outside the session (2026-11-19: polling every 5 s all
 *  night from a TradeHub left on screen used up account 2's 100,000 free
 *  Worker requests a day, and every worker there, the Daily Reminder's too,
 *  answered 1027 until midnight UTC). */
export const QUIET_POLL_MS = 300_000;
/** How long a price poll waits at `ms`: `active` while US stocks trade
 *  (04:00 to 20:00 New York on a trading day, 17:00 on a half day), else `quiet`. */
export function pollMs(ms, active, quiet = QUIET_POLL_MS) {
  const y = Number(nyClock(ms).date.slice(0, 4));
  return session(ms, { holidays: nyseHolidays(y), halfDays: nyseHalfDays(y) }) === 'closed' ? quiet : active;
}

/** A daily bar's New York date (daily bars are stamped New York midnight; +12 h reads the day safely). */
export const barDayOf = (t) => nyClock(t + 12 * 3_600_000).date;
/** The last bars barHole reads by default (60 for the 60-day move, plus room). */
export const HOLE_SPAN = 70;
/** An NYSE trading day missing between two of the last `span` bars → that day, else null. Tony's SNDK,
 *  2026-11-30: Nov 20-27 were missing from its daily bars after the split, so Nov 19 sat next to Nov 30 and
 *  the Streaks card showed 7 down (−26.5%) for a stock up two days running (+22%). */
export function barHole(bars, span = HOLE_SPAN) {
  if (!bars) return null;
  for (let i = Math.max(1, bars.length - span); i < bars.length; i++) {
    const b = barDayOf(bars[i].t);
    for (let d = addDays(barDayOf(bars[i - 1].t), 1), k = 0; d < b && k < 400; d = addDays(d, 1), k++) if (isTradingDay(d)) return d;
  }
  return null;
}

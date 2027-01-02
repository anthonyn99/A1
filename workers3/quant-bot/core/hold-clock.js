// COPY of A1-Priv TradeHub/core/hold-clock.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// How long an intraday hold lasts, in market time (Tony 2027-01-02: "switch", on day trade time limits). Pure.
//
// An exit rule says { bars: 6 } on 5-minute bars: 30 minutes. The bot used to COUNT bars, and a quiet stock has no bar for
// a minute nobody traded, so a 30-minute limit could last an hour or more, and a stock with no fresh bar was not looked
// at all. Now one clock keeps the limit everywhere: the bot on paper and in Live (core/live-signal.js exitReason), the
// backtest, the Gate, the retest and the shadow records (core/simulate.js), and what the page says (core/expiry.js).
//
// The clock is the session's own grid: 9:30 to the close (1:00 PM on a half day), cut into bars of the strategy's timeframe,
// whether or not anyone traded in them. Nights, weekends and holidays do not count; a trading halt does (the sale waits for
// the first price after it). On a stock that trades all the time the result is the bar count, exactly as before. Daily and
// weekly holds still count sessions and weeks.
import { nyClock, nyMidnight, OPEN, CLOSE, HALF_CLOSE } from './clock.js';
import { addDays, isTradingDay, nyseHalfDays } from './holidays.js';
import { TF_MIN, isIntraday } from './timeframes.js';

const MIN = 60_000, halves = new Map();
/** The minute the session of `day` closes (New York). */
export function closeMinute(day) {
  const y = Number(day.slice(0, 4));
  if (!halves.has(y)) halves.set(y, nyseHalfDays(y));
  return halves.get(y).has(day) ? HALF_CLOSE : CLOSE;
}
/** The trading day after `day`. */
export const nextSession = (day) => { do day = addDays(day, 1); while (!isTradingDay(day)); return day; };

/** When an intraday hold of `bars` bars from `opened` is up (ms), or null (not intraday, no limit). A fill part of the way
 *  into a bar's time ends as far into its last one, so 6 bars of 5 minutes are 30 minutes from the fill itself.
 *  `first` = the minute the day's first bar starts (Alpaca's hourly bars sit on the clock hour); `strict` = null when
 *  `opened` is not inside a regular session, instead of starting at the next one. */
export function holdEnd(tf, bars, opened, { first = tf === '1h' ? 600 : OPEN, strict = false } = {}) {
  if (!isIntraday(tf) || !Number.isInteger(bars) || bars < 1 || !Number.isFinite(opened)) return null;
  const w = TF_MIN[tf], date = nyClock(opened).date;
  let day = isTradingDay(date) ? date : nextSession(date), close = closeMinute(day), at = day === date ? (opened - nyMidnight(day)) / MIN : 0;
  if (strict && (day !== date || at < OPEN || at >= close)) return null;
  if (at >= close) { day = nextSession(day); close = closeMinute(day); at = 0; }
  at = Math.max(at, first);
  const start = (k) => first + k * w, len = (k) => Math.min(start(k + 1), close) - start(k);
  let n = Math.ceil((close - first) / w), slot = Math.floor((at - first) / w);
  const part = (at - start(slot)) / len(slot), whole = part < 1e-9;   // on a bar's edge: the end of the last bar, not the start of the next one
  slot += whole ? bars - 1 : bars;
  while (slot >= n) { slot -= n; day = nextSession(day); close = closeMinute(day); n = Math.ceil((close - first) / w); }
  return Math.round(nyMidnight(day) + (start(slot) + len(slot) * (whole ? 1 : part)) * MIN);
}

/** When the bot sells a position whose limit is up at `end`: its first look at or after it (once a minute, from a minute
 *  after the open until the close). */
export function firstLook(end) {
  if (end == null) return null;
  const at = Math.ceil(end / MIN) * MIN, { date, minutes } = nyClock(at);
  if (isTradingDay(date) && minutes < closeMinute(date)) return minutes > OPEN ? at : nyMidnight(date) + (OPEN + 1) * MIN;
  return nyMidnight(nextSession(date)) + (OPEN + 1) * MIN;
}

const timeOf = (spec) => ((spec && spec.exit && spec.exit.any) || []).find((x) => x && x.bars != null && x.ind == null && x.setup == null) || null;
const regularOnly = (spec) => !Array.isArray(spec.sessions) || spec.sessions.every((s) => s === 'regular');

/** Does the clock keep this spec's time limit? Not a daily or weekly one, nor one that trades outside regular hours. */
export const clockHeld = (spec) => !!(timeOf(spec) && isIntraday(spec.timeframe) && regularOnly(spec));

/** Is an intraday position's time limit up? (`position.opened` = its fill, ms.) */
export function holdOver(position, spec, now) {
  const end = clockHeld(spec) ? holdEnd(spec.timeframe, timeOf(spec).bars, position.opened) : null;
  return end != null && now >= end;
}

const num = (x) => String(Math.round(x * 10) / 10);
/** An intraday limit in words: "30 minutes", "4 hours"; null for a daily or weekly one. */
export function holdText(tf, bars) {
  if (!isIntraday(tf) || !(bars > 0)) return null;
  const m = bars * TF_MIN[tf];
  return m < 60 || (m < 120 && m % 60) ? m + ` minute${m === 1 ? '' : 's'}` : num(m / 60) + ` hour${m === 60 ? '' : 's'}`;
}
/** Why the bot sells then. */
export const holdWhy = (spec) => 'Maximum hold of ' + holdText(spec.timeframe, timeOf(spec).bars) + ' reached';

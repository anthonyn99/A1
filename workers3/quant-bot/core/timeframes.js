// COPY of A1-Priv TradeHub/core/timeframes.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: every timeframe (Batch 5 D6, docs/TradeHub/quant-desk.md). Pure.
//
// Ten timeframes. Six come straight from the data feeds (1m, 5m, 15m, 30m, 1h, 1d); the rest are BUILT here from a base,
// the same way on the PC and in the bot, so a backtest and the bot never see differently cut bars:
//   2m ← 1m;  2h, 4h ← 30m (anchored at the 09:30 open, so 4h = 09:30-13:30 and 13:30-16:00);  1w ← 1d (Monday weeks).
// (2h and 4h come from 30m, not 5m: a sixth of the bars to fetch, parse and bucket, inside the bot's 10 ms of CPU, and
// the PC keeps two years of 30m where it keeps 60 days of 5m.)
// Intraday buckets restart each New York day and never span two days; extended-hours bars bucket on the same grid.
//
// A higher timeframe read from a lower one (`tf` on a rule reference) sees only its last CLOSED bar (alignClosed): an
// intraday bar counts once its end is at or before the end of the bar being evaluated; a daily bar only from the next
// trade date (the 20:00 roll), a weekly bar only from the next week, so nothing peeks.
import { nyClock, OPEN, CLOSE, HALF_CLOSE, tradeDate, barDayOf, session } from './clock.js';
import { nyseHalfDays, nyseHolidays } from './holidays.js';
import { mondayOf, toWeekly } from './weekly.js';

export const TF_MIN = Object.freeze({ '1m': 1, '2m': 2, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '1d': 1440, '1w': 10080 });
export const ALL_TFS = Object.freeze(Object.keys(TF_MIN));
/** Where each timeframe's bars come from: itself (a feed) or the base it is built from. */
export const BASE_OF = Object.freeze({ '1m': '1m', '2m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '2h': '30m', '4h': '30m', '1d': '1d', '1w': '1d' });
/** Is `tf` an intraday timeframe (1m to 4h)? */
export const isIntraday = (tf) => TF_MIN[tf] != null && TF_MIN[tf] < 1440;
export const TF_WORDS = Object.freeze({ '1m': '1-minute bars', '2m': '2-minute bars', '5m': '5-minute bars', '15m': '15-minute bars', '30m': '30-minute bars',
  '1h': 'hourly bars', '2h': '2-hour bars', '4h': '4-hour bars', '1d': 'daily bars', '1w': 'weekly bars' });
/** Is `hi` a strictly higher timeframe than `lo`? */
export const higherTf = (hi, lo) => TF_MIN[hi] != null && TF_MIN[lo] != null && TF_MIN[hi] > TF_MIN[lo];

/** The daily bars a spec's longest daily or weekly indicator reaches back (a 200-week average: 1,000), to load enough history. */
export function longestDays(spec) {
  let most = 0;
  const walk = (x, tf) => {
    if (!x || typeof x !== 'object') return;
    const t = x.tf || tf, per = t === '1w' ? 5 : t === '1d' ? 1 : 0;
    if (x.ind && Array.isArray(x.args)) for (const a of x.args) if (Number(a) > 0) most = Math.max(most, a * per);
    for (const y of Object.values(x)) walk(y, t);
  };
  if (spec) { walk(spec.entry, spec.timeframe); walk(spec.exit, spec.timeframe); }
  return most;
}

/** Finer bars (oldest first) → bars of `tf`: intraday buckets on the 09:30 grid, Monday weeks for 1w (daily bars are
 *  returned as they are). A built bar: first open, highest high, lowest low, last close, summed volume, stamped at its
 *  bucket's start. */
export function aggregate(bars, tf) {
  if (!TF_MIN[tf] || !bars || !bars.length || tf === '1d') return bars || [];
  if (tf === '1w') return toWeekly(bars);
  const w = TF_MIN[tf], out = [];
  let key = null, cur = null;
  for (const b of bars) {
    const { date, minutes } = nyClock(b.t), slot = Math.floor((minutes - OPEN) / w), k = date + ':' + slot;
    if (k !== key) {
      if (cur) out.push(cur);
      key = k;
      cur = { t: b.t - ((minutes - OPEN) - slot * w) * 60_000, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 };
    } else { if (b.h > cur.h) cur.h = b.h; if (b.l < cur.l) cur.l = b.l; cur.c = b.c; cur.v += b.v || 0; }
  }
  if (cur) out.push(cur);
  return out;
}

const halfDays = new Map();
/** Regular-session bars only (09:30 to the close, 13:00 on a half day): what a built timeframe is cut from on the PC, as
 *  the bot (Alpaca IEX, regular hours) cuts it, so the two never see different 2h or 4h bars. */
export function regularOnly(bars) {
  return (bars || []).filter((b) => {
    const { date, minutes } = nyClock(b.t), y = Number(date.slice(0, 4));
    if (minutes < OPEN) return false;
    if (!halfDays.has(y)) halfDays.set(y, nyseHalfDays(y));
    return minutes < (halfDays.get(y).has(date) ? HALF_CLOSE : CLOSE);
  });
}

const sessYears = new Map();
/** The session each bar starts in: 'pre' | 'regular' | 'post' | 'overnight' | 'closed' (clock.js session, NYSE calendar). */
export function barSessions(bars) {
  return (bars || []).map((b) => {
    const y = Number(nyClock(b.t).date.slice(0, 4));
    if (!sessYears.has(y)) sessYears.set(y, { holidays: new Set([...nyseHolidays(y), ...nyseHolidays(y + 1)]), halfDays: nyseHalfDays(y), overnight: true });
    return session(b.t, sessYears.get(y));
  });
}

/** The bars inside a strategy's `sessions` (Batch 5 D8): regular hours alone for a regular spec, exactly as the bot sees
 *  them (Alpaca IEX); pre, post or overnight bars too only for a spec that names them. */
export function sessionCut(bars, sessions = ['regular']) {
  if (!sessions || (sessions.length === 1 && sessions[0] === 'regular')) return regularOnly(bars);
  const want = new Set(sessions), s = barSessions(bars);
  return (bars || []).filter((_, i) => want.has(s[i]));
}

/** For each bar time in `t` (timeframe `tf`) → the index in `hiT` (timeframe `hiTf`) of the last CLOSED higher bar, or
 *  -1. An intraday higher timeframe on a daily strategy is never closed here (checkRef refuses it anyway). */
export function alignClosed(t, tf, hiT, hiTf) {
  const out = new Int32Array(t.length).fill(-1);
  if (!hiT || !hiT.length) return out;
  const intraLo = isIntraday(tf);
  if (isIntraday(hiTf)) {
    if (!intraLo) return out;
    const span = TF_MIN[tf] * 60_000, hiSpan = TF_MIN[hiTf] * 60_000;
    for (let i = 0, j = -1; i < t.length; i++) {
      while (j + 1 < hiT.length && hiT[j + 1] + hiSpan <= t[i] + span) j++;
      out[i] = j;
    }
    return out;
  }
  const keyLo = hiTf === '1d' ? (x) => (intraLo ? tradeDate(x) : barDayOf(x)) : mondayOf;
  const keyHi = hiTf === '1d' ? barDayOf : mondayOf;
  for (let i = 0, j = -1; i < t.length; i++) {
    const now = keyLo(t[i]);
    while (j + 1 < hiT.length && keyHi(hiT[j + 1]) < now) j++;
    out[i] = j;
  }
  return out;
}

/** Another bar list lined up by exact time (the leader on the same timeframe): its index at each time, -1 where it has
 *  no bar then (a missing bar is no signal). */
export function alignSame(t, otherT) {
  const at = new Map();
  for (let i = 0; i < otherT.length; i++) at.set(otherT[i], i);
  return Int32Array.from(t, (x) => (at.has(x) ? at.get(x) : -1));
}

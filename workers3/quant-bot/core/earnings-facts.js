// COPY of A1-Priv TradeHub/core/earnings-facts.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// What a strategy may know about a stock's earnings on each bar (Batch 22 HE3, docs/TradeHub/helios-evidence.md). Pure; the
// backtest, the shadow run, the decision check, the page and the bot all read this one file.
//
//   reports  [{ day: 'YYYY-MM-DD', time: 'bmo' | 'amc' | null, eps, est }] (quant-api /earnings), or plain days
//
// The one rule: a report counts only from the CLOSE of the session by which it was surely public. Before the open = that
// session. After the close, or at an unknown time (nearly all of them) = the session after it. With an unknown time the
// session that reacted is one of two, so the gap is the larger of the two opens, read once both are past.
import { nyClock } from './clock.js';
import { addDays, isTradingDay } from './holidays.js';

/** Past this many sessions the last report says nothing any more (a missing report would otherwise look like a very old one). */
export const KNOWN_FOR = 90;
/** A report date is only surely announced a few weeks ahead: farther ones all read as this many sessions. */
export const SCHEDULE_DAYS = 20;
/** The EPS surprise is a share of the expected figure; near zero that share means nothing, so it is held to these. */
export const EST_FLOOR = 0.05, SURPRISE_CAP = 2;
export const EARNINGS_INDS = ['daysToEarnings', 'daysSinceEarnings', 'earningsSurprise', 'earningsGap'];
/** Reports read longer ago than this may miss a newer one, so the bot, the shadow and the backtest all leave them out. */
export const REPORTS_FRESH_MS = 5 * 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const fin = Number.isFinite;

/** Does this strategy read earnings (its entry or exit rules)? Only then is any earnings data loaded for it. */
export const usesEarnings = (spec) => { const j = JSON.stringify([spec && spec.entry, spec && spec.exit]); return j.includes('"earnings-drift"') || EARNINGS_INDS.some((x) => j.includes('"' + x + '"')); };

/** Rows or plain days (a list or a Set) → clean rows, oldest first, one a day. */
export function reportsOf(list) {
  const by = new Map();
  for (const x of list || []) {
    const r = typeof x === 'string' ? { day: x } : x;
    if (!r || !DAY.test(r.day || '')) continue;
    const old = by.get(r.day) || { day: r.day, time: null, eps: null, est: null };   // the same day twice (a calendar's day, then the report): what is known of each
    by.set(r.day, { day: r.day, time: old.time || (r.time === 'bmo' || r.time === 'amc' ? r.time : null), eps: old.eps ?? (fin(r.eps) ? r.eps : null), est: old.est ?? (fin(r.est) ? r.est : null) });
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

const onOrAfter = (d) => { let x = d; while (!isTradingDay(x)) x = addDays(x, 1); return x; };
const after = (d) => onOrAfter(addDays(d, 1));

/** The sessions whose open may be the reaction to this report; the last one is the session it is surely known by. */
export function reactionDays(r) {
  if (r.time === 'bmo') return [onOrAfter(r.day)];
  if (r.time === 'amc') return [after(r.day)];
  const first = onOrAfter(r.day);
  return first === r.day ? [first, after(first)] : [first];   // reported on a closed day: the next open is the reaction
}
/** The session by whose close this report was surely public. */
export const knownBy = (r) => reactionDays(r).at(-1);

/** (actual - expected) / |expected|, or null. */
export function surpriseOf(r) {
  if (!r || !fin(r.eps) || !fin(r.est)) return null;
  return Math.max(-SURPRISE_CAP, Math.min(SURPRISE_CAP, (r.eps - r.est) / Math.max(EST_FLOOR, Math.abs(r.est))));
}

/** Reports (rows, days, a Set) → the days as the earnings-drift detector reads them: `gapOn(day)` = could that session's
 *  open be a reaction? `rows` = the reports. null stays null; one already made comes back as it is. */
export function gapDays(list) {
  if (!list || list.gapOn) return list || null;
  const reports = reportsOf(list), days = new Set(reports.map((r) => r.day)), hit = new Set(reports.flatMap(reactionDays));
  days.gapOn = (d) => hit.has(d); days.rows = reports;
  return days;
}

/** The New York day of a daily bar. */
export const dailyDate = (t) => nyClock(t + 12 * 3_600_000).date;

/**
 * Per daily bar, as of its close → { since, surprise, gap } (null = nothing known).
 *   since     sessions since the report was surely known (0 = this bar is the first close that knew it)
 *   surprise  surpriseOf the report;  gap = the reacting session's open over the close before it, less 1
 */
export function earningsSeries(bars, reports) {
  const n = bars.length, since = new Array(n).fill(null), surprise = new Array(n).fill(null), gap = new Array(n).fill(null);
  if (!n || !reports || !reports.length) return { since, surprise, gap };
  const dates = bars.map((b) => dailyDate(b.t)), at = new Map(dates.map((d, i) => [d, i]));
  const facts = reports.map((r) => {
    const days = reactionDays(r), gaps = days.map((d) => { const i = at.get(d); return i > 0 && bars[i - 1].c > 0 ? bars[i].o / bars[i - 1].c - 1 : null; });
    return { known: days.at(-1), surprise: surpriseOf(r), gap: gaps.every(fin) ? gaps.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)) : null };
  }).sort((a, b) => (a.known < b.known ? -1 : a.known > b.known ? 1 : 0));
  let k = -1, count = 0, prev = null;
  for (let i = 0; i < n; i++) {
    const d = dates[i];
    let from = prev;
    while (k + 1 < facts.length && facts[k + 1].known <= d) { k++; count = 0; from = facts[k].known; }
    if (k >= 0) {
      for (let x = from; x < d && count <= KNOWN_FOR;) { x = addDays(x, 1); if (x <= d && isTradingDay(x)) count++; }
      if (count <= KNOWN_FOR) { since[i] = count; surprise[i] = facts[k].surprise; gap[i] = facts[k].gap; }
    }
    prev = d;
  }
  return { since, surprise, gap };
}

/** Sessions from `day` to the next report (0 on its day), at most SCHEDULE_DAYS; null when none is known. */
export function sessionsTo(days, day) {
  const next = days.find((x) => x >= day);
  if (!next) return null;
  let n = 0;
  for (let x = addDays(day, 1); x <= next && n < SCHEDULE_DAYS; x = addDays(x, 1)) if (isTradingDay(x)) n++;
  return n;
}

/** The earnings blackout as the bot keeps it (quant-bot lib/context.js earningsGuard): a report on `day` or the session after. */
export const reportSoon = (reports, day) => { const next = after(day); return (reports || []).some((r) => r.day === day || r.day === next); };

// What core/strategy-rules.js reads, from its series context S.
/** Reports as the rules read them: `reports` (rows) and `earnings` (the days, with gapOn for the drift setup). */
export function earningsOf(list) {
  const earnings = gapDays(list);
  return { earnings, reports: earnings && earnings.rows };
}

/** Trading days from each bar's day to the next earnings report (0 on the day; null when none is known). */
export function daysToEarnings(S) {
  const out = new Array(S.bars.length).fill(null);
  if (!S.reports || !S.reports.length) return out;
  const dates = S.reports.map((r) => r.day), memo = new Map(), daily = S.tf === '1d' || S.tf === '1w';
  for (let i = 0; i < S.bars.length; i++) {
    const d = daily ? dailyDate(S.t[i]) : nyClock(S.t[i]).date;
    if (!memo.has(d)) memo.set(d, sessionsTo(dates, d));
    out[i] = memo.get(d);
  }
  return out;
}

/** The last report's `since`, `surprise` or `gap` on each bar: as of its close on daily bars, as of the close of the
 *  session before on intraday bars (from the stock's daily bars; null without them). */
export function earningsFact(S, k) {
  if (!S.cache.has('earnfacts')) {
    const base = S.tf === '1d' ? S.bars : S.tf === '1w' ? null : S.daily;
    const f = S.reports && base && base.length ? earningsSeries(base, S.reports) : null;
    let at = null;
    if (f && S.tf !== '1d') {
      const dates = base.map((b) => dailyDate(b.t));
      let j = -1, day = '';
      at = S.t.map((t) => { const d = nyClock(t).date; if (d !== day) { day = d; while (j + 1 < dates.length && dates[j + 1] < d) j++; } return j; });
    }
    S.cache.set('earnfacts', { f, at });
  }
  const { f, at } = S.cache.get('earnfacts');
  if (!f) return new Array(S.bars.length).fill(null);
  return at ? at.map((j) => (j >= 0 ? f[k][j] : null)) : f[k];
}

/** What the bot is sent for a stock: its last three reports up to `today`, small ([day, time, eps, est]). */
export const packReports = (list, today) => reportsOf(list).filter((r) => r.day <= today).slice(-3).map((r) => [r.day, r.time, r.eps, r.est]);
/** packReports' rows back as reports. */
export const unpackReports = (rows) => (Array.isArray(rows) ? rows : []).map(([day, time, eps, est]) => ({ day, time, eps, est }));

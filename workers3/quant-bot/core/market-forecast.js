// COPY of A1-Priv TradeHub/core/market-forecast.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Batch 16 HR5 (docs/TradeHub/helios-refine-6.md): "Days like today" and Streaks as graded forecasts. After each close the PC
// (tools/strat/forecasts.mjs) writes down what each leans to for the next day, 5 and 20 days; when those days have passed
// the same code grades them. Pure; the PC, quant-bot (a copy, tools/sync-core.mjs), the page and Iris share it. No AI.
//
//   daysRow(u, closes)          one universe's Days like today → a forecast row
//   streakRow(sym, bars)        one symbol's streak of 3 or more → a forecast row (null when it has none)
//   actuals(row, bars)          what really happened, for the horizons that have passed
//   weightOf(rec)               how much a forecast may count: 0 until its own record beats the plain average
//   recordText(rec, h)          "right 12 of 20 ..." in plain words
//   scoreRows / scoreLine       the cards' track record since SCORE_SINCE, as numbers and in words
//   leanOn(bars, lean, intraday)  the forecast lined up on a strategy's bars (the rule `forecast.market`)
//
// A forecast is judged against the PLAIN AVERAGE: what that symbol does over the same number of days anyway. A stock that
// usually rises makes "up" right most of the time, which is not skill.
import { nyClock } from './clock.js';
import { streak } from './streaks.js';

export const HORIZONS = [1, 5, 20];
/** The history behind a plain average: about three years, the same as the Market snapshot reads. */
export const BASE_BARS = 757;
/** A streak counts from this many closes in a row, and needs this many earlier ones like it. */
export const MIN_STREAK = 3, MIN_PAST = 5;
/** A forecast carries weight only after this many graded days, and only when its edge is this clear (t). */
export const NEED_DAYS = 60, NEED_T = 2;

const mean = (x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : null);
const r6 = (x) => (Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : null);
/** A daily bar's date, 'YYYY-MM-DD' (daily bars are stamped at midnight). */
export const dayOf = (b) => nyClock(b.t + 12 * 3_600_000).date;

/** The average move over `h` bars, over the last BASE_BARS closes. */
export function plainMove(c, h) {
  const out = [];
  for (let i = Math.max(0, c.length - BASE_BARS); i + h < c.length; i++) if (c[i] > 0) out.push(c[i + h] / c[i] - 1);
  return mean(out);
}
const plain = (c) => Object.fromEntries(HORIZONS.map((h) => ['b' + h, r6(plainMove(c, h))]));

/** `u` = a universe of the Market snapshot ({ id, bench, analogs: { avg, days } }), `bars` = its fund's daily bars → a row. */
export function daysRow(u, bars, day) {
  const a = u && u.analogs, c = (bars || []).map((b) => b.c);
  if (!a || !a.avg || !(a.days || []).length || c.length < 260 || dayOf(bars[bars.length - 1]) !== day) return null;
  return { id: `${day}:days:${u.id}`, day, kind: 'days', key: u.id, sym: u.bench, bucket: u.id, run: null, past: a.days.length,
    ...Object.fromEntries(HORIZONS.map((h) => ['f' + h, r6(a.avg[h])])), ...plain(c) };
}

/** A streak's group: up3, up5, down3 or down5; null under MIN_STREAK. */
export const bucketOf = (n) => (Math.abs(n) < MIN_STREAK ? null : (n > 0 ? 'up' : 'down') + (Math.abs(n) >= 5 ? 5 : 3));
export const BUCKET_TEXT = { up3: 'Up 3 or 4 days in a row', up5: 'Up 5 or more days in a row', down3: 'Down 3 or 4 days in a row', down5: 'Down 5 or more days in a row' };

/** A symbol on a streak: what its own earlier runs this long were followed by (the Streaks card's numbers, plus 20 days). */
export function streakRow(sym, bars, day) {
  const c = (bars || []).slice(-BASE_BARS).map((b) => b.c), s = streak(c), last = c.length - 1, run = s[last], bucket = bucketOf(run || 0);
  if (!bucket || c.length < 260 || dayOf(bars[bars.length - 1]) !== day) return null;
  const at = [];
  for (let j = 0; j < last; j++) if (s[j] === run) at.push(j);
  if (at.length < MIN_PAST) return null;
  return { id: `${day}:streak:${sym}`, day, kind: 'streak', key: sym, sym, bucket, run, past: at.length,
    ...Object.fromEntries(HORIZONS.map((h) => ['f' + h, r6(mean(at.filter((j) => j + h <= last).map((j) => c[j + h] / c[j] - 1)))])), ...plain(c) };
}

/** What happened after the row's day → { a1?, a5?, a20? }, only horizons whose last day is closed and not graded yet.
 *  Both ends come from the same series, so a split in between changes nothing. */
export function actuals(row, bars) {
  const i = (bars || []).findIndex((b) => dayOf(b) === row.day), out = {};
  if (i < 0) return out;
  for (const h of HORIZONS) if (row['a' + h] == null && bars[i + h] && bars[i].c > 0) out['a' + h] = r6(bars[i + h].c / bars[i].c - 1);
  return out;
}

/** A record { days, n, right, plain, edge, t } → its weight, 0 to 1. Nothing under NEED_DAYS graded days or NEED_T. */
export const weightOf = (rec) => (rec && rec.days >= NEED_DAYS && rec.edge > 0 && rec.t >= NEED_T ? Math.min(1, Math.round(rec.t / 4 * 100) / 100) : 0);

const span = (h) => (Number(h) === 1 ? 'the next day' : `the next ${h} days`);
/** "Right 12 of 20 for the next day; its usual direction alone: 13." ('' with nothing graded) */
export const rightText = (rec, h) => (rec && rec.n ? `Right ${rec.right} of ${rec.n} for ${span(h)}; its usual direction alone: ${rec.plain}.` : '');
/** What the record is worth, in words. */
export function worthText(rec) {
  if (!rec || !rec.n) return 'Not graded yet.';
  if (weightOf(rec)) return 'It beats the plain average, so Helios may lean on it.';
  if (rec.days < NEED_DAYS) return `No weight yet: ${rec.days} of ${NEED_DAYS} days graded.`;
  return 'No weight: it does not beat the plain average.';
}
/** A record's result and its worth, as the Scouts read it. */
export const recordText = (rec, h) => [rightText(rec, h), worthText(rec)].filter(Boolean).join(' ');
/** The seven-year test in one line. `set` = { 1: rec, 5: rec, 20: rec } of the stored test (tools/strat/forecast-study.mjs), each
 *  with `pass`: did it beat the plain average in the first 70% of the days AND in the newest 30%, kept back until the end. */
export function replayText(set, years = 7) {
  const hs = HORIZONS.filter((h) => set && set[h] && set[h].n);
  if (!hs.length) return '';
  const good = hs.filter((h) => set[h].pass);
  return `Tested over ${years} years: it ` + (good.length ? `beat the plain average for ${good.map(span).join(' and ')}.` : 'did not beat the plain average.');
}

/** The Market cards' line and Iris's: the test, then the live record. `view` = quant-bot GET /forecasts; `kind` = 'days' with a
 *  universe id, or 'streak' (all the watchlist's streaks together). '' when the bot could not be read. */
export function cardText(view, kind, key) {
  if (!view || !view.record) return '';
  const rep = view.replay || {}, years = rep.years;
  let test = null, live = null;
  if (kind === 'days') { test = (rep.days || {})[key]; live = (view.record.days || {})[key]; } else {
    const sets = Object.values(rep.streak || {});
    if (sets.length) test = Object.fromEntries(HORIZONS.map((h) => [h, { n: sets.reduce((n, s) => n + ((s[h] || {}).n || 0), 0), pass: sets.some((s) => s[h] && s[h].pass) }]));
    const ls = Object.values(view.record.streak || {}).map((s) => s[1]).filter(Boolean);
    if (ls.length) live = { 1: { n: ls.reduce((n, r) => n + r.n, 0), right: ls.reduce((n, r) => n + r.right, 0), plain: ls.reduce((n, r) => n + r.plain, 0) } };
  }
  const now = rightText(live && live[1], 1);
  return ['As a forecast:', (replayText(test, years) || 'Not tested on past years.').replace(/^./, (x) => x.toLowerCase()), now ? 'Live: ' + now[0].toLowerCase() + now.slice(1) : 'Graded live from here on.'].join(' ');
}

/* ── the cards' track record (Tony 2026-12-20: "how accurate the predictions are now with the CURRENT market") ──────
   Every forecast since SCORE_SINCE: the ones written live after each close, and the days before 2026-12-17 worked out
   afterward from that day's own stored closing snapshot and only the bars that had closed by then (src 'backfill').
   Weight (weightOf) still reads the live ones alone. `scores` = quant-bot GET /forecasts?scores=1 (lib/forecasts.js):
     { at, since, days: { id: { sym, from, h, log } }, streak: { from, h, buckets, syms, log }, past: { days: { id: h }, streak: h } }
   with h = { 1: [graded, right, usualRight, waiting, days], 5: …, 20: … }. Right = the direction came true. */
export const SCORE_SINCE = '2026-11-16';
/** One card's three horizons → [{ h, n, right, usual, waiting, days, share, usualShare, past }] (shares 0 to 1, null with nothing graded). */
export function scoreRows(scores, kind, key) {
  const set = scores && (kind === 'days' ? (scores.days || {})[key] : scores.streak), past = scores && scores.past && (kind === 'days' ? (scores.past.days || {})[key] : scores.past.streak);
  return HORIZONS.map((h) => {
    const [n = 0, right = 0, usual = 0, waiting = 0, days = 0] = (set && set.h && set.h[h]) || [], p = past && past[h];
    return { h, n, right, usual, waiting, days, share: n ? right / n : null, usualShare: n ? usual / n : null, past: p && p[0] ? p[1] / p[0] : null };
  });
}
/** The same in words, for Iris: "right 14 of 23 for the next day (its usual direction alone: 15; 2 waiting); …". */
export function scoreLine(scores, kind, key) {
  const rows = scoreRows(scores, kind, key).filter((r) => r.n || r.waiting);
  if (!rows.length) return '';
  return `Since ${scores.since}: ` + rows.map((r) => (r.n ? `right ${r.right} of ${r.n} for ${span(r.h)} (its usual direction alone: ${r.usual}${r.waiting ? `; ${r.waiting} waiting` : ''})` : `${r.waiting} waiting for ${span(r.h)}`)).join('; ') + '.';
}

/** Why a strategy on `forecast.market` stays off paper: the forecast itself has not earned any weight yet (null = it may go).
 *  2026-12-17: those trades passed the backtest only because of their trend filter; the forecast made each one worse. */
export function forecastBlock(spec, view) {
  if (!usesForecast(spec)) return null;
  const set = view && view.record && view.record.days && view.record.days.sp100, asked = [...JSON.stringify(spec.entry || {}).matchAll(/"forecast\.market"(?:,"args":\["?(\d+)"?\])?/g)].map((m) => m[1] || '1');
  const ok = (asked.length ? asked : ['1']).every((h) => weightOf(set && set[h]) > 0);
  return ok ? null : 'its forecast (Days like today) has not beaten the plain average yet, so it stays in shadow';
}

/** Does a strategy read the market forecast? */
export const usesForecast = (spec) => JSON.stringify([spec && spec.entry, spec && spec.exit]).includes('"forecast.market"');
/** The lean for SPY, day by day ({ days: ['YYYY-MM-DD'], 1: [], 5: [], 20: [] }: the forecast minus the plain average) on a
 *  strategy's bars. A daily bar reads its own day's (made after that close); an intraday bar reads the day before. A day with
 *  no forecast reads null, so a rule on it does not hold. An intraday bar takes none older than 5 calendar days. */
export function leanOn(bars, lean, intraday) {
  const out = Object.fromEntries(HORIZONS.map((h) => [h, new Array(bars.length).fill(null)]));
  if (!lean || !Array.isArray(lean.days) || !lean.days.length) return out;
  const at = new Map(lean.days.map((d, i) => [d, i]));
  let j = -1, day = '', use = -1;
  for (let i = 0; i < bars.length; i++) {
    const d = intraday ? nyClock(bars[i].t).date : dayOf(bars[i]);
    if (d !== day) {
      day = d;
      if (!intraday) use = at.has(d) ? at.get(d) : -1;
      else { while (j + 1 < lean.days.length && lean.days[j + 1] < d) j++; use = j >= 0 && Date.parse(d) - Date.parse(lean.days[j]) <= 5 * 86_400_000 ? j : -1; }
    }
    if (use >= 0) for (const h of HORIZONS) { const v = lean[h] && lean[h][use]; if (Number.isFinite(v)) out[h][i] = v; }
  }
  return out;
}

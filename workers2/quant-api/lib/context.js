// Phase 13 (A1-Priv docs/TradeHub/quant/phase-13.md): the options and earnings
// context (the macro figures are lib/macro.js). All in D1 (migrations/0012_context.sql).
//
//   GET  /options?symbol=X     { chain, ivLog, calls, cached, label }   Alpaca's delayed chain, compact;
//                              at most 2 reads a symbol a New York day (MAX_CALLS), and a fetch
//                              only when the cached one is older than REFRESH_MS; the 30-day IV is
//                              logged once a day (iv_log)
//   GET  /earnings?symbols=A,B { reports: { SYM: [{ day, time, eps, est }] } }   no outside call
//   GET  /earnings/want?mode=nightly|backfill&max=N   { days, done }   the days still to ask Nasdaq for. Nasdaq refuses
//                              Cloudflare (HTTP 520, found 2026-12-25), so A1-Priv tools/earnings-feed.mjs reads them.
//                              nightly: the last 3 weekdays again (late EPS) and any of the last 7 not asked
//                              (today only after 20:00 New York); backfill: the newest weekdays never asked,
//                              back 10 years, at most `max` (≤ 20) a call and BACKFILL_A_DAY a UTC day (then `paused`:
//                              D1 allows 100,000 rows written a day); a backfill never asks a day twice
//   POST /earnings/days        { days: [{ day, asOf, rows: [{ symbol, marketCap, time, eps, epsForecast }] }] }
//                              → { stored, days, refused }   what the courier read; a day without Nasdaq's asOf is refused
import { fail, json } from './http.js';
import { Ledger } from './ledger.js';
import { ProviderError } from './net.js';
import { bodyOf, symOf } from './charts.js';
import { noteCalls } from './macro.js';
import { nyDate, nyClock } from './time.js';
import * as O from '../providers/options.js';
import { parseEarnings } from '../providers/macro.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const MAX_CALLS = 2, REFRESH_MS = 3 * HOUR, IV_KEEP = 260;
export const FETCH_MAX = 20, NIGHTLY_DAYS = 7, RECHECK_DAYS = 3, BACKFILL_YEARS = 10;
// Days the backfill may store in one UTC day, however often it is started. A day averages 18 reports at 2 rows written each
// (the row and its key), so 400 days are about 15,000 rows. Four runs on 2026-12-26, with nothing counting them, took
// about 85,000 of the account's 100,000.
export const BACKFILL_A_DAY = 400;
export const LABEL = '15 min delayed';

const noTable = (e) => /no such table/i.test(String((e && e.message) || e));
const notYet = () => fail(503, 'the context tables are not there yet (D1 migration 0012_context.sql)');
async function guarded(p) { try { return await p; } catch (e) { if (noTable(e)) throw notYet(); throw e; } }
const batch = (env, stmts) => (env.DB.batch ? env.DB.batch(stmts) : (async () => { for (const s of stmts) await s.run(); })());
const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };

/** Whether a cached chain is used as it is: fetched today (New York) and either
 *  fresh enough or at today's allowance. */
export function useCached(row, now) {
  if (!row) return false;
  if (row.day !== nyDate(now)) return false;
  return row.calls >= MAX_CALLS || now - row.at < REFRESH_MS;
}

/* ── /options ───────────────────────────────────────────────────────────── */
export async function getOptions(env, url) {
  const sym = symOf(url.searchParams.get('symbol'));
  if (!sym) throw fail(400, 'symbol is needed');
  const now = Date.now(), today = nyDate(now);
  const row = await guarded(env.DB.prepare('SELECT * FROM options_cache WHERE symbol = ?').bind(sym).first());
  const readLog = async () => ((await env.DB.prepare('SELECT day, iv FROM iv_log WHERE symbol = ? ORDER BY day DESC LIMIT ?').bind(sym, IV_KEEP).all()).results || []).reverse();
  if (useCached(row, now)) return json({ ok: true, chain: parse(row.body), ivLog: await readLog(), calls: row.calls, cached: true, label: LABEL });
  if (!O.canAsk(sym)) return json({ ok: true, chain: row ? parse(row.body) : null, ivLog: await readLog(), calls: 0, cached: !!row, label: LABEL, note: 'Options are not asked for this symbol' });
  // Reserve the call first, in one statement: two requests at once cannot both pass the cap, and a
  // failed fetch still uses its call (and waits REFRESH_MS), so a ticker without options costs at most 2 a day.
  const won = await env.DB.prepare("INSERT INTO options_cache (symbol, day, at, calls, body) VALUES (?, ?, ?, 1, 'null') ON CONFLICT (symbol) DO UPDATE SET "
    + 'calls = CASE WHEN options_cache.day = excluded.day THEN options_cache.calls + 1 ELSE 1 END, day = excluded.day, at = excluded.at '
    + 'WHERE options_cache.day <> excluded.day OR (options_cache.calls < ? AND options_cache.at <= ?)').bind(sym, today, now, MAX_CALLS, now - REFRESH_MS).run();
  if (!won || !won.meta || !won.meta.changes) {
    const cur = await env.DB.prepare('SELECT * FROM options_cache WHERE symbol = ?').bind(sym).first();
    return json({ ok: true, chain: cur ? parse(cur.body) : null, ivLog: await readLog(), calls: cur ? cur.calls : 0, cached: true, label: LABEL });
  }
  const calls = row && row.day === today ? row.calls + 1 : 1;
  const L = await Ledger.load(env, now);
  let chain = null, note = null;
  try { chain = await O.chain(L, env, sym, now); }
  catch (e) { if (!(e instanceof ProviderError)) throw e; note = 'Alpaca options: ' + e.message; }
  await L.flush();
  if (!chain) return json({ ok: true, chain: row ? parse(row.body) : null, ivLog: await readLog(), calls, cached: !!(row && parse(row.body)), stale: !!(row && parse(row.body)), label: LABEL, note });
  const stmts = [env.DB.prepare('UPDATE options_cache SET body = ? WHERE symbol = ?').bind(JSON.stringify(chain), sym)];
  // The 30-day IV, once a day (the first fetch of the day keeps it; INSERT OR IGNORE).
  if (Number.isFinite(chain.iv30) && chain.iv30 > 0) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO iv_log (symbol, day, iv) VALUES (?, ?, ?)').bind(sym, today, chain.iv30));
  await batch(env, stmts);
  return json({ ok: true, chain, ivLog: await readLog(), calls, cached: false, label: LABEL });
}

/* ── /earnings ──────────────────────────────────────────────────────────── */
export async function getEarnings(env, url) {
  const syms = String(url.searchParams.get('symbols') || url.searchParams.get('symbol') || '').split(',').filter((x) => x.trim()).map(symOf).slice(0, 60);
  if (!syms.length) throw fail(400, 'symbols is needed');
  const rows = (await guarded(env.DB.prepare('SELECT symbol, day, time, eps, est FROM earnings WHERE symbol IN (SELECT value FROM json_each(?)) ORDER BY day').bind(JSON.stringify(syms)).all())).results || [];
  const reports = Object.fromEntries(syms.map((s) => [s, []]));
  for (const r of rows) reports[r.symbol].push({ day: r.day, time: r.time, eps: r.eps, est: r.est });
  const span = await env.DB.prepare('SELECT MIN(day) AS lo, MAX(day) AS hi, COUNT(*) AS n FROM earnings_days').first();
  return json({ ok: true, reports, asked: span ? { from: span.lo, to: span.hi, days: span.n } : null });
}

const isWeekday = (d) => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w !== 0 && w !== 6; };
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10);

/**
 * The days a fetch asks, newest first, given the days already asked (a Set):
 *   nightly   the last RECHECK_DAYS weekdays again (EPS Nasdaq fills in late), and any of the
 *             last NIGHTLY_DAYS weekdays not asked yet
 *   backfill  the newest weekdays never asked, back to BACKFILL_YEARS: every hole is filled
 *             (an outage longer than a week too), and a day asked is never asked again
 */
export function daysToAsk(mode, asked, { now = Date.now(), max = FETCH_MAX } = {}) {
  const out = [], c = nyClock(now);
  const lastDay = c.minutes >= 20 * 60 ? c.date : addDays(c.date, -1);
  const floor = addDays(c.date, -Math.round(BACKFILL_YEARS * 365.25));
  if (mode === 'nightly') {
    for (let d = lastDay, seen = 0; seen < NIGHTLY_DAYS && out.length < max; d = addDays(d, -1)) {
      if (!isWeekday(d)) continue;
      seen++;
      if (seen <= RECHECK_DAYS || !asked.has(d)) out.push(d);
    }
    return out;
  }
  for (let d = lastDay; out.length < max && d >= floor; d = addDays(d, -1)) if (isWeekday(d) && !asked.has(d)) out.push(d);
  return out;
}

export async function getEarningsWant(env, url) {
  const q = url.searchParams, mode = q.get('mode') === 'backfill' ? 'backfill' : 'nightly';
  let max = Math.max(1, Math.min(FETCH_MAX, Number(q.get('max')) || FETCH_MAX));
  const now = Date.now(), rows = (await guarded(env.DB.prepare('SELECT day, at FROM earnings_days').all())).results || [];
  const asked = new Set(rows.map((r) => r.day));
  if (mode === 'backfill') {
    max = Math.min(max, BACKFILL_A_DAY - rows.filter((r) => r.at >= now - (now % DAY)).length);   // DAY from the epoch = the UTC day, as D1 counts it
    if (max <= 0) return json({ ok: true, mode, days: [], done: false, paused: 'today\'s ' + BACKFILL_A_DAY + ' days are in, more after 00:00 UTC' });
  }
  const days = daysToAsk(mode, asked, { now, max });
  return json({ ok: true, mode, days, done: !days.length });
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export async function postEarningsDays(env, req) {
  const b = await bodyOf(req, 1_500_000), list = Array.isArray(b && b.days) ? b.days : null;
  if (!list || !list.length || list.length > FETCH_MAX) throw fail(400, 'days must be a list of 1 to ' + FETCH_MAX);
  const now = Date.now(), today = nyDate(now), stmts = [], days = [], refused = [];
  let stored = 0;
  for (const d of list) {
    // A real day with no reports (a holiday) has asOf and no rows; an answer without asOf is a failure, so the day stays to be asked.
    if (!d || !DAY_RE.test(d.day || '') || !isWeekday(d.day) || d.day > today || !d.asOf || (d.rows != null && !Array.isArray(d.rows))) { refused.push(String((d && d.day) || '?').slice(0, 10)); continue; }
    const rows = parseEarnings((d.rows || []).slice(0, 2000), d.day);
    // A value Nasdaq has not filled in yet never wipes one already stored, and a report read again unchanged writes nothing.
    for (const r of rows) stmts.push(env.DB.prepare('INSERT INTO earnings (symbol, day, time, eps, est) VALUES (?, ?, ?, ?, ?) ON CONFLICT (symbol, day) DO UPDATE SET time = COALESCE(excluded.time, earnings.time), eps = COALESCE(excluded.eps, earnings.eps), est = COALESCE(excluded.est, earnings.est) '
      + 'WHERE COALESCE(excluded.time, earnings.time) IS NOT earnings.time OR COALESCE(excluded.eps, earnings.eps) IS NOT earnings.eps OR COALESCE(excluded.est, earnings.est) IS NOT earnings.est')
      .bind(r.symbol, r.day, r.time, r.eps, r.est));
    stmts.push(env.DB.prepare('INSERT INTO earnings_days (day, at, n) VALUES (?, ?, ?) ON CONFLICT (day) DO UPDATE SET at = excluded.at, n = excluded.n').bind(d.day, now, rows.length));
    stored += rows.length; days.push(d.day);
  }
  if (stmts.length) await guarded(batch(env, stmts));
  if (days.length) await noteCalls(env, { nasdaq: { n: days.length, last: { ok: true } } }, now);
  return json({ ok: true, stored, days, refused });
}

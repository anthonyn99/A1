// The macro figures (FRED's public files), kept in D1 `macro_series` (migrations/0012_context.sql).
//
// FRED refuses Cloudflare's servers (HTTP 520 since 2026-12-12, found 2026-12-17: the series had stood still for five days
// while every request asked all 15 again). So this worker never calls FRED. Tony's PC reads it, every MACRO_TTL, and the
// snapshot runner on GitHub does when the PC is off (A1-Priv tools/macro-feed.mjs):
//
//   GET  /macro        { series: { ID: [[day, v]…] }, names, at, stale, late }   at = the OLDEST read; stale = ids past STALE_MS;
//                      late = the rest of what the courier reads, once it is long overdue (lateOf)
//   GET  /macro/dates  { dates: { kind: [day…] } }   past release days (FRED's calendar, 2025 on)
//   GET  /macro/want   { want: [{ id, url }] }   what is due now: each series every MACRO_TTL, this year's release dates
//                      weekly (a past year is final once read after it ended), the yields' whole history daily
//                      Also every US stock's share count from Nasdaq, daily (it refuses Cloudflare too; the heat map's sizes)
//   POST /macro        { rows: { id: [[day, v]…] | [day…] }, calls? } → { stored, refused }
//                      calls (2026-12-21): the courier's own calls to each St. Louis Fed site, { fred|alfred: { n, ms: [answer
//                      times…], last: { ok, status, detail } } }, kept in `usage` and `provider_health` like a call this
//                      worker made, so Control ▸ Data & AI status shows them (CALLERS)
import { fail, json } from './http.js';
import { Ledger } from './ledger.js';
import { bodyOf } from './charts.js';
import { nyDate } from './time.js';
import * as M from '../providers/macro.js';
import { SHARES_ID, SHARES_URL, cleanShares } from '../providers/screener.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const MACRO_TTL = 6 * HOUR, DATES_TTL = 7 * DAY, HIST_TTL = DAY, STALE_MS = 36 * HOUR;
/** The yields' whole history, for the 2- and 10-year charts (providers/trackers.js). */
export const HIST = { 'hist:DGS2': 'DGS2', 'hist:DGS10': 'DGS10' };
const HIST_FROM = '1990-01-01', MAX_ROWS = 12_000;

const noTable = (e) => /no such table/i.test(String((e && e.message) || e));
async function guarded(p) { try { return await p; } catch (e) { if (noTable(e)) throw fail(503, 'the context tables are not there yet (D1 migration 0012_context.sql)'); throw e; } }
const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const datesId = (id) => { const m = /^dates:(\w+):(\d{4})$/.exec(id); return m && M.RIDS[m[1]] ? { kind: m[1], year: Number(m[2]) } : null; };

export async function getMacro(env, now = Date.now()) {
  const rows = (await guarded(env.DB.prepare("SELECT id, at, body FROM macro_series WHERE id NOT LIKE '%:%'").all())).results || [];
  const series = {};
  let at = null;
  const stale = new Set(Object.keys(M.SERIES));
  for (const r of rows) {
    if (!M.SERIES[r.id]) continue;
    series[r.id] = parse(r.body) || [];
    at = at == null ? r.at : Math.min(at, r.at);
    if (now - r.at <= STALE_MS) stale.delete(r.id);
  }
  const kept = (await guarded(env.DB.prepare("SELECT id, at, length(body) < 3 AS empty FROM macro_series WHERE id LIKE '%:%'").all())).results || [];
  return json({ ok: true, series, names: M.SERIES, at, stale: [...stale], late: lateOf(kept, now) });
}

/** What is long overdue beside the series (2027-01-02): this year's release dates, which FRED lists some time in January, still
 *  missing in February or not read for three weeks; the yields' history and the share counts after four days. */
export function lateOf(rows, now = Date.now()) {
  const have = new Map(rows.map((r) => [r.id, r])), day = nyDate(now), year = day.slice(0, 4), late = [];
  const old = (id, ms) => !have.has(id) || now - have.get(id).at > ms;
  if (day >= year + '-02-01') for (const kind of Object.keys(M.RIDS)) { const id = `dates:${kind}:${year}`; if (have.get(id)?.empty || old(id, 21 * DAY)) late.push(id); }
  for (const id of [...Object.keys(HIST), SHARES_ID]) if (old(id, 4 * DAY)) late.push(id);
  return late;
}

export async function getMacroDates(env) {
  const rows = (await guarded(env.DB.prepare("SELECT id, body FROM macro_series WHERE id LIKE 'dates:%'").all())).results || [];
  const dates = {};
  for (const r of rows) { const d = datesId(r.id); if (d) dates[d.kind] = (dates[d.kind] || []).concat(parse(r.body) || []); }
  for (const k of Object.keys(dates)) dates[k] = [...new Set(dates[k])].sort();
  return json({ ok: true, dates, from: M.FIRST_YEAR });
}

/** What is due, from the stored rows ([{ id, at, empty }]) → [{ id, url }]. */
export function wanted(rows, now = Date.now()) {
  const have = new Map(rows.map((r) => [r.id, r])), out = [], year = Number(nyDate(now).slice(0, 4));
  const due = (id, ttl) => !have.has(id) || now - have.get(id).at > ttl;
  for (const id of Object.keys(M.SERIES)) if (due(id, MACRO_TTL)) out.push({ id, url: M.csvUrl(id, M.sinceDay(id, now)) });
  for (const [id, s] of Object.entries(HIST)) if (due(id, HIST_TTL)) out.push({ id, url: M.csvUrl(s, HIST_FROM) });
  if (due(SHARES_ID, DAY)) out.push({ id: SHARES_ID, url: SHARES_URL });
  for (const kind of Object.keys(M.RIDS)) for (let y = M.FIRST_YEAR; y <= year; y++) {
    const id = `dates:${kind}:${y}`, r = have.get(id);
    // Final once read after the year ended AND it listed days (an empty page may be a format change: read again weekly).
    const final = r && Number(nyDate(r.at).slice(0, 4)) > y && !r.empty;
    if (!final && due(id, DATES_TTL)) out.push({ id, url: M.calendarUrl(kind, y) });
  }
  return out;
}
export async function getMacroWant(env, now = Date.now()) {
  const rows = (await guarded(env.DB.prepare('SELECT id, at, length(body) < 3 AS empty FROM macro_series').all())).results || [];
  return json({ ok: true, want: wanted(rows, now) });
}

/** A posted list as it is stored, or null when it is not one the source could have sent. */
export function cleanRows(id, list) {
  if (!Array.isArray(list) || list.length > MAX_ROWS) return null;
  if (id === SHARES_ID) return cleanShares(list);
  if (datesId(id)) return list.every((d) => isDay(d) && Number(d.slice(0, 4)) === datesId(id).year) ? [...new Set(list)].sort() : null;
  if (!(M.SERIES[id] || HIST[id]) || !list.length) return null;
  const ok = list.every((r, i) => Array.isArray(r) && r.length === 2 && isDay(r[0]) && Number.isFinite(r[1]) && (!i || r[0] > list[i - 1][0]));
  return ok ? list : null;
}
/** The sites the PC (or GitHub) reads and reports its calls to, in POST /macro, /summary and /earnings/days (`calls`). */
export const CALLERS = ['fred', 'alfred', 'nasdaq', 'yahoo-crumb'];
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/** The courier's calls as ledger entries: counted, each good answer time sampled, the last answer kept as the health row. */
export async function noteCalls(env, calls, now = Date.now()) {
  if (!isObj(calls)) return;
  const L = await Ledger.load(env, now);
  for (const p of CALLERS) {
    const c = calls[p];
    if (!isObj(c)) continue;
    const n = Math.max(0, Math.min(500, Math.round(Number(c.n) || 0)));
    if (!n) continue;
    L.spend(p, n);
    for (const ms of (Array.isArray(c.ms) ? c.ms : []).slice(-15)) if (Number.isFinite(ms) && ms >= 0) L.note(p, true, 200, Math.min(ms, 120_000));
    const last = isObj(c.last) ? c.last : null;
    if (last && !last.ok) L.note(p, false, Number.isFinite(last.status) ? last.status : null, null, String(last.detail || 'failed').slice(0, 120));
    else if (last && !L.last[p]) L.note(p, true, 200, null);
  }
  await L.flush();
}

export async function postMacro(env, req, now = Date.now()) {
  const b = await bodyOf(req, 1_500_000), rows = (b && b.rows) || (b && isObj(b.calls) ? {} : null);
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw fail(400, 'rows is needed');
  await noteCalls(env, b.calls, now);
  const stored = [], refused = [], stmts = [];   // an empty year never replaces days already listed
  for (const [id, list] of Object.entries(rows).slice(0, 60)) {
    const clean = cleanRows(id, list);
    if (!clean) { refused.push(id.slice(0, 40)); continue; }
    stmts.push(env.DB.prepare('INSERT INTO macro_series (id, at, body) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at, body = CASE WHEN length(excluded.body) < 3 THEN macro_series.body ELSE excluded.body END').bind(id, now, JSON.stringify(clean)));
    stored.push(id);
  }
  if (stmts.length) await guarded(env.DB.batch ? env.DB.batch(stmts) : (async () => { for (const s of stmts) await s.run(); })());
  return json({ ok: true, stored, refused });
}

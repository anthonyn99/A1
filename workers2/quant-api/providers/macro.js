// Rates, credit, the dollar and oil (A1-Priv docs/TradeHub/quant/phase-13.md,
// "Rates and credit"), from the St. Louis Fed's public CSV (no key; the
// Treasury's own yields are FRED's DGS series. Read from ALFRED's alfredgraph.csv since 2026-12-21: FRED's
// fredgraph.csv began refusing the PC and GitHub with 403, while ALFRED serves the same current figures), and Nasdaq's free earnings
// calendar by date (no key) for the earnings history.
import { call, noteBad, UA_BROWSER } from '../lib/net.js';

// The series of the `macro` pack. Missing days in FRED's CSV are '.'.
export const SERIES = {
  DGS3MO: '3-month Treasury', DGS2: '2-year Treasury', DGS10: '10-year Treasury',
  DFII10: '10-year real yield', BAMLH0A0HYM2: 'High-yield spread', DTWEXBGS: 'Dollar (broad)', DCOILWTICO: 'Oil (WTI)',
};
// The releases' own figures (2026-11-19, Tony: "do the actual vs previous"): what each release printed
// last and the time before, for the Macro card. Monthly / quarterly series keep RELEASE_DAYS so a
// year-over-year change has its year-ago month for both the latest and the previous print.
export const RELEASE_SERIES = {
  CPIAUCSL: 'CPI (all items)', PCEPI: 'PCE price index', PPIFIS: 'PPI (final demand)',
  PAYEMS: 'Nonfarm payrolls', UNRATE: 'Unemployment rate', RSAFS: 'Retail sales', GDPC1: 'Real GDP', DFEDTARU: 'Fed funds target (upper)',
};
Object.assign(SERIES, RELEASE_SERIES);
export const KEEP_DAYS = 400, RELEASE_DAYS = 800;
const DAY = 86_400_000;

/** A series as the St. Louis Fed's public CSV (ALFRED, latest figures) from `from` on (no key; A1-Priv tools/macro-feed.mjs reads it, never this worker). */
export const csvUrl = (id, from) => `https://alfred.stlouisfed.org/graph/alfredgraph.csv?id=${encodeURIComponent(id)}&cosd=${from}`;
/** The first day kept of a series: KEEP_DAYS back, RELEASE_DAYS for a release's. */
export const sinceDay = (id, now = Date.now()) => new Date(now - (RELEASE_SERIES[id] ? RELEASE_DAYS : KEEP_DAYS) * DAY).toISOString().slice(0, 10);

/** "$1.23" → 1.23, "($0.45)" → −0.45, "" / "N/A" → null. */
export function money(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t || /n\/a/i.test(t)) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t);
  const x = parseFloat(t.replace(/[^0-9.]/g, ''));
  return Number.isFinite(x) ? (neg ? -x : x) : null;
}
/** "$259,072,131,000" → 259072131000. */
export const capOf = (s) => { const x = parseFloat(String(s || '').replace(/[^0-9.]/g, '')); return Number.isFinite(x) ? x : null; };
export const MIN_CAP = 5e9;   // only companies worth $5B or more are kept (D1's daily write allowance)

/** Nasdaq's earnings calendar for one day → [{ symbol, day, time, eps, est }] of
 *  companies worth MIN_CAP or more (one Nasdaq call). */
export async function earningsOn(L, day) {
  const j = await call(L, 'nasdaq', `https://api.nasdaq.com/api/calendar/earnings?date=${day}`, { timeout: 10000, headers: { 'user-agent': UA_BROWSER, accept: 'application/json' } });
  // A real day with no reports (a weekend, a holiday) answers asOf + rows: null + rCode 200; anything
  // else (no data, another status, rows not a list) is a failure, so the day is NOT marked asked.
  const d = j && j.data, rc = j && j.status && j.status.rCode;
  if (!d || !d.asOf || (rc != null && rc !== 200) || (d.rows != null && !Array.isArray(d.rows))) throw noteBad(L, 'nasdaq', 'the earnings calendar did not answer for ' + day);
  return parseEarnings(d.rows || [], day);
}
export function parseEarnings(rows, day) {
  const out = [];
  for (const r of rows || []) {
    const symbol = String((r && r.symbol) || '').toUpperCase();
    if (!/^[A-Z][A-Z.]{0,5}$/.test(symbol)) continue;
    const cap = capOf(r.marketCap);
    if (cap != null && cap < MIN_CAP) continue;
    if (cap == null) continue;
    const time = /pre-market/i.test(r.time || '') ? 'bmo' : /after-hours/i.test(r.time || '') ? 'amc' : null;
    out.push({ symbol, day, time, eps: money(r.eps), est: money(r.epsForecast) });
  }
  return out;
}

// Past release days from FRED's release calendar (the page Catalysts' schedule
// reads; it lists 2025 on, so studies have about two years). rid per kind.
export const RIDS = { cpi: 10, ppi: 46, jobs: 50, pce: 54, gdp: 53, retail: 9 };
export const FIRST_YEAR = 2025;
/** One kind's release days in one year: FRED's calendar page (the PC reads it, A1-Priv tools/macro-feed.mjs). */
export const calendarUrl = (kind, year) => `https://fred.stlouisfed.org/releases/calendar?rid=${RIDS[kind]}&y=${year}`;

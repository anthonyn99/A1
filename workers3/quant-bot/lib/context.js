import { addDays, isTradingDay } from '../core/holidays.js';
import { json } from './lab.js';
import { unpackReports } from '../core/earnings-facts.js';

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FRESH_MS = 36 * 3600000;
// 2026-12-17 (Batch 16 HR2): WMT and BABA were refused on a date read 40 hours earlier, though both report months away. A
// date up to a week old still clears a stock whose report is at least two weeks off; a near one needs a fresh read.
// Batch 22 HE3: a row may carry the stock's last three reports ([day, 'bmo' | 'amc' | null, eps, est]) and when they were read.
// Past this age a newer report may be missing, so they are not used (the longest weekend is four days).
const REPORTS_FRESH_MS = 5 * 86400000;
const num = (x) => x === null || Number.isFinite(x);
const reportsOk = (row) => row.reports === undefined || (Array.isArray(row.reports) && row.reports.length <= 3 && Number.isFinite(row.reportsAt) &&
  row.reports.every((r) => Array.isArray(r) && r.length === 4 && DAY.test(r[0]) && [null, 'bmo', 'amc'].includes(r[1]) && num(r[2]) && num(r[3])));
const FAR_FRESH_MS = 7 * 86400000, FAR_DAYS = 14;

export async function putMarketContext({ DB }, value, now = Date.now()) {
  const earnings = value?.earnings;
  if (!earnings || typeof earnings !== 'object' || Array.isArray(earnings) || Object.keys(earnings).length > 200) {
    return json({ ok: false, error: 'earnings must map ticker symbols to dates' }, 400);
  }
  for (const [symbol, row] of Object.entries(earnings)) {
    if (!SYMBOL.test(symbol) || !Number.isFinite(row?.asOf) || row.asOf > now + 5 * 60000 ||
        (row.next !== null && !DAY.test(row.next)) || !reportsOk(row)) return json({ ok: false, error: 'invalid earnings row' }, 400);
  }
  await DB.prepare('INSERT INTO bot_market_context (id, at, body) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, body = excluded.body WHERE excluded.at >= bot_market_context.at')
    .bind(now, JSON.stringify(earnings)).run();
  return json({ ok: true });
}

export async function readMarketContext(db) {
  const row = await db.prepare('SELECT body FROM bot_market_context WHERE id = 1').first();
  return row ? JSON.parse(row.body) : {};
}

/** What the earnings rules read (core/earnings-facts.js) → { SYM: [reports] }: the last ones and the next date. */
export function reportsFrom(context, symbols, now) {
  const out = {};
  for (const s of symbols) {
    const row = context[s];
    if (!row || !row.reports || now - row.reportsAt > REPORTS_FRESH_MS) continue;
    out[s] = [...unpackReports(row.reports), ...(row.next ? [{ day: row.next }] : [])];
  }
  return out;
}

export function earningsGuard(context, symbol, date, now) {
  const row = context[symbol];
  if (!row || (row.next && row.next < date)) return { known: false, soon: false };
  const far = !!row.next && row.next >= addDays(date, FAR_DAYS);
  if (now - row.asOf > (far ? FAR_FRESH_MS : FRESH_MS)) return { known: false, soon: false };
  let next = addDays(date, 1);
  while (!isTradingDay(next)) next = addDays(next, 1);
  return { known: true, soon: row.next === date || row.next === next };
}

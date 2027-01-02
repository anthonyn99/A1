// Share counts for the heat map (Refinements Batch 2, B1; A1-Priv docs/TradeHub/quant/r2-01.md).
// Nasdaq's stock screener answers every US stock in ONE call (no key): 502 of the S&P 500's 503
// (B0, 2026-11-20). Its prices are the previous close and its market caps break across a split
// (SNDK read $967 B: pre-split price × post-split shares), so only the SHARE COUNT is kept:
// shares = its cap ÷ its price. The heat map multiplies that by today's price.
//
// Nasdaq refuses Cloudflare's servers (HTTP 520, 2026-12-17 on, like FRED), so the counts are read by Tony's PC once a day
// and posted here (A1-Priv tools/macro-feed.mjs, lib/macro.js), kept in D1 `macro_series` as SHARES_ID. Nasdaq itself is
// asked only when nothing was ever posted.
//
//   shares(L, cache, now, env) → { SYM: { n, name } }   the edge cache, then the posted copy, then Nasdaq
//   cleanShares([[symbol, marketCap, lastsale, name]…]) → the map to keep, or null when it is not the whole list
import { call, noteBad, UA_BROWSER } from '../lib/net.js';

export const SHARES_URL = 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true';
const KEY = 'https://quant-api.cache/screener-shares-v1';
export const WEIGHTS_S = 86_400, HELD_S = 6 * 3600, SHARES_ID = 'shares:us', SHARES_MIN = 2000;
const num = (x) => { const v = Number(String(x == null ? '' : x).replace(/[$,%\s]/g, '')); return Number.isFinite(v) ? v : null; };
/** Nasdaq writes class shares BRK/B (and sometimes BRK^B); everyone else here writes BRK.B. */
export const symOfNasdaq = (s) => String(s || '').trim().toUpperCase().replace(/[/^]/g, '.');

/** The screener's rows → { SYM: { n: shares, name } } (rows without a cap or price are left out). */
export function sharesFrom(rows) {
  const out = {};
  for (const r of rows || []) {
    const s = symOfNasdaq(r.symbol), cap = num(r.marketCap), px = num(r.lastsale);
    if (!s || !(cap > 0) || !(px > 0)) continue;
    out[s] = { n: Math.round(cap / px), name: String(r.name || '').replace(/\s+(Common Stock|Class [A-Z] Common Stock|Ordinary Shares|American Depositary Shares).*$/i, '').slice(0, 60) };
  }
  return out;
}

/** A posted list as it is kept; null when it is too short to be every US stock (a half answer never replaces a full one). */
export function cleanShares(list) {
  const map = sharesFrom(list.map((r) => (Array.isArray(r) ? { symbol: r[0], marketCap: r[1], lastsale: r[2], name: r[3] } : {})));
  return Object.keys(map).length >= SHARES_MIN ? map : null;
}
/** The copy the PC posted, however old (a share count moves slowly), or null. */
async function held(env) {
  try {
    const r = await env.DB.prepare('SELECT body FROM macro_series WHERE id = ?').bind(SHARES_ID).first();
    const map = r && JSON.parse(r.body);
    return map && Object.keys(map).length ? map : null;
  } catch (e) { return null; }
}

export async function shares(L, cache, now = Date.now(), env = null) {
  const hit = cache && await cache.get(KEY);
  if (hit && hit.at && now - hit.at < WEIGHTS_S * 1000 && hit.map) return hit.map;
  const kept = env && await held(env);
  if (kept) { if (cache) await cache.put(KEY, { at: now, map: kept }, HELD_S); return kept; }
  const j = await call(L, 'nasdaq-direct', SHARES_URL, { headers: { 'user-agent': UA_BROWSER, accept: 'application/json' }, timeout: 15000 });
  const rows = j && j.data && (j.data.rows || (j.data.table && j.data.table.rows));
  if (!Array.isArray(rows) || !rows.length) throw noteBad(L, 'nasdaq-direct', 'the screener had no rows');
  const map = sharesFrom(rows);
  if (cache) await cache.put(KEY, { at: now, map }, WEIGHTS_S);
  return map;
}

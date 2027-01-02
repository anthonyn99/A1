// A ticker's option chain from Alpaca's free options feed (its "indicative" feed, 15 minutes late; the paper key), A1-Priv
// docs/TradeHub/quant/phase-13.md "Options". It took over from CBOE's page on 2027-01-02: CBOE has refused every reader
// since 2026-11-18 (HTTP 403, a browser check), so no chain was newer than that. Read-only: a price, the contract list
// (CONTRACTS in lib/paper.js, which holds the open interest) and market data; nothing here trades.
//   { symbol, spot, iv30, at, delayed: true,
//     expiries: [{ exp, c: [[k, bid, ask, iv, oi, vol, delta, gamma]…], p: […] }] }
// A chain is about 20 small calls: the price, the expiries (the strikes at the price only), then each kept expiry's
// contracts and quotes. Index symbols (SPX, VIX…) have no chain there and are not asked.
import { call, noteBad, ProviderError } from '../lib/net.js';
import { nyDate } from '../lib/time.js';
import { CONTRACTS } from '../lib/paper.js';

export const PROVIDER = 'alpaca-options';
const DATA = 'https://data.alpaca.markets';
export const MAX_DAYS = 120, MAX_EXPIRIES = 10, NEAR_EXPIRIES = 6, BAND = 0.2, TIMEOUT = 10000;
export const canAsk = (s) => /^[A-Z][A-Z.]{0,5}$/.test(s);
const OCC = /^([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;
const DAY = 86_400_000;
const n4 = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);

/** "AAPL261116C00275000" → { root, exp: '2026-11-16', type: 'C', k: 275 } or null. */
export function parseOcc(s) {
  const m = OCC.exec(String(s || ''));
  return m ? { root: m[1], exp: `20${m[2]}-${m[3]}-${m[4]}`, type: m[5], k: Number(m[6]) / 1000 } : null;
}

/** Is 'YYYY-MM-DD' a month's third Friday (the standard monthly expiry)? */
export const thirdFriday = (d) => { const x = new Date(d + 'T12:00:00Z'), day = x.getUTCDate(); return x.getUTCDay() === 5 && day >= 15 && day <= 21; };
/** A monthly expiry: the third Friday, or the Thursday before it when that Friday is a holiday
 *  (Juneteenth 2026), i.e. when `has(friday)` says the chain lists no expiry that Friday. */
export const monthly = (d, has = () => false) => {
  if (thirdFriday(d)) return true;
  const fri = new Date(Date.parse(d + 'T12:00:00Z') + DAY).toISOString().slice(0, 10);
  return new Date(d + 'T12:00:00Z').getUTCDay() === 4 && thirdFriday(fri) && !has(fri);
};
/** Which expiries are kept: the NEAR_EXPIRIES nearest, then the monthlies (third
 *  Fridays) up to MAX_DAYS, at most MAX_EXPIRIES in all. */
export function pickExpiries(sorted) {
  const all = new Set(sorted), has = (d) => all.has(d);
  const near = sorted.slice(0, NEAR_EXPIRIES), rest = sorted.slice(NEAR_EXPIRIES).filter((d) => monthly(d, has));
  return near.concat(rest).slice(0, MAX_EXPIRIES);
}

/** The strikes read around the price: wide for a far expiry, narrow for a near one, where far strikes hold next to no gamma. */
export const bandOf = (days) => Math.min(BAND, Math.max(0.08, 0.25 * Math.sqrt(Math.max(days, 0) / 30)));
export const daysTo = (exp, now) => (Date.parse(exp + 'T21:00:00Z') - now) / DAY;

/** The contract list's text → { OCC symbol: open interest }, read in place (a big chain is megabytes). */
export function openInterest(text) {
  const out = {};
  for (const c of String(text || '').split('"id":').slice(1)) {
    const s = /"symbol":\s*"([A-Z0-9.]+)"/.exec(c), n = /"open_interest":\s*"?(\d+)/.exec(c);
    if (s) out[s[1]] = n ? Number(n[1]) : 0;
  }
  return out;
}
/** One expiry's snapshots + open interest → { exp, c, p }, each side by strike. */
export function expiryOf(exp, snaps, oi) {
  const e = { exp, c: [], p: [] };
  for (const [occ, x] of Object.entries(snaps || {})) {
    const p = parseOcc(occ);
    if (!p || p.exp !== exp || !x) continue;
    const q = x.latestQuote || {}, g = x.greeks || {}, d = x.dailyBar || {};
    (p.type === 'C' ? e.c : e.p).push([p.k, n4(q.bp), n4(q.ap), n4(x.impliedVolatility), (oi && oi[occ]) | 0, d.v | 0, n4(g.delta), n4(g.gamma)]);
  }
  e.c.sort((a, b) => a[0] - b[0]); e.p.sort((a, b) => a[0] - b[0]);
  return e;
}
/** The IV at the price for one expiry: the nearest strike's call and put, averaged. */
function atmIv(e, spot) {
  const near = (rows) => rows.filter((r) => r[3] > 0).sort((a, b) => Math.abs(a[0] - spot) - Math.abs(b[0] - spot))[0];
  const xs = [near(e.c), near(e.p)].filter(Boolean).map((r) => r[3]);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}
/** The 30-day IV: the at-the-price IVs of the expiries either side of 30 days, joined by variance (as CBOE's iv30 is). */
export function iv30Of(expiries, spot, now) {
  const xs = expiries.map((e) => ({ d: daysTo(e.exp, now), iv: atmIv(e, spot) })).filter((x) => x.iv > 0 && x.d > 1);
  if (!xs.length) return null;
  const a = xs.filter((x) => x.d <= 30).pop(), b = xs.find((x) => x.d > 30);
  if (!a || !b) return n4((a || b).iv);
  const w = (30 - a.d) / (b.d - a.d), v = a.iv * a.iv * a.d * (1 - w) + b.iv * b.iv * b.d * w;
  return n4(Math.sqrt(v / 30));
}

/** One symbol's chain. A few kept expiries failing leaves them out; none at all is a failure. */
export async function chain(L, env, sym, now = Date.now()) {
  if (!canAsk(sym)) throw new ProviderError(PROVIDER, 'no options are asked for here');
  if (!env.ALPACA_KEY || !env.ALPACA_SECRET) throw new ProviderError(PROVIDER, 'no Alpaca key set', 'nokey');
  const o = { headers: { 'APCA-API-KEY-ID': env.ALPACA_KEY, 'APCA-API-SECRET-KEY': env.ALPACA_SECRET, accept: 'application/json' }, timeout: TIMEOUT };
  const enc = encodeURIComponent, tr = await call(L, PROVIDER, `${DATA}/v2/stocks/${enc(sym)}/trades/latest?feed=iex`, o), spot = Number(tr && tr.trade && tr.trade.p);
  if (!(spot > 0)) throw noteBad(L, PROVIDER, 'no price for ' + sym);
  const today = nyDate(now), last = new Date(now + MAX_DAYS * DAY).toISOString().slice(0, 10);
  const list = (q) => call(L, PROVIDER, CONTRACTS + '?' + new URLSearchParams({ underlying_symbols: sym, status: 'active', limit: '10000', ...q }), { ...o, text: true });
  const strikes = (band) => ({ strike_price_gte: (spot * (1 - band)).toFixed(2), strike_price_lte: (spot * (1 + band)).toFixed(2) });
  const at = Object.keys(openInterest(await list({ expiration_date_gte: today, expiration_date_lte: last, ...strikes(0.03) })));
  const days = pickExpiries([...new Set(at.map((x) => (parseOcc(x) || {}).exp).filter(Boolean))].sort());
  if (!days.length) return { symbol: sym, spot, iv30: null, at: now, delayed: true, expiries: [] };   // it has no options
  let err = null;
  const got = await Promise.all(days.map(async (exp) => {
    const s = strikes(bandOf(daysTo(exp, now)));
    try {
      const [oi, snaps] = await Promise.all([list({ expiration_date: exp, ...s }).then(openInterest),
        call(L, PROVIDER, `${DATA}/v1beta1/options/snapshots/${enc(sym)}?` + new URLSearchParams({ feed: 'indicative', limit: '1000', expiration_date: exp, ...s }), o)]);
      return expiryOf(exp, snaps && snaps.snapshots, oi);
    } catch (e) { if (!(e instanceof ProviderError)) throw e; err = e; return null; }
  }));
  const expiries = got.filter((e) => e && e.c.length && e.p.length);
  if (!expiries.length) throw err || noteBad(L, PROVIDER, 'no options in the chain');
  return { symbol: sym, spot, iv30: iv30Of(expiries, spot, now), at: now, delayed: true, expiries };
}

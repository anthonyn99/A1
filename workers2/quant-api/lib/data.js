// The data gateway's two chains: quotes and bars, each falling through its
// providers in order until every symbol (or every stretch of history) is
// answered. A provider that fails, is at its cap or has no key is passed
// over and named in `tried`. Nothing old is ever served in place of an answer.
import * as alpaca from '../providers/alpaca.js';
import * as yahoo from '../providers/yahoo.js';
import { finnhub, publicCom, tiingo } from '../providers/others.js';
import * as cryptoData from '../providers/crypto.js';
import { isCrypto } from './crypto.js';
import { ProviderError } from './net.js';
import { getSplits, resplit, smallSplits, SPLITS_BACK_DAYS } from './splits.js';
import { BASE_TF, INTRADAY, mergeBars, toTimeframe, within } from './bars.js';
import { isTracker, isYield, yieldBars, yieldQuotes } from '../providers/trackers.js';
import { gapBars } from '../providers/tracker-gap.js';
import { nyClock } from './time.js';
import { overnightSession } from './night-watch.js';
import { isTradingDay, addDays } from './holidays.js';

/* ── quotes ─────────────────────────────────────────────────────────────── */
export const QUOTE_CHAIN = [
  { name: 'alpaca', has: alpaca.has, quotes: alpaca.quotes },
  { name: 'public', has: publicCom.has, quotes: (L, e, s, n) => publicCom.quotes(L, e, s, n) },
  { name: 'finnhub', has: finnhub.has, quotes: (L, e, s, n) => finnhub.quotes(L, e, s, n) },
  { name: 'yahoo', has: () => true, quotes: yahoo.quotes },
];
export const MAX_SYMBOLS = 60;

/** Upper-case, de-duplicated, valid symbols (A-Z 0-9 . - ^ =), at most 60. */
export function parseSymbols(s) {
  const list = [...new Set(String(s || '').toUpperCase().split(',').map((x) => x.trim()).filter(Boolean))];
  if (list.some((x) => !/^\^?[A-Z0-9][A-Z0-9.\-=]{0,14}$/.test(x))) throw Object.assign(new Error('a symbol is not valid'), { status: 400 });
  if (list.length > MAX_SYMBOLS) throw Object.assign(new Error('at most ' + MAX_SYMBOLS + ' symbols'), { status: 400 });
  return list;
}

/** { quotes: {SYM: Quote}, missing: {SYM: [tried]}, tried: [{provider, error}] } */
export async function getQuotes(L, env, asked, now) {
  const quotes = {}, tried = [];
  // Crypto (B1): Coinbase's 24-hour stats, then Alpaca's crypto trades; never the stock chain.
  const coins = asked.filter(isCrypto), trackers = asked.filter(isTracker);
  const yields = trackers.filter(isYield), benchmarks = trackers.filter((s) => !isYield(s));
  const syms = asked.filter((s) => !isCrypto(s) && !isTracker(s));
  if (coins.length) {
    const got = await cryptoData.quotes(L, env, coins, now);
    for (const s of coins) if (got[s]) quotes[s] = got[s];
    tried.push({ provider: 'crypto', answered: Object.keys(got).length });
  }
  for (const p of QUOTE_CHAIN) {
    const left = syms.filter((s) => !quotes[s]);
    if (!left.length) break;
    if (!p.has(env)) { tried.push({ provider: p.name, error: 'no key' }); continue; }
    try {
      const got = await p.quotes(L, env, left, now);
      for (const s of left) if (got[s]) quotes[s] = got[s];
      const n = left.filter((s) => got[s]).length;
      tried.push({ provider: p.name, answered: n });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      tried.push({ provider: p.name, error: e.message });
    }
  }
  // The overnight session (2026-12-07): no live feed carries it, so the exchanges' overnight prints come from free SIP
  // minute bars, 15 minutes late, and replace any older price (the 8 PM one from IEX).
  if (syms.length && overnightSession(now) && alpaca.has(env)) {
    try {
      const got = await alpaca.nightQuotes(L, env, syms, now);
      let n = 0;
      for (const s of syms) if (got[s] && (!quotes[s] || !(quotes[s].t >= got[s].t))) { quotes[s] = got[s]; n++; }
      tried.push({ provider: 'alpaca-sip', answered: n });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      tried.push({ provider: 'alpaca-sip', error: e.message });
    }
  }
  for (const [provider, symbols, fetchQuotes] of [['fred', yields, () => yieldQuotes(L, env, yields, now)],
    ['yahoo', benchmarks, () => yahoo.quotes(L, env, benchmarks, now)]]) {
    if (!symbols.length) continue;
    try {
      const got = await fetchQuotes();
      Object.assign(quotes, got);
      tried.push({ provider, answered: Object.keys(got).length });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      tried.push({ provider, error: e.message });
    }
  }
  const missing = {};
  for (const s of asked) if (!quotes[s]) missing[s] = isCrypto(s) ? ['coinbase', 'alpaca'] : isTracker(s) ? [isYield(s) ? 'fred' : 'yahoo'] : [...new Set(tried.filter((t) => QUOTE_CHAIN.some((p) => p.name === t.provider)).map((t) => t.provider))];
  return { quotes, missing, tried };
}

/* ── bars ───────────────────────────────────────────────────────────────── */
// Alpaca's history starts in 2016; older daily bars come from Yahoo.
export const ALPACA_START = Date.UTC(2016, 0, 4);
const BARS = {
  fred: { has: () => true, bars: yieldBars },
  alpaca: { has: alpaca.has, bars: alpaca.bars },
  alpacaCrypto: { has: () => true, bars: (L, e, s, tf, f, t) => cryptoData.alpacaBars(L, e, s, tf, f, t) },
  coinbase: { has: () => true, bars: (L, e, s, tf, f, t) => cryptoData.coinbaseBars(L, s, tf, f, t) },
  yahoo: { has: () => true, bars: yahoo.bars },
  tiingo: { has: tiingo.has, bars: (L, e, s, tf, f, t, a) => tiingo.bars(L, e, s, tf, f, t, a) },
};
const CHAIN = { intraday: ['alpaca', 'yahoo'], daily: ['alpaca', 'yahoo', 'tiingo'], old: ['yahoo', 'tiingo'], crypto: ['alpacaCrypto', 'coinbase'] };

/** One stretch of history from the first provider in `names` that answers. */
async function stretch(L, env, names, sym, tf, from, to, adj, now, tried) {
  let empty = null;   // a provider that answered with no bars (a weekend-only piece): kept, if no one after it can answer
  for (const n of names) {
    const p = BARS[n];
    if (!p.has(env)) { tried.push({ provider: n, error: 'no key' }); continue; }
    try {
      const b = await p.bars(L, env, sym, tf, from, to, adj, now);
      if (!b) { tried.push({ provider: n, error: 'does not serve ' + tf }); continue; }
      if (!b.length && n !== names[names.length - 1]) { tried.push({ provider: n, error: 'no bars' }); empty = empty || { bars: b, provider: b.provider || n, clipped: !!b.clipped }; continue; }
      tried.push({ provider: n, answered: b.length });
      return { bars: b, provider: b.provider || n, clipped: !!b.clipped };
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      tried.push({ provider: n, error: e.message });
    }
  }
  return empty;
}

/** The live edge's prices from the whole market (Tony 2026-12-01, INTC: "the green bar right at market open has wicks
 *  up and down, but TradeHub shows a flat line"). Alpaca's free edge (the newest 16 minutes) is IEX's trades only, a
 *  few percent of the market's: before the open a 5-minute bar can be one or two trades, drawn as a flat line, until
 *  the SIP re-read 16 minutes later. Each edge bar takes Yahoo's open, high, low and close for the same bar start
 *  (all exchanges, near live): open and close Yahoo's, high and low the wider of the two, the forming bar keeping
 *  IEX's latest price as its close. Its volume stays marked 'iex' (Yahoo has none before and after the session), so the
 *  page still re-reads it from SIP. Pure: Yahoo's bars → `bars` patched in place; returns how many changed. */
export function edgeFromYahoo(bars, ybars, now, len) {
  const y = new Map((ybars || []).map((b) => [b.t, b]));
  let n = 0;
  for (const b of bars) {
    if (b.vx !== 'iex') continue;
    const x = y.get(b.t);
    if (!x || !(x.h >= x.l) || !(x.o > 0) || !(x.c > 0)) continue;
    const closed = b.t + len <= now;
    if (closed) b.ye = 1;   // the page's healer stops re-reading a closed edge bar once it has the market's prices
    const o = x.o, h = Math.max(b.h, x.h), l = Math.min(b.l, x.l), c = closed ? x.c : b.c;
    if (o !== b.o || h !== b.h || l !== b.l || c !== b.c) { b.o = o; b.h = Math.max(h, o, c); b.l = Math.min(l, o, c); b.c = c; n++; }
  }
  return n;
}
const BAR_LEN = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000 };
async function fillEdge(L, env, sym, tf, s, adj, now, tried) {
  const first = s.bars.find((b) => b.vx === 'iex');
  if (!first || !BAR_LEN[tf]) return;
  try {
    const y = await yahoo.bars(L, env, sym, tf, first.t, now, adj, now);
    const n = y && y.length ? edgeFromYahoo(s.bars, y, now, BAR_LEN[tf]) : 0;
    tried.push({ provider: 'yahoo', edge: n });
  } catch (e) { if (!(e instanceof ProviderError)) throw e; tried.push({ provider: 'yahoo', edge: 0, error: e.message }); }
}

/** NYSE trading days missing between neighbouring daily bars ('YYYY-MM-DD', oldest first, at most `max`).
 *  Daily bars are stamped New York midnight; +12 h reads the day safely. */
export function dailyHoles(bars, max = 40) {
  const out = [], day = (t) => nyClock(t + 12 * 3_600_000).date;
  for (let i = 1; i < (bars || []).length && out.length < max; i++) {
    const b = day(bars[i].t);
    for (let d = addDays(day(bars[i - 1].t), 1); d < b && out.length < max; d = addDays(d, 1)) if (isTradingDay(d)) out.push(d);
  }
  return out;
}
/** A daily stretch from Alpaca (or Tiingo) with trading days missing inside it (Tony's SNDK, 2026-11-30: Alpaca
 *  had no daily bars for Nov 20-27 after the 8-for-1 split, so Nov 19 sat next to Nov 30 and the Streaks card
 *  read 7 down for a stock up two days running): those days come from Yahoo; the provider's own bars win. */
async function fillHoles(L, env, sym, s, now, tried) {
  const holes = dailyHoles(s.bars);
  if (!holes.length) return;
  const a = Date.parse(addDays(holes[0], -1) + 'T00:00:00Z'), b = Date.parse(addDays(holes[holes.length - 1], 2) + 'T00:00:00Z');
  try {
    const y = await yahoo.bars(L, env, sym, '1d', a, b, true, now);
    const want = new Set(holes), add = (y || []).filter((x) => want.has(nyClock(x.t + 12 * 3_600_000).date));
    tried.push({ provider: 'yahoo', filled: add.length, holes: holes.length });
    if (add.length) { s.bars = mergeBars(add, s.bars); s.provider += '+yahoo'; }
  } catch (e) { if (!(e instanceof ProviderError)) throw e; tried.push({ provider: 'yahoo', error: 'holes: ' + e.message }); }
}

/** Did Alpaca refuse (its limit, a timeout, the skip window) rather than say it has no bars? Whoever answered in its place keeps
 *  only the last weeks of intraday bars, so that answer is never "complete": the page and this worker kept such half-empty
 *  months for good until 2026-12-25. */
export const alpacaRefused = (tried) => { const a = (tried || []).find((x) => x.provider === 'alpaca'); return !!a && !!a.error && a.error !== 'no bars' && a.error !== 'no key'; };
/** { symbol, tf, bars, provider, complete, tried } or null when nobody answered. */
/** `edge: false` skips the Yahoo patch of the IEX edge bars (fillEdge): the PC's strategist reads (edge=0) re-read those
 *  bars from the SIP on their next top-up anyway, and the patch cost one Yahoo call per read (2026-12-10: Yahoo at its cap). */
export async function getBars(L, env, sym, tf, from, to, adj, now, { night = false, edge = true } = {}) {
  const base = BASE_TF[tf] || tf, tried = [];
  const parts = [];
  if (isTracker(sym)) {
    const r = await stretch(L, env, [isYield(sym) ? 'fred' : 'yahoo'], sym, base, from, to, adj, now, tried);
    if (!r) return null;
    if (r.provider === 'yahoo' && INTRADAY.has(base)) try {
      const add = await gapBars(L, sym, base, r.bars, r.bars.last, from, to, now);
      if (add.length) { tried.push({ provider: 'cnbc-chart', answered: add.length }); r.bars = mergeBars(r.bars, add); r.provider += '+cnbc'; }
    } catch (e) { if (!(e instanceof ProviderError)) throw e; tried.push({ provider: 'cnbc-chart', error: e.message }); }
    return { symbol: sym, tf, bars: toTimeframe(within(r.bars, from, to), tf, { continuous: !isYield(sym) }), provider: r.provider, complete: !r.clipped, tried };
  }
  if (isCrypto(sym)) {
    // Crypto (B1): Alpaca's crypto bars, then Coinbase; no split re-basing, UTC 4-hour buckets.
    // B4 (ask 44): Alpaca's crypto volume is its own small venue's (a fraction of a coin a bar), so
    // Coinbase answers first whenever the span fits its free page budget; Alpaca's bars, when they are
    // used, carry their volume as partial (vx 'part': drawn faint, never counted as the market's).
    const names = cryptoData.coinbaseFits(sym, base, from, to) ? ['coinbase', 'alpacaCrypto'] : CHAIN.crypto;
    const s = await stretch(L, env, names, sym, base, from, to, adj, now, tried);
    if (!s) return null;
    let bars = s.provider === 'alpacaCrypto' ? s.bars.map((b) => ({ ...b, vx: 'part' })) : s.bars, provider = s.provider, clipped = s.clipped;
    // Alpaca's crypto history starts in 2021: older DAILY bars from Coinbase (BTC from 2015).
    if (base === '1d' && s.provider === 'alpacaCrypto' && from < cryptoData.AP_CRYPTO_START && bars.length && bars[0].t > from + 7 * 86_400_000) {
      try {
        const old = await cryptoData.coinbaseBars(L, sym, '1d', from, bars[0].t - 1);
        if (old && old.length) { bars = mergeBars(old, bars); provider = 'coinbase+alpacaCrypto'; clipped = clipped || !!old.clipped; }
      } catch (e) { if (!(e instanceof ProviderError)) throw e; tried.push({ provider: 'coinbase', error: e.message }); clipped = true; }
    }
    return { symbol: sym, tf, bars: toTimeframe(within(bars, from, to), tf, { crypto: true }), provider, complete: !clipped, tried };
  }
  // The splits back to the range's start (one list, kept 6 h), and each stretch's small ones put in before sources are mixed.
  let splits = [];
  if (adj) { const y = (now - from) / (365.25 * 86_400_000); try { splits = await getSplits(L, env, sym, now, { years: y * 365.25 > SPLITS_BACK_DAYS ? Math.min(16, 5 * Math.ceil(y / 5)) : 0 }); } catch (e) { if (!(e instanceof ProviderError)) throw e; } }
  const small = (s) => { if (s && s.bars) s.bars = smallSplits(s.bars, splits, s.provider); return s; };
  if (INTRADAY.has(base)) {
    const s = small(await stretch(L, env, CHAIN.intraday, sym, base, from, to, adj, now, tried));
    if (s) parts.push(s);
    else return null;
    if (s.provider === 'alpaca' && edge) await fillEdge(L, env, sym, base, s, adj, now, tried);
  } else {
    // Older than Alpaca's start: Yahoo, then Tiingo. From then on: Alpaca first.
    if (from < ALPACA_START) {
      const s = small(await stretch(L, env, CHAIN.old, sym, base, from, Math.min(to, ALPACA_START - 1), adj, now, tried));
      parts.push(s || { failed: true });
    }
    if (to >= ALPACA_START) {
      const s = small(await stretch(L, env, CHAIN.daily, sym, base, Math.max(from, ALPACA_START), to, adj, now, tried));
      parts.push(s || { failed: true });
      if (s && s.provider !== 'yahoo') await fillHoles(L, env, sym, s, now, tried);
    }
    if (!parts.some((p) => p.bars)) return null;
  }
  // History from before Alpaca's start that Yahoo served is checked against Tiingo.
  let check = null;
  if (!INTRADAY.has(base) && from < ALPACA_START && parts[0] && parts[0].provider === 'yahoo' && tiingo.has(env)) {
    try { check = { by: 'tiingo', ...compareReturns(parts[0].bars, await tiingo.raw(L, env, sym, from, Math.min(to, ALPACA_START - 1))) }; }
    catch (e) { if (!(e instanceof ProviderError)) throw e; check = { by: 'tiingo', error: e.message }; }
  }
  const ok = parts.filter((p) => p.bars);
  // Trim the base bars first, so a week or month that began before `from` still comes out.
  let base0 = within(mergeBars(...ok.map((p) => p.bars)), from, to);
  // A provider still on the old share basis after a split (Alpaca's history lags the ex-date): the
  // split events from the sources put it right (lib/splits.js; a split already applied is left alone).
  if (adj && base0.length > 1) base0 = resplit(base0, splits);
  let bars = toTimeframe(base0, tf), nightStatus;
  if (night && INTRADAY.has(base)) {
    try {
      const overnight = await alpaca.overnightBars(L, env, sym, base, from, to, adj, now);
      const eligible = (overnight || []).filter((b) => {
        const m = nyClock(b.t).minutes;
        return m < 240 || m >= 1200;
      });
      // The exchanges' own overnight bars (free SIP carries them since 2026-12-06) win over Blue Ocean's, one venue
      // of many; BOATS fills only what SIP has not (20:00-21:00, before the exchanges open, and anything SIP lacks).
      const have = new Set(base0.map((b) => b.t)), extra = eligible.filter((b) => !have.has(b.t));
      bars = toTimeframe(mergeBars(base0, extra), tf);
      nightStatus = overnight == null ? 'unavailable' : eligible.length ? 'delayed' : 'empty';
      tried.push({ provider: 'alpaca-boats', answered: eligible.length });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      nightStatus = 'unavailable';
      tried.push({ provider: 'alpaca-boats', error: e.message });
    }
  }
  return {
    symbol: sym, tf, bars,
    provider: [...new Set(ok.map((p) => p.provider))].join('+'),
    complete: !(INTRADAY.has(base) && alpacaRefused(tried)) && ok.length === parts.length && !ok.some((p) => p.clipped) && nightStatus !== 'unavailable',
    tried,
    ...(nightStatus ? { night: nightStatus } : {}),
    ...(check ? { check } : {}),
  };
}

export const CHECK_TOL = 0.01, CHECK_LIST = 20;
/** Yahoo's old daily bars against Tiingo's raw closes, by DAILY RETURN (a
 *  return does not change with split adjustment, so the two need not be
 *  adjusted alike). A day is compared when both sources have it and the day
 *  before, and Tiingo shows no split that day. → `{ days, mismatches: [{ t,
 *  yahoo, tiingo }] (at most 20), more }`, returns as fractions; a mismatch
 *  differs by more than 1 point. */
export function compareReturns(yahooBars, raw) {
  const tb = new Map((raw || []).map((r, i) => [r.t, { ...r, prev: i ? raw[i - 1] : null }]));
  let days = 0, more = 0;
  const mismatches = [];
  for (let i = 1; i < (yahooBars || []).length; i++) {
    const y0 = yahooBars[i - 1], y1 = yahooBars[i], t1 = tb.get(y1.t);
    if (!t1 || !t1.prev || t1.prev.t !== y0.t || t1.split !== 1 || !(y0.c > 0) || !(t1.prev.c > 0)) continue;
    days++;
    const ry = y1.c / y0.c - 1, rt = t1.c / t1.prev.c - 1;
    if (Math.abs(ry - rt) > CHECK_TOL) { if (mismatches.length < CHECK_LIST) mismatches.push({ t: y1.t, yahoo: ry, tiingo: rt }); else more++; }
  }
  return { days, mismatches, more };
}

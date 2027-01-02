// Quant refinements R7 (A1-Priv docs/TradeHub/quant/r1-07.md) and Batch 2 B1 (r2-01.md): the data
// for three cards. Yahoo answers HTTP 406 to Cloudflare (Tony's screenshot, 2026-11-20), so:
//
//   GET /summary?symbol=X[&fresh=1]  { symbol, src, at, facts: { analysis, stats, statSrc? }, failed?, yahoo? }
//        The Analysis and Key Stats cards. Yahoo's quoteSummary first (dossier part 'yahoo',
//        SUMMARY_TTL); when Yahoo fails, rests (FAIL_TTL) or is known down (YAHOO_DOWN_S, any Yahoo
//        failure), the stats come from Nasdaq and Finnhub (providers/nasdaq-stats.js, dossier part
//        'stats', SUMMARY_TTL) with each field's source in `statSrc`; `yahoo` says why Yahoo was not
//        used. Analysis then falls back to the dossier on the page, as before.
//        Since 2026-12-31 Tony's PC brings Yahoo's answer once a day (Yahoo and, since December 16, Nasdaq refuse Cloudflare,
//        and Finnhub alone left most of Key Stats empty): a copy it brought serves PC_TTL, and an older one still fills
//        the fields the free routes lack.
//   GET /summary/want  { want: [SYM…] }   what the PC should read now: tickers looked at in 14 days with no copy under PC_DUE
//   POST /summary      { items: { SYM: quoteSummary's result }, none: [SYM…], nasdaq: { SYM: { target, estimates } }, calls }
//                      → { stored }   (A1-Priv tools/stats-feed.mjs). `nasdaq`: Nasdaq's two analyst answers, kept as the
//                      dossier's parts; `calls`: how the PC's own reads went (lib/macro.js noteCalls)
//   GET /heatmap?symbols=A,B,…[&fresh=1]  { items: { SYM: { cap, chg, price, t, name } }, asOf, src, missing }
//        The Heat Map: up to HEAT_MAX symbols. Today's price and change from Alpaca's stock snapshots
//        (200 a call), the share count from Nasdaq's screener (read daily by the PC, providers/screener.js),
//        cap = shares × price. Yahoo's batch quote only when Alpaca fails and Yahoo is not known down.
//        fresh=1 (the card's refresh button): no cached copy older than HEAT_FRESH_MS, and Yahoo tried even when resting.
//        Kept in the edge cache HEAT_LIVE_S in market hours (04:00-20:00 New York), HEAT_QUIET_S outside.
import { fail, json } from './http.js';
import { Ledger } from './ledger.js';
import { bodyOf, symOf } from './charts.js';
import { ProviderError } from './net.js';
import { marketHours } from './time.js';
import { jsonCache } from './dossier.js';
import * as Y from '../providers/yahoo-session.js';
import * as A from '../providers/alpaca.js';
import { shares as screenerShares } from '../providers/screener.js';
import { stats as freeStats } from '../providers/nasdaq-stats.js';
import { targetFacts, estimatesFacts } from '../providers/fundamentals.js';
import { noteCalls } from './macro.js';

const HOUR = 3600_000;
export const PC_TTL = 26 * HOUR, PC_DUE = 20 * HOUR, PC_KEEP = 10 * 24 * HOUR, WANT_MAX = 90, POST_MAX = 12;
export const SUMMARY_TTL = 6 * HOUR, FAIL_TTL = HOUR, HEAT_MAX = 600, HEAT_LIVE_S = 120, HEAT_QUIET_S = 1800, HEAT_LAST_S = 86400, YAHOO_DOWN_S = 3600, HEAT_FRESH_MS = 15_000;
/** One flag for every Yahoo route: a Yahoo failure is not tried again for an hour, for any symbol. */
const DOWN_KEY = 'https://quant-api.cache/yahoo-down';
export const yahooDown = async () => { const d = await jsonCache.get(DOWN_KEY); return d && d.why ? d.why : null; };
const markDown = (why) => jsonCache.put(DOWN_KEY, { why, at: Date.now() }, YAHOO_DOWN_S);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
const noTable = (e) => /no such table/i.test(String((e && e.message) || e));

/** GET /summary?symbol=X: Yahoo's analysts, targets and key stats; Nasdaq and Finnhub's stats when Yahoo cannot answer. */
export async function getSummary(env, url, ctx, later) {
  const sym = symOf(url.searchParams.get('symbol'));
  if (sym.startsWith('^')) throw fail(400, 'symbol= (a stock or fund) is needed');
  const fresh = url.searchParams.get('fresh') === '1', now = Date.now();
  let row = null;
  try { row = await env.DB.prepare("SELECT at, src, body, error, err_at FROM dossier_parts WHERE symbol = ? AND part = 'yahoo'").bind(sym).first(); }
  catch (e) { if (!noTable(e)) throw e; }
  const facts = row && row.at > 0 ? parse(row.body) : null;
  const byPc = !!facts && row.src === 'yahoo-pc', held = () => json({ ok: true, symbol: sym, src: 'yahoo', at: row.at, facts });
  if (byPc && now - row.at < PC_TTL && !fresh) return held();
  if (facts && (now - row.at < SUMMARY_TTL) && !fresh) return json({ ok: true, symbol: sym, src: 'yahoo', at: row.at, facts });
  // A failure rests an hour (no call), and so does Yahoo itself once it refused anything, unless Tony asks again (fresh=1).
  let why = null;
  if (!fresh && row && row.error && row.err_at && now - row.err_at < FAIL_TTL) why = row.error + ' (tried ' + Math.round((now - row.err_at) / 60000) + ' minutes ago)';
  else if (!fresh) { const down = await yahooDown(); if (down) why = 'yahoo: ' + down + ' (resting for every symbol)'; }
  const L = await Ledger.load(env, now);
  try {
    if (!why) {
      try {
        const f = await Y.summary(L, sym, jsonCache, now);
        await env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, 'yahoo', ?, 'yahoo', ?, NULL, NULL) "
          + 'ON CONFLICT (symbol, part) DO UPDATE SET at = excluded.at, src = excluded.src, body = excluded.body, error = NULL, err_at = NULL').bind(sym, now, JSON.stringify(f)).run().catch((e) => { if (!noTable(e)) throw e; });
        return json({ ok: true, symbol: sym, src: 'yahoo', at: now, facts: f });
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        why = 'yahoo: ' + e.message;
        await env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, 'yahoo', 0, 'yahoo', '{}', ?, ?) "
          + 'ON CONFLICT (symbol, part) DO UPDATE SET error = excluded.error, err_at = excluded.err_at').bind(sym, why, now).run().catch((x) => { if (!noTable(x)) throw x; });
        // A symbol Yahoo does not know says nothing about Yahoo; anything else rests every Yahoo route an hour.
        if (!/HTTP 404/.test(e.message)) await markDown(e.message);
      }
    }
    // Refresh pressed and Yahoo refused this server again: the copy the PC brought today is still the best there is.
    if (byPc && now - row.at < PC_TTL) return held();
    // B1: the stats from Nasdaq and Finnhub. Yahoo's last analysis (if any) still answers, marked by `failed`.
    const alt = await altStats(env, L, sym, now, fresh);
    if (alt && Object.keys(alt.stats).length) {
      if (facts && facts.stats && now - row.at < PC_KEEP) for (const [k, v] of Object.entries(facts.stats)) if (alt.stats[k] == null && !DAY_FIELDS.has(k)) { alt.stats[k] = v; alt.statSrc[k] = 'yahoo'; }
      return json({ ok: true, symbol: sym, src: 'nasdaq', at: alt.at, facts: { analysis: facts ? facts.analysis : undefined, stats: alt.stats, statSrc: alt.statSrc }, analysisAt: facts ? row.at : null, failed: why, yahoo: why });
    }
    // The old facts (if any) still answer, marked with their time; the page says how old they are.
    return json({ ok: true, symbol: sym, src: 'yahoo', at: facts ? row.at : null, facts, failed: why });
  } finally { await later(ctx, L.flush(ctx)); }
}

/** A day's own numbers: an old copy's are another day's, so they never fill a gap. */
const DAY_FIELDS = new Set(['open', 'prevClose', 'dayHigh', 'dayLow', 'volume', 'priceAt']);

/** GET /summary/want: the tickers whose stats or dossier were read in the last 14 days and whose copy of Yahoo is due. */
export async function getSummaryWant(env) {
  const now = Date.now();
  const r = await env.DB.prepare("SELECT DISTINCT symbol FROM dossier_parts WHERE part IN ('stats', 'calendar', 'yahoo') AND max(at, coalesce(err_at, 0)) > ? "
    + "AND symbol NOT IN (SELECT symbol FROM dossier_parts WHERE part = 'yahoo' AND (at > ? OR (src = 'yahoo-pc' AND error = 'none' AND err_at > ?))) ORDER BY symbol LIMIT ?")
    .bind(now - 14 * 24 * HOUR, now - PC_DUE, now - PC_DUE, WANT_MAX).all();
  return json({ ok: true, want: (r.results || []).map((x) => x.symbol).filter((s) => !s.startsWith('^')) });
}

/** POST /summary: Yahoo's answers as the PC read them, kept as part 'yahoo'. `none` = Yahoo does not know it (asked again in PC_DUE). */
export async function postSummary(env, req) {
  const b = await bodyOf(req, 1_500_000), items = b && b.items, none = Array.isArray(b && b.none) ? b.none : [], now = Date.now();
  if (!items || typeof items !== 'object' || Array.isArray(items)) throw fail(400, 'items is needed');
  const stmts = [], stored = [];
  for (const [k, x] of Object.entries(items).slice(0, POST_MAX)) {
    const sym = symOf(k), f = x && typeof x === 'object' ? Y.summaryFacts(x, now) : null;
    if (!f || !Object.keys(f.stats).length) continue;
    stmts.push(env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, 'yahoo', ?, 'yahoo-pc', ?, NULL, NULL) "
      + 'ON CONFLICT (symbol, part) DO UPDATE SET at = excluded.at, src = excluded.src, body = excluded.body, error = NULL, err_at = NULL').bind(sym, now, JSON.stringify(f)));
    stored.push(sym);
  }
  for (const k of none.slice(0, WANT_MAX)) stmts.push(env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, 'yahoo', 0, 'yahoo-pc', '{}', 'none', ?) "
    + "ON CONFLICT (symbol, part) DO UPDATE SET src = 'yahoo-pc', error = excluded.error, err_at = excluded.err_at").bind(symOf(k), now));
  for (const [k, x] of Object.entries((b && b.nasdaq) || {}).slice(0, POST_MAX)) {
    for (const [part, f] of [['target', targetFacts(x && x.target)], ['estimates', x && x.estimates ? estimatesFacts(x.estimates) : null]]) {
      if (!x || !x[part]) continue;
      // Nasdaq answered without one (a fund has no target): remembered like the dossier's own empty answers.
      stmts.push(f ? env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, ?, ?, 'nasdaq', ?, NULL, NULL) "
        + 'ON CONFLICT (symbol, part) DO UPDATE SET at = excluded.at, src = excluded.src, body = excluded.body, error = NULL, err_at = NULL').bind(symOf(k), part, now, JSON.stringify(f))
        : env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, ?, 0, 'nasdaq', '{}', ?, ?) "
          + 'ON CONFLICT (symbol, part) DO UPDATE SET error = excluded.error, err_at = excluded.err_at').bind(symOf(k), part, 'nodata: nasdaq: no target for ' + symOf(k), now));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (b.calls) await noteCalls(env, b.calls, now);
  return json({ ok: true, stored });
}

/** The free routes' stats for `sym`, kept as dossier part 'stats' for SUMMARY_TTL → { at, stats, statSrc } or null. */
async function altStats(env, L, sym, now, fresh) {
  let row = null;
  try { row = await env.DB.prepare("SELECT at, body FROM dossier_parts WHERE symbol = ? AND part = 'stats'").bind(sym).first(); }
  catch (e) { if (!noTable(e)) throw e; }
  const kept = row && row.at > 0 ? parse(row.body) : null;
  if (kept && !fresh && now - row.at < SUMMARY_TTL) return { at: row.at, ...kept };
  const got = await freeStats(L, env, sym);
  if (!Object.keys(got.stats).length) return kept ? { at: row.at, ...kept } : null;
  // Nasdaq's own page refused: the share count the PC posted (the heat map's) still fills Shares out and % Turnover.
  if (got.stats.shares == null) { const w = (await screenerShares(L, jsonCache, now, env).catch(() => ({})))[sym]; if (w) { got.stats.shares = w.n; got.statSrc.shares = 'nasdaq'; } }
  await env.DB.prepare("INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, 'stats', ?, 'nasdaq', ?, NULL, NULL) "
    + 'ON CONFLICT (symbol, part) DO UPDATE SET at = excluded.at, src = excluded.src, body = excluded.body, error = NULL, err_at = NULL').bind(sym, now, JSON.stringify(got)).run().catch((e) => { if (!noTable(e)) throw e; });
  return { at: now, ...got };
}

/** A short, stable cache key for a set of symbols (order does not matter). */
async function keyOf(syms) {
  const text = syms.slice().sort().join(',');
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return 'https://quant-api.cache/heatmap/' + [...d.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** GET /heatmap?symbols=…: market cap and the day's change for each (Alpaca × Nasdaq's share counts; Yahoo as a fallback). */
export async function getHeatmap(env, url, ctx, later) {
  const syms = [...new Set(String(url.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => symOf(s)).filter((s) => !s.startsWith('^')))];
  if (!syms.length) throw fail(400, 'symbols= is needed');
  if (syms.length > HEAT_MAX) throw fail(400, `at most ${HEAT_MAX} symbols a request`);
  const now = Date.now(), key = await keyOf(syms), fresh = url.searchParams.get('fresh') === '1';
  const hit = await jsonCache.get(key);
  if (hit && hit.items && !(fresh && !(now - hit.at < HEAT_FRESH_MS))) return json({ ok: true, ...hit, cached: true });
  const L = await Ledger.load(env, now);
  const stale = async (e) => {
    // No source answered (Alpaca rate-limited, Yahoo 406): the last good map still beats an error; the page shows its age.
    const old = await jsonCache.get(key + '/last');
    if (old && old.items) return json({ ok: true, ...old, cached: true, stale: true });
    throw e;
  };
  try {
    let items = {}, src = null;
    const why = [];
    if (A.has(env)) {
      try {
        const [snap, sh] = await Promise.all([A.snapshots(L, env, syms), screenerShares(L, jsonCache, now, env).catch((e) => { why.push('nasdaq: ' + (e.message || e)); return {}; })]);
        for (const s of syms) {
          const x = snap[s];
          if (!x) continue;
          const w = sh[s];
          items[s] = clean({ cap: w ? w.n * x.price : null, chg: x.prev > 0 ? x.price / x.prev - 1 : null, price: x.price, t: x.t, name: w ? w.name : null });
        }
        src = 'alpaca+nasdaq';
        // No share counts (the screener failed): no tile can be sized, so this answer is no answer (never cached).
        if (!Object.values(items).some((x) => x.cap > 0)) { why.push('nasdaq: no share counts'); items = {}; }
      } catch (e) { if (!(e instanceof ProviderError)) throw e; why.push('alpaca: ' + e.message); }
    } else why.push('alpaca: no key');
    if (!Object.keys(items).length) {
      const down = fresh ? null : await yahooDown();
      if (down) return await stale(fail(503, `the heat map could not be read (${why.join('; ')}; Yahoo is resting: ${down})`));
      try { items = await Y.quoteMany(L, syms, jsonCache); src = 'yahoo'; }
      catch (e) { if (!(e instanceof ProviderError)) throw e; await markDown(e.message); return await stale(fail(503, `the heat map could not be read (${[...why, 'yahoo: ' + e.message].join('; ')})`)); }
      if (!Object.keys(items).length) throw fail(503, 'the heat map could not be read: no source had quotes');
    }
    const asOf = Math.max(0, ...Object.values(items).map((x) => x.t || 0)) || now;
    const out = { items, asOf, at: now, src, missing: syms.filter((s) => !items[s]) };
    await jsonCache.put(key, out, marketHours(now) ? HEAT_LIVE_S : HEAT_QUIET_S);
    await jsonCache.put(key + '/last', out, HEAT_LAST_S);
    return json({ ok: true, ...out, cached: false });
  } finally { await later(ctx, L.flush(ctx)); }
}

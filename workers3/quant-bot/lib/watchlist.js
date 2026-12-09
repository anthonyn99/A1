// The watchlist Neo Cortex watches (picked in Neo Cortex settings since 2026-12-09, else the lists TradeHub follows), the universe of every Neo Cortex strategy (Tony 2026-12-05: "all strats should be applicable to
// ANY of my tickers, and the tickers considered should always update when I add or remove one"). quant-api holds the list
// the page last sent (meta row `watchlist`); the bot copies it into bot_meta once every 15 minutes of a trading day
// (GET quant-api /cortex/watchlist, the shared CORTEX_SECRET), so a ticker added (or a new list picked) is traded within 15 minutes
// and one removed stops opening trades (its open positions keep their own stop and exits: they are managed by intent,
// not by universe). core/strategy.js followWatchlist swaps a spec's symbols for this list wherever the bot reads it.
//   GET /watchlist   { ok, symbols, at }   what the bot trades now (the decision check and the page read it)
import { nyClock } from '../core/clock.js';
import { isTradingDay } from '../core/holidays.js';
import { followWatchlist } from '../core/strategy.js';
import { QUANT_API } from './outbox.js';

export const REFRESH_MS = 15 * 60_000;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The stored watchlist → { symbols, at } or null (no table yet reads as null: the specs' own symbols apply). */
export async function readWatchlist(db) {
  try {
    const row = await db.prepare("SELECT v, at FROM bot_meta WHERE k = 'watchlist'").first();
    if (!row) return null;
    const symbols = JSON.parse(row.v);
    return Array.isArray(symbols) && symbols.length ? { symbols, at: row.at } : null;
  } catch { return null; }
}

/** Specs with the current watchlist as their universe (rows: { spec, ... }). */
export async function following(db, rows) {
  const wl = await readWatchlist(db);
  return wl ? rows.map((r) => ({ ...r, spec: followWatchlist(r.spec, wl.symbols) })) : rows;
}

/** Copies quant-api's watchlist when the stored one is over 15 minutes old, 08:30-16:00 New York on a trading day.
 *  → 'same' | 'changed' | 'skipped' | 'error: …'. Never throws (the trading tick goes on with the last list). */
export async function refreshWatchlist(env, at, { fetchFn = fetch } = {}) {
  const { date, minutes } = nyClock(at);
  if (!isTradingDay(date) || minutes < 8 * 60 + 30 || minutes > 16 * 60 || !env.CORTEX_SECRET) return 'skipped';
  try {
    const old = await readWatchlist(env.DB);
    if (old && at - old.at < REFRESH_MS) return 'skipped';
    const r = await fetchFn((env.QUANT_API_URL || QUANT_API) + '/cortex/watchlist', { headers: { 'x-cortex-secret': env.CORTEX_SECRET } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) return 'error: quant-api ' + r.status;
    const symbols = (Array.isArray(j.symbols) ? j.symbols : []).map((s) => String(s).toUpperCase()).filter((s) => /^[A-Z0-9][A-Z0-9.\-]{0,9}$/.test(s));
    if (!symbols.length) return 'skipped';
    const same = old && old.symbols.join() === symbols.join();
    await env.DB.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at')
      .bind('watchlist', JSON.stringify(symbols), at).run();
    return same ? 'same' : 'changed';
  } catch (e) { return 'error: ' + (e && e.message || e); }
}

export async function getWatchlist(env) {
  const wl = await readWatchlist(env.DB);
  return json({ ok: true, symbols: wl ? wl.symbols : null, at: wl ? wl.at : null });
}

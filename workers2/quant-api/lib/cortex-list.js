// The watchlist Neo Cortex watches (Tony 2026-12-09: "in Neo Cortex settings, allow me to choose which watchlist to
// watch ... Neo Cortex should ALWAYS work off of the selected watchlist, and if it's changed, or tickers are added/removed,
// it should adapt to that as well, always"). Meta row `cortex-list` = { id, name, symbols, at } (absent = the lists
// TradeHub follows, the meta row `watchlist`, as before).
//   id 'wb:<n>'   one of Tony's Webull lists: read again here from tradeboard-api (its edge cache, 60 s) at most every
//                 15 minutes per isolate when quant-bot or the runner asks, so a ticker added in Webull's app reaches
//                 Neo Cortex with TradeHub closed; the row is written only when the list's stocks changed
//   other ids     the TradeHub list or one of Tony's own lists: they change only on the page, which sends them on change
//
//   GET  /cortex/list               { ok, pick }                       (Tony's key)  what Settings shows
//   POST /cortex/list { id, name, symbols } | { id: null }   { ok, pick }   (Tony's key)  pick a list, or back to followed
// quant-api /cortex/watchlist (quant-bot, every 15 minutes of a session) and /snapshot (the runner, the page) answer
// with the pick's symbols when one is set.
import { fail, json } from './http.js';

export const CORTEX_MAX = 60;   // a Webull list can hold hundreds; the bot's shards are sized for about this many
export const RECHECK_MS = 15 * 60_000;
export const TRADEBOARD = 'https://tradeboard-api.av1.workers.dev';
const SYM = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const ID = /^(tradehub|wb:[A-Za-z0-9_\-]{1,40}|c:[A-Za-z0-9_\-]{1,40})$/;

/** Stocks only (no coin, index, future or yield), upper case, no repeats, at most CORTEX_MAX. */
export function cleanSymbols(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const s = String(x || '').toUpperCase().trim();
    if (SYM.test(s) && !/USDT?$/.test(s) && !out.includes(s)) out.push(s);
    if (out.length >= CORTEX_MAX) break;
  }
  return out;
}

/** The stored pick → { id, name, symbols, at } or null. */
export function parsePick(row) {
  if (!row) return null;
  try { const p = JSON.parse(row.v); return p && p.id && Array.isArray(p.symbols) ? { id: p.id, name: p.name || null, symbols: p.symbols, at: row.at } : null; } catch (e) { return null; }
}
export async function readPick(env) {
  return parsePick(await env.DB.prepare("SELECT v, at FROM meta WHERE k = 'cortex-list'").first());
}
async function writePick(env, pick, now) {
  await env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at')
    .bind('cortex-list', JSON.stringify({ id: pick.id, name: pick.name, symbols: pick.symbols }), now).run();
}

/** A Webull list's stocks from tradeboard-api's answer ({ lists: [{ id, name, tickers: [{ symbol, exchange }] }] }), or null. */
export function webullStocks(answer, id) {
  const l = (answer && Array.isArray(answer.lists) ? answer.lists : []).find((x) => x && 'wb:' + x.id === id);
  if (!l) return null;
  const rows = (Array.isArray(l.tickers) ? l.tickers : []).filter((t) => t && !/CCC|CRYPTO|INDEX|CURRENCY|_IDX/i.test(String(t.exchange || '')));
  return { name: String(l.name || '').trim().slice(0, 60) || null, symbols: cleanSymbols(rows.map((t) => t.symbol)) };
}

let checked = { id: null, at: 0 };   // this isolate's last Webull read
/** The pick, brought up to date when it is a Webull list (at most every RECHECK_MS per isolate). Never throws past the
 *  stored pick: a tradeboard-api hiccup keeps the last list. */
export async function freshPick(env, now = Date.now(), { fetchFn = fetch } = {}) {
  const pick = await readPick(env);
  if (!pick || !pick.id.startsWith('wb:') || (checked.id === pick.id && now - checked.at < RECHECK_MS)) return pick;
  checked = { id: pick.id, at: now };
  try {
    const r = await fetchFn(TRADEBOARD + '/api/portfolio/watchlists');
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) return pick;
    const got = webullStocks(j, pick.id);
    if (!got || !got.symbols.length) return pick;   // a list deleted in Webull, or emptied: keep the last one (Settings says so)
    if (got.symbols.join() === pick.symbols.join() && (got.name || pick.name) === pick.name) return pick;
    const next = { ...pick, name: got.name || pick.name, symbols: got.symbols, at: now };
    await writePick(env, next, now);
    return next;
  } catch (e) { return pick; }
}

export async function getCortexList(env) {
  return json({ ok: true, pick: await readPick(env), max: CORTEX_MAX });
}

export async function putCortexList(env, req, now = Date.now()) {
  let b;
  try { b = await req.json(); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  if (b && b.id == null) {
    await env.DB.prepare("DELETE FROM meta WHERE k = 'cortex-list'").run();
    return json({ ok: true, pick: null });
  }
  if (!b || !ID.test(String(b.id))) throw fail(400, 'id must be tradehub, wb:<id> or c:<id>');
  const symbols = cleanSymbols(b.symbols);
  if (!symbols.length) throw fail(400, 'that list holds no stocks');
  const pick = { id: String(b.id), name: String(b.name || '').trim().slice(0, 60) || null, symbols, at: now };
  const old = await readPick(env);
  if (!old || old.id !== pick.id || old.name !== pick.name || old.symbols.join() !== symbols.join()) await writePick(env, pick, now);
  if (pick.id.startsWith('wb:')) checked = { id: pick.id, at: now };   // the page just read Webull
  return json({ ok: true, pick: old && old.id === pick.id && old.symbols.join() === symbols.join() && old.name === pick.name ? old : pick });
}

/** Tests only. */
export const _resetCortexList = () => { checked = { id: null, at: 0 }; };

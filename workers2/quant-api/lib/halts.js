// Trading halts (Batch 31 TH1, A1-Priv docs/TradeHub/tax-halts.md): a stock Tony holds or watches is halted → an alert of
// kind `halt`, and another once a resume time is posted. Run by the cron every minute of a New York session.
//
// The source is Nasdaq Trader's public halt feed (every US exchange, no key; its own <ttl> is one minute), with NYSE's
// file of the same halts behind it. One small request a minute. The feed is read with the alert switched off too: the
// Halted label on the Watchlist, the chart and the positions comes from it (GET /alerts/fires `halts`, /widget/rows
// `halt`). D1 is written only when the list really changed.
//
//   meta `halts`       { list: [{ s, n, at, code, resume }], keys: [..], paused }   at and resume in ms; resume null = not posted
//   meta `alert_held`  the tickers he holds, sent by the page with its catalysts (lib/alerts.js putCatalysts)
//
// A halt is one key, ticker + minute, so the same halt never alerts twice and the next pause of that stock does.
import { configOf, fire, standingRules, ruleOf, push, pageUrl } from './alerts.js';
import { nyClock } from './time.js';
import { noteHealth } from './ledger.js';

export const NASDAQ_URL = 'https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts';
export const NYSE_URL = 'https://www.nyse.com/api/trade-halts/current/download';
export const LIST_MAX = 500, KEYS_MAX = 1000, STALE_MS = 30 * 60_000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Nasdaq's halt codes in plain words (nasdaqtrader.com, "Trade Halt Codes").
export const REASONS = Object.freeze({
  T1: 'news pending', T2: 'news released', T3: 'news released', T5: 'price moved too fast', T6: 'unusual market activity',
  T7: 'price moved too fast', T8: 'fund trading halted', T12: 'exchange asked for information', H4: 'listing rules not met', H9: 'filings are late',
  H10: 'suspended by the SEC', H11: 'regulatory concern', O1: 'operations halt', M: 'volatility pause', M1: 'corporate action', M2: 'quote not available',
  LUDP: 'volatility pause', LUDS: 'volatility pause', MWC0: 'market-wide halt', MWC1: 'market-wide halt, level 1', MWC2: 'market-wide halt, level 2',
  MWC3: 'market-wide halt, level 3', MWCQ: 'market-wide halt lifting', IPO1: 'IPO not trading yet', IPOQ: 'IPO quotes open', IPOE: 'IPO quotes extended',
  R1: 'new issue available', R2: 'issue available', R4: 'listing review ended', R9: 'filings received', C3: 'news not coming', C4: 'listing review ended',
  C9: 'filings received', C11: 'halt concluded', D: 'delisted',
});
/** The reason in words: a code it knows, NYSE's own words, or just "halted by the exchange". */
export function reasonOf(code) {
  const c = String(code || '').trim();
  if (REASONS[c.toUpperCase()]) return REASONS[c.toUpperCase()];
  return /^[A-Za-z][A-Za-z ,/()-]{5,60}$/.test(c) ? c.toLowerCase() : 'halted by the exchange';
}

/** A New York day ('12/31/2026' or '2026-12-31') and time ('9:42:04.560') → ms, or null. */
export function nyMs(day, time) {
  const a = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(day || ''), b = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(day || ''), t = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(time || '');
  if ((!a && !b) || !t) return null;
  const [y, mo, d] = a ? [+a[3], +a[1], +a[2]] : [+b[1], +b[2], +b[3]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || +t[1] > 23 || +t[2] > 59) return null;
  // New York is five hours behind UTC, four in summer time: then the first guess reads back an hour late.
  const ms = Date.UTC(y, mo - 1, d, +t[1] + 5, +t[2], +(t[3] || 0));
  return nyClock(ms).minutes === +t[1] * 60 + +t[2] ? ms : ms - 3_600_000;
}
const unXml = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const symOf = (s) => { const v = String(s || '').trim().toUpperCase().replace(/[ /]/g, '.'); return /^[A-Z][A-Z0-9.-]{0,11}$/.test(v) ? v : null; };
const rowOf = (s, n, at, code, resume) => (s && at != null ? { s, n: String(n || '').slice(0, 60), at, code: String(code || '').trim().slice(0, 60), resume: resume == null ? null : resume } : null);

/** Nasdaq's RSS → rows, or null when it is not that feed or was made over STALE_MS ago. */
export function parseNasdaq(xml, now = Date.now()) {
  const t = String(xml || '');
  if (!t.includes('<rss') || !t.includes('</channel>')) return null;
  const parts = t.split('<item>'), made = Date.parse((/<pubDate>([^<]+)<\/pubDate>/.exec(parts[0]) || [])[1] || '');
  if (!Number.isFinite(made) || now - made > STALE_MS) return null;
  const out = [];
  for (const it of parts.slice(1, LIST_MAX + 1)) {
    const end = it.indexOf('<description>'), x = end > 0 ? it.slice(0, end) : it;   // the description repeats it all as a table
    const get = (k) => { const a = x.indexOf('<ndaq:' + k + '>'), b = a < 0 ? -1 : x.indexOf('</ndaq:' + k + '>', a); return b < 0 ? '' : unXml(x.slice(a + k.length + 7, b)); };
    const r = rowOf(symOf(get('IssueSymbol')), get('IssueName'), nyMs(get('HaltDate'), get('HaltTime')), get('ReasonCode'), nyMs(get('ResumptionDate') || get('HaltDate'), get('ResumptionTradeTime')));
    if (r) out.push(r);
  }
  return out;
}
/** One CSV line → its fields (quotes understood). */
function csvLine(l) {
  const out = []; let f = '', q = false;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (c === '"') { if (q && l[i + 1] === '"') { f += c; i++; } else q = !q; } else if (c === ',' && !q) { out.push(f); f = ''; } else f += c;
  }
  out.push(f);
  return out;
}
/** NYSE's CSV (all exchanges) → rows, or null when it is not that file. */
export function parseNyse(csv) {
  const lines = String(csv || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!/^Halt Date,Halt Time,Symbol,Name,Exchange,Reason,Resume Date/.test(lines[0])) return null;
  const out = [];
  for (const l of lines.slice(1, LIST_MAX + 1)) {
    const c = csvLine(l), r = rowOf(symOf(c[2]), c[3], nyMs(c[0], c[1]), c[5], c[7] ? nyMs(c[6] || c[0], c[7]) : null);
    if (r) out.push(r);
  }
  return out;
}

export const keyOf = (r) => `${r.s}:${Math.floor(r.at / 60_000)}`;
/** The halts still on at `now`, the newest of each ticker → { SYM: { at, code, why, resume } }. */
export function activeOf(list, now = Date.now()) {
  const newest = new Map();
  for (const r of list || []) if (r.at <= now && (!newest.has(r.s) || r.at > newest.get(r.s).at)) newest.set(r.s, r);
  const out = {};
  for (const r of newest.values()) if (r.resume == null || r.resume > now) out[r.s] = { at: r.at, code: r.code, why: reasonOf(r.code), resume: r.resume };
  return out;
}
/** "at 9:45 AM" in his zone, with the day in front when that is not today: "Monday at 9:45 AM" (2027-01-02: a halt over a
 *  night or a weekend read as today's). */
const clockIn = (ms, tz, now = ms) => {
  const say = (t, o, z) => new Date(t).toLocaleString('en-US', { timeZone: z, ...o }).replace(/\u202f/g, ' '), ymd = { year: 'numeric', month: 'numeric', day: 'numeric' };
  const f = (z) => (say(ms, ymd, z) === say(now, ymd, z) ? '' : say(ms, { weekday: 'long' }, z) + ' ') + 'at ' + say(ms, { hour: 'numeric', minute: '2-digit' }, z);
  try { return f(tz); } catch (e) { return f('America/New_York') + ' New York'; }
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** The alert's words, times in his own time zone. kind: 'halt' | 'resume'. */
export function wordsOf(r, kind, now, tz) {
  const at = clockIn(r.at, tz, now), back = r.resume == null ? null : clockIn(r.resume, tz, now), why = cap(reasonOf(r.code)), over = r.resume != null && r.resume <= now;
  if (kind === 'resume') return { title: over ? `${r.s} is trading again` : `${r.s} resumes ${back}`, body: `${why} · halted ${at}${over ? ', resumed ' + back : ''}` };
  if (over) return { title: `${r.s} was halted, now trading`, body: `${why} · halted ${at}, resumed ${back}` };
  return { title: `${r.s} halted: ${reasonOf(r.code)}`, body: back ? `Halted ${at} · resumes ${back}` : `Halted ${at} · no resume time yet. Orders and stops cannot fill until it reopens.` };
}

/** The feed now: Nasdaq's, else NYSE's → { from, rows, why: what Nasdaq's said when NYSE's answered }; throws when neither answers. */
export async function readFeed(fetchFn = fetch, now = Date.now()) {
  const errs = [];
  for (const [name, url, parse] of [['nasdaq', NASDAQ_URL, parseNasdaq], ['nyse', NYSE_URL, parseNyse]]) {
    try {
      const r = await fetchFn(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
      const rows = r.ok ? parse(await r.text(), now) : null;
      if (rows) return { from: name, rows, why: errs.join('; ') || null };
      errs.push(name + ' ' + (r.ok ? 'sent something else' : r.status));
    } catch (e) { errs.push(name + ' ' + (e.message || e)); }
  }
  throw new Error(errs.join('; '));
}
const parse = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };

/** The halts on now, for the page and the widget ({} when nothing was ever read). */
export async function currentHalts(env, now = Date.now()) {
  try { const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'halts'").first(); return r ? activeOf(parse(r.v, {}).list, now) : {}; } catch (e) { return {}; }
}

/** How the feed answered, for Control ▸ Data & AI: when that changed, else every half hour (it is read every minute). */
export const TOLD_MS = 30 * 60_000;
let said = { from: '', at: 0 };
/** from: 'nasdaq' | 'nyse' (the backup, asked because Nasdaq's had nothing) | null (neither). */
async function told(env, from, why, now) {
  if (said.from === from && now - said.at < TOLD_MS) return;
  said = { from, at: now };
  const note = (id, ok) => noteHealth(env, id, ok, ok ? 200 : null, null, ok ? null : why, now).catch(() => {});
  await note('nasdaq-halts', from === 'nasdaq');
  if (from !== 'nasdaq') await note('nyse-halts', from === 'nyse');
}

/** The cron's work → { error } or { from, halts, changed, learned, fired }. */
export async function watch(env, now = Date.now(), { send = push, fetchFn = fetch } = {}) {
  const meta = new Map(((await env.DB.prepare("SELECT k, v FROM meta WHERE k IN ('alert_cfg', 'halts')").all()).results || []).map((r) => [r.k, r.v]));
  const cfg = configOf(parse(meta.get('alert_cfg'), {})), on = cfg.kinds.halt !== false, had = parse(meta.get('halts'), null);
  let got;
  try { got = await readFeed(fetchFn, now); } catch (e) { await told(env, null, e.message, now); return { error: e.message || String(e) }; }   // the last list stays
  await told(env, got.from, got.why, now);
  const list = got.rows.sort((a, b) => b.at - a.at || (a.s < b.s ? -1 : 1)), events = [];
  for (const r of list) { const k = keyOf(r); events.push({ key: k, kind: 'halt', r }); if (r.resume != null) events.push({ key: k + ':r', kind: 'resume', r }); }
  // Learned quietly: the first run, and the first one after the alert was switched back on (no burst of old halts).
  const quiet = !had || had.paused || !on, seen = new Set((had && had.keys) || []);
  // A halt first seen with its resume time already posted is one alert, not two.
  const fresh = quiet ? [] : events.filter((e) => !seen.has(e.key) && (e.kind === 'halt' || seen.has(e.key.slice(0, -2))));
  const keys = [...new Set([...events.map((e) => e.key), ...seen])].slice(0, KEYS_MAX);
  const next = JSON.stringify({ list, keys, paused: !on });
  const out = { from: got.from, halts: list.length, changed: next !== meta.get('halts'), learned: quiet, fired: [] };
  if (!out.changed) return out;
  if (fresh.length) {
    const own = ((await env.DB.prepare("SELECT v FROM meta WHERE k IN ('watchlist', 'alert_held')").all()).results || []).flatMap((r) => { const v = parse(r.v, []); return Array.isArray(v) ? v : []; });
    const rows = (await env.DB.prepare("SELECT * FROM alerts WHERE active = 1 AND kind = 'halt'").all().catch(() => ({ results: [] }))).results || [];
    const dots = (s) => String(s).toUpperCase().replace(/[ /-]/g, '.'), mine = new Set(own.map(dots)), any = (r) => !r.symbol || r.symbol === '*';
    const rules = rows.map(ruleOf);
    if (!rules.some(any)) rules.push(...standingRules(cfg, [], ['halt']));
    const items = [];
    for (const e of fresh) {
      const s = e.r.s, rule = rules.find((r) => !any(r) && dots(r.symbol) === dots(s)) || (mine.has(dots(s)) ? rules.find(any) : null);
      if (!rule) continue;
      const w = wordsOf(e.r, e.kind, now, cfg.quiet.tz);
      items.push({ rule, key: 'halt:' + e.key, kind: 'halt', symbol: s, title: w.title, body: w.body, url: pageUrl('chart:' + s) });
    }
    if (items.length) out.fired = await fire(env, items, cfg, now, { send });
  }
  // Saved after the alerts went out: a run that fails half-way tries again next minute (fire() never sends one twice).
  await env.DB.prepare("INSERT INTO meta (k, v, at) VALUES ('halts', ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(next, now).run();
  return out;
}

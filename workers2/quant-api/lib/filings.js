// SEC 8-K catalysts (A1-Priv docs/TradeHub/quant-skills-upgrade.md, Q5; the item map of day-trader-skill's trader-news).
// A company files an 8-K within four business days of a material event; its item numbers say what happened (2.02
// earnings, 5.02 an officer leaving, 1.03 bankruptcy ...). Read from EDGAR's per-company Atom feed (ten filings, a few KB:
// light on the free plan's CPU), kept in D1's dossier_parts as part 'filings' for FILINGS_TTL.
//
//   GET /filings?symbols=A,B (≤ FILINGS_MAX)  → { items: { SYM: [Filing] }, failed: { SYM: why }, pending: [SYM], calls }
//   Filing = { form, filed 'YYYY-MM-DD', at (ms, EDGAR's acceptance time), items ['2.02', …], tags ['earnings results', …],
//              important, kind ('earnings' | 'officers' | 'deal' | 'distress' | 'governance' | 'other'), url }
import { fail, json } from './http.js';
import { Ledger } from './ledger.js';
import { symOf } from './charts.js';
import { call, ProviderError, BARS_TIMEOUT } from './net.js';
import { cikOf, SEC_UA } from '../providers/fundamentals.js';
import { jsonCache } from './dossier.js';

const HOUR = 3600_000;
export const FILINGS_MAX = 12, FILINGS_CALLS = 10, FILINGS_TTL = 2 * HOUR, FILINGS_KEEP_DAYS = 45, EMPTY_TTL = 24 * HOUR;
export const ITEMS_8K = Object.freeze({
  '1.01': 'material agreement', '1.02': 'agreement ended', '1.03': 'bankruptcy', '1.05': 'cybersecurity incident',
  '2.01': 'acquisition or sale of assets', '2.02': 'earnings results', '2.03': 'new debt', '2.04': 'debt acceleration',
  '2.05': 'restructuring costs', '2.06': 'impairment', '3.01': 'delisting notice', '3.02': 'unregistered share sale',
  '3.03': 'shareholder rights change', '4.01': 'auditor change', '4.02': 'past financials no longer reliable',
  '5.01': 'change in control', '5.02': 'director or officer change', '5.03': 'bylaws or fiscal year change',
  '5.07': 'shareholder vote results', '7.01': 'Regulation FD disclosure', '8.01': 'other events', '9.01': 'exhibits',
});
export const IMPORTANT = Object.freeze(['1.03', '1.05', '2.02', '2.04', '2.06', '3.01', '4.02', '5.01', '5.02']);
const KIND = { '2.02': 'earnings', '5.02': 'officers', '1.01': 'deal', '2.01': 'deal', '5.01': 'deal', '1.03': 'distress', '1.05': 'distress',
  '2.04': 'distress', '2.06': 'distress', '3.01': 'distress', '4.02': 'distress', '4.01': 'governance', '3.03': 'governance', '5.03': 'governance', '5.07': 'governance' };
const KIND_ORDER = ['distress', 'earnings', 'officers', 'deal', 'governance'];

const unxml = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
const tag = (x, name) => { const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(x); return m ? unxml(m[1]) : ''; };

/** EDGAR's company Atom feed → Filing[] (newest first), 8-K and 8-K/A only. Pure (the tests feed it the skill's fixture). */
export function parseAtom(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1], form = tag(e, 'filing-type') || (/term="([^"]+)"/.exec(e) || [])[1] || '';
    if (!/^8-K(\/A)?$/.test(form)) continue;
    const items = [...new Set((tag(e, 'items-desc').match(/\d+\.\d{2}/g) || []))].sort();
    const at = Date.parse(tag(e, 'updated')) || null, filed = tag(e, 'filing-date') || (at ? new Date(at).toISOString().slice(0, 10) : '');
    const shown = items.filter((i) => i !== '9.01');
    const kinds = shown.map((i) => KIND[i]).filter(Boolean);
    out.push({ form, filed, at, items, tags: shown.map((i) => ITEMS_8K[i] || 'item ' + i), important: shown.some((i) => IMPORTANT.includes(i)),
      kind: KIND_ORDER.find((k) => kinds.includes(k)) || 'other', url: tag(e, 'filing-href') || ((/<link href="([^"]+)"/.exec(e) || [])[1] || '') });
  }
  return out.sort((a, b) => (b.at || 0) - (a.at || 0));
}

const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
const noTable = (e) => /no such table/i.test(String((e && e.message) || e));

/** GET /filings?symbols=A,B → each symbol's recent 8-Ks (see the top). */
export async function getFilings(env, url, ctx, later, { now = Date.now(), fetchAtom = null } = {}) {
  const syms = [...new Set(String(url.searchParams.get('symbols') || '').split(',').map((s) => symOf(s)).filter((s) => s && !s.startsWith('^')))];
  if (!syms.length) throw fail(400, 'symbols= is needed');
  if (syms.length > FILINGS_MAX) throw fail(400, `at most ${FILINGS_MAX} symbols a request`);
  let rows = [];
  try {
    rows = (await env.DB.prepare("SELECT symbol, at, body, error, err_at FROM dossier_parts WHERE part = 'filings' AND symbol IN (SELECT value FROM json_each(?))").bind(JSON.stringify(syms)).all()).results || [];
  } catch (e) { if (!noTable(e)) throw e; }
  const items = {}, failed = {}, pending = [], writes = [], have = new Map(rows.map((r) => [r.symbol, r]));
  const cutoff = now - FILINGS_KEEP_DAYS * 24 * HOUR;
  let calls = 0, L = null;
  for (const s of syms) {
    const r = have.get(s);
    if (r && r.at > 0 && now - r.at < FILINGS_TTL) { items[s] = (parse(r.body) || []).filter((f) => !f.at || f.at >= cutoff); continue; }
    if (r && r.err_at && now - r.err_at < (String(r.error).startsWith('nodata') ? EMPTY_TTL : HOUR)) { failed[s] = r.error; if (r.at > 0) items[s] = parse(r.body) || []; continue; }
    if (calls >= FILINGS_CALLS) { pending.push(s); if (r && r.at > 0) items[s] = parse(r.body) || []; continue; }
    try {
      L = L || await Ledger.load(env, now);
      const cik = await cikOf(L, s, jsonCache);
      if (!cik) throw new ProviderError('sec', 'nodata: no SEC filer for this ticker (an ETF or a foreign issuer)');
      calls++;
      const feed = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(cik)}&type=8-K&dateb=&owner=include&count=10&output=atom`;
      const xml = fetchAtom ? await fetchAtom(feed) : await call(L, 'sec', feed, { headers: { 'user-agent': SEC_UA, accept: 'application/atom+xml' }, timeout: BARS_TIMEOUT, text: true });
      const list = parseAtom(xml).filter((f) => !f.at || f.at >= cutoff);
      items[s] = list;
      writes.push(env.DB.prepare('INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, \'filings\', ?, \'sec\', ?, NULL, NULL) '
        + 'ON CONFLICT (symbol, part) DO UPDATE SET at = excluded.at, src = excluded.src, body = excluded.body, error = NULL, err_at = NULL').bind(s, now, JSON.stringify(list)));
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      failed[s] = e.message;
      writes.push(env.DB.prepare('INSERT INTO dossier_parts (symbol, part, at, src, body, error, err_at) VALUES (?, \'filings\', 0, \'sec\', \'[]\', ?, ?) '
        + 'ON CONFLICT (symbol, part) DO UPDATE SET error = excluded.error, err_at = excluded.err_at').bind(s, e.message, now));
    }
  }
  if (L) await later(ctx, L.flush(ctx));
  if (writes.length) { try { await (env.DB.batch ? env.DB.batch(writes) : Promise.all(writes.map((w) => w.run()))); } catch (e) { if (!noTable(e)) throw e; } }
  return json({ ok: true, items, failed, pending, calls });
}

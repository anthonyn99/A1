// Batch 22 HE2 (A1-Priv docs/TradeHub/helios-evidence.md): the kept copies of Orca's catalyst debriefs (earnings and macro).
// Orca deletes a debrief after 7 days; these stay two years, and the cloud runs, which cannot reach the PC, read them here.
//   GET  /reports?days=7&q=cpi  { ok, reports: [{ tag, day, at, kind, title, tickers, units, verdict }] } newest first, at most 60;
//                             q = only those whose title or tickers hold it (so an old one is found among two years)
//   POST /reports { reports } upsert 1 to 20 (A1-Priv tools/strat/evidence.mjs mirrorDebriefs); only a newer run replaces a row
import { json } from './lab.js';

const TAG = /^\d{4}-\d{2}-\d{2}_[a-z0-9.]{1,200}$/, TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/, DAY = 86_400_000;
export const VERDICT_MAX = 12_000, KEEP_DAYS = 730;
const bad = (error) => json({ ok: false, error }, 400);

export async function getReports({ DB }, url, now = Date.now()) {
  const days = Math.min(KEEP_DAYS, Math.max(1, Math.round(Number(url.searchParams.get('days')) || 7)));
  const q = String(url.searchParams.get('q') || '').replace(/[^\p{L}\p{N} .&-]/gu, '').trim().slice(0, 60);
  const { results = [] } = await DB.prepare(`SELECT tag, day, at, kind, title, tickers, units, verdict FROM report_facts WHERE day >= ?${q ? ' AND (title LIKE ? OR tickers LIKE ?)' : ''} ORDER BY day DESC, at DESC LIMIT 60`)
    .bind(new Date(now - days * DAY).toISOString().slice(0, 10), ...(q ? ['%' + q + '%', '%"' + q.toUpperCase() + '"%'] : [])).all();
  return json({ ok: true, reports: results.map((r) => ({ ...r, tickers: JSON.parse(r.tickers) })) });
}

export async function postReports({ DB }, b, now = Date.now()) {
  const list = b && b.reports;
  if (!Array.isArray(list) || !list.length || list.length > 20) return bad('reports is a list of 1 to 20');
  const put = [];
  for (const r of list) {
    if (!r || !TAG.test(String(r.tag || ''))) return bad('a report needs its tag');
    if (!Number.isFinite(r.at) || r.at <= 0 || r.at > now + 5 * 60_000) return bad('at is when the debrief finished (ms)');
    if (!['earnings', 'macro'].includes(r.kind)) return bad('kind is earnings or macro');
    if (!Array.isArray(r.tickers) || r.tickers.length > 30 || r.tickers.some((t) => !TICKER.test(String(t)))) return bad('tickers is a list of at most 30 symbols');
    const verdict = String(r.verdict || '').trim().slice(0, VERDICT_MAX), title = String(r.title || '').trim().slice(0, 200);
    if (!verdict || !title) return bad('a report needs a title and a verdict');
    put.push(DB.prepare('INSERT INTO report_facts (tag, day, at, kind, title, tickers, units, verdict) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tag) DO UPDATE SET at = excluded.at, kind = excluded.kind, '
      + 'title = excluded.title, tickers = excluded.tickers, units = excluded.units, verdict = excluded.verdict WHERE excluded.at > report_facts.at')
      .bind(r.tag, r.tag.slice(0, 10), Math.round(r.at), r.kind, title, JSON.stringify(r.tickers), Number.isInteger(r.units) ? r.units : null, verdict));
  }
  // Pruned with a write that happens anyway, a few times a day.
  put.push(DB.prepare('DELETE FROM report_facts WHERE day < ?').bind(new Date(now - KEEP_DAYS * DAY).toISOString().slice(0, 10)));
  await DB.batch(put);
  return json({ ok: true, n: list.length });
}

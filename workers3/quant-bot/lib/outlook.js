// Batch 16 HR6: Helios's daily outlook (A1-Priv docs/TradeHub/helios-refine-6.md; the maths is core/outlook.js). Tony's PC
// writes it before the open, at midday and after the close (tools/strat/outlook.mjs) and grades the earlier ones; this file
// keeps them, adds up each input's record, and gives the paper tick what an entry is stamped with.
//   GET  /outlook             the newest outlook, the day's earlier ones and each input's record (one stored row)
//   GET  /outlook?open=1      the ones still waiting for a grade
//   POST /outlook { outlook?, grades? }
// Nothing here can place, size or block an order.
import { SLOT_IDS, INPUTS, recordOf, contextOf, contextText } from '../core/outlook.js';
import { json } from './lab.js';
import { readMarketContext, reportsFrom } from './context.js';
import { knownBy, surpriseOf } from '../core/earnings-facts.js';
import { nyClock } from '../core/clock.js';
import { addDays } from '../core/holidays.js';

const VIEW = 'outlook:view', KEEP = 800;
const DAY = /^\d{4}-\d{2}-\d{2}$/, bad = (error) => json({ ok: false, error }, 400);
const parse = (v, d = null) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const readView = async (db) => parse((await db.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(VIEW).first())?.v);

function outlookError(o, now) {
  if (!o || typeof o !== 'object' || !DAY.test(o.day) || !SLOT_IDS.includes(o.slot)) return 'an outlook needs day and slot (' + SLOT_IDS.join(', ') + ')';
  if (!(o.at > now - 3_600_000) || o.at > now + 300_000) return 'an outlook is sent when it is written';
  if (o.price != null && !(o.price > 0)) return 'price is a positive number';
  if (!Array.isArray(o.inputs) || !o.inputs.length || o.inputs.some((x) => !x || !INPUTS[x.id] || ![-1, 0, 1].includes(x.vote) || typeof x.text !== 'string')) return 'inputs is a list of { id, vote, text }';
  if (!Array.isArray(o.releases) || !Array.isArray(o.stocks) || JSON.stringify(o).length > 20_000) return 'releases and stocks are lists, under 20 KB in all';
  return null;
}

export async function postOutlook({ DB: db }, b, now = Date.now()) {
  const { outlook = null, grades = [] } = b || {};
  if (!outlook && !(Array.isArray(grades) && grades.length)) return bad('nothing to store');
  if (outlook) { const e = outlookError(outlook, now); if (e) return bad(e); }
  if (!Array.isArray(grades) || grades.length > 200 || grades.some((g) => !g || !DAY.test(g.day) || !SLOT_IDS.includes(g.slot) || !(Math.abs(g.move) < 0.5))) return bad('a grade is { day, slot, move }');
  const st = grades.map((g) => db.prepare('UPDATE market_outlooks SET move = ? WHERE day = ? AND slot = ? AND move IS NULL').bind(g.move, g.day, g.slot));
  // Written once: a later try for the same day and slot keeps the first one.
  if (outlook) st.push(db.prepare('INSERT INTO market_outlooks (day, slot, at, price, votes, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(day, slot) DO NOTHING')
    .bind(outlook.day, outlook.slot, outlook.at, outlook.price ?? null, JSON.stringify(Object.fromEntries(outlook.inputs.filter((x) => !x.stale).map((x) => [x.id, x.vote]))), JSON.stringify(outlook)));
  await db.batch(st);
  return json({ ok: true, view: await buildView(db, now) });
}

/** Everything a reader needs in one stored row, rebuilt only when something was written. */
async function buildView(db, now) {
  const [graded, newest] = await Promise.all([
    db.prepare('SELECT slot, votes, move FROM market_outlooks WHERE move IS NOT NULL ORDER BY day DESC LIMIT ?').bind(KEEP).all(),
    db.prepare('SELECT body, move FROM market_outlooks ORDER BY at DESC LIMIT 4').all()]);
  const view = { at: now, record: recordOf((graded.results || []).map((r) => ({ ...r, votes: parse(r.votes, {}) }))), graded: (graded.results || []).length,
    outlooks: (newest.results || []).map((r) => ({ ...parse(r.body, {}), move: r.move })) };
  await db.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(VIEW, JSON.stringify(view), now).run();
  return view;
}

export async function getOutlook({ DB: db }, url) {
  if (url.searchParams.get('open')) return json({ ok: true, rows: (await db.prepare('SELECT day, slot, price FROM market_outlooks WHERE move IS NULL ORDER BY day DESC LIMIT 60').all()).results || [] });
  return json({ ok: true, ...((await readView(db)) || { at: null, record: {}, graded: 0, outlooks: [] }) });
}

let memo = null;   // { at, o } for this isolate
/** The newest outlook, for stamping entries (one read per 10 minutes per isolate; null when it cannot be read). */
export async function outlookNow(db, now = Date.now()) {
  if (memo && now - memo.at < 600_000) return memo.o;
  const o = (await readView(db).catch(() => null))?.outlooks?.[0] || null;
  memo = { at: now, o };
  return o;
}
/** The entries with what the outlook knows about each stock: `ctx` is kept with the trade's forecast, and its reason says it. */
export async function stampEntries(db, entries, now) {
  if (!entries.length) return entries;
  const view = await outlookNow(db, now);
  const known = await stampReports(db, entries, now).catch(() => entries);
  return known.map((p) => { const ctx = contextOf(view, p.symbol, p.side, now); return ctx ? { ...p, ctx, why: (p.why || '') + contextText(ctx) } : p; });
}
export const resetOutlookMemo = () => { memo = null; };

/** Batch 22 HE2: what was known of each stock's last report when the trade was opened, kept with its forecast (`known`): the
 *  report, how it was taken, and Orca's newest debrief that names the stock. A record to learn from; it changes no trade. */
async function stampReports(db, entries, now) {
  const symbols = [...new Set(entries.map((p) => p.symbol))], today = nyClock(now).date;
  const [reports, rows] = await Promise.all([readMarketContext(db).then((c) => reportsFrom(c, symbols, now)),
    db.prepare("SELECT tag, tickers FROM report_facts WHERE kind = 'earnings' AND day >= ? ORDER BY day DESC LIMIT 60").bind(addDays(today, -100)).all()]);
  return entries.map((p) => {
    const last = (reports[p.symbol] || []).filter((r) => knownBy(r) < today).at(-1), d = (rows.results || []).find((r) => JSON.parse(r.tickers).includes(p.symbol));
    if (!last && !d) return p;
    return { ...p, known: { ...(last ? { report: last.day, surprise: surpriseOf(last) } : {}), ...(d ? { debrief: d.tag } : {}) } };
  });
}

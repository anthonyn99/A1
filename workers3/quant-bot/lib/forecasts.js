// Batch 16 HR5: Helios's graded forecasts (A1-Priv docs/TradeHub/helios-refine-6.md; the maths is core/market-forecast.js).
// The PC writes the day's rows after the close and grades the ones whose days have passed; this file keeps them and adds
// up the record. Nothing here can place or size an order.
//   GET  /forecasts             the record, the newest forecasts and the seven-year test (one stored row)
//   GET  /forecasts?open=1      rows still waiting for a grade (the PC grades them)
//   GET  /forecasts?series=1    SPY's lean day by day (the rule `forecast.market` in a backtest)
//   GET  /forecasts?scores=1    the Market cards' track record since SCORE_SINCE (one stored row, read when a card's is opened)
//   POST /forecasts { rows?, grades?, replay? }
import { HORIZONS, weightOf, SCORE_SINCE } from '../core/market-forecast.js';
import { json } from './lab.js';

const VIEW = 'forecast:view', REPLAY = 'forecast:replay', SCORES = 'forecast:scores';
export const ROWS_MAX = 2000, OPEN_DAYS = 60, LEAN_KEEP = 10, LOG_DAYS = 30, OPEN_PAGE = 3000;
/** The rows a track record counts: written live, or worked out later from that day's stored snapshot (never the seven-year test). */
const COUNTED = "src IN ('live','backfill')";
const DAY = /^\d{4}-\d{2}-\d{2}$/, SYM = /^\^?[A-Z0-9][A-Z0-9.\-]{0,11}$/, KEY = /^[A-Za-z0-9^.\-]{1,24}$/;
const bad = (error) => json({ ok: false, error }, 400);
const move = (x) => x == null || (Number.isFinite(x) && Math.abs(x) < 5);
const meta = async (db, k) => { const r = await db.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(k).first(); try { return r ? JSON.parse(r.v) : null; } catch { return null; } };
const put = (db, k, v, now) => db.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(k, JSON.stringify(v), now);

function rowError(r) {
  if (!r || !DAY.test(r.day) || !['days', 'streak'].includes(r.kind) || !KEY.test(String(r.key)) || !SYM.test(String(r.sym)) || !KEY.test(String(r.bucket))) return 'a forecast needs day, kind (days or streak), key, sym and bucket';
  if (r.id !== `${r.day}:${r.kind}:${r.key}`) return 'a forecast\'s id is day:kind:key';
  if (!['f', 'b', 'a'].every((p) => HORIZONS.every((h) => move(r[p + h])))) return 'a move is a fraction or null';
  if (r.src != null && !['live', 'backfill', 'replay'].includes(r.src)) return 'src is live, backfill or replay';
  // A live forecast is written before its outcome is known; a backfilled one is graded by the same pass, never by its sender.
  if (r.src !== 'replay' && HORIZONS.some((h) => r['a' + h] != null)) return 'a live or backfilled forecast cannot arrive already graded';
  return null;
}

/** The record of the live forecasts, by kind and bucket: { days: { sp100: { 1: rec } }, streak: { up5: { 1: rec } } }.
 *  Each day counts once (its forecasts averaged), and t is cut by √h because h-day moves of neighboring days overlap.
 *  Audit 2026-12-22 (finding 19), grading method 2: a forecast equal to its baseline (within TIE, after the rows' 6-place
 *  rounding) takes no view, so it adds nothing to the edge and its share is reported (`ties`). Method 1 counted a tie as a
 *  view in the baseline's direction, so a forecast identical to the plain average earned full weight in a rising market.
 *  The stored forecasts are unchanged; only the grading is versioned (`method`). */
export const GRADING_METHOD = 2, TIE = 5e-7;
export async function recordOf(db) {
  const out = { days: {}, streak: {} };
  const res = await db.batch(HORIZONS.map((h) => db.prepare(
    `WITH g AS (SELECT kind, bucket, day, COUNT(*) n, AVG((CASE WHEN f${h} - b${h} > ${TIE} THEN 1 WHEN b${h} - f${h} > ${TIE} THEN -1 ELSE 0 END) * (a${h} - b${h})) e, ` +
    `SUM(ABS(f${h} - b${h}) <= ${TIE}) ties, SUM((f${h} > 0) = (a${h} > 0)) ok, SUM((b${h} > 0) = (a${h} > 0)) plain FROM market_forecasts ` +
    `WHERE src = 'live' AND a${h} IS NOT NULL AND f${h} IS NOT NULL AND b${h} IS NOT NULL GROUP BY kind, bucket, day) ` +
    'SELECT kind, bucket, COUNT(*) days, SUM(n) n, SUM(ok) ok, SUM(plain) plain, SUM(ties) ties, AVG(e) e, AVG(e * e) ee FROM g GROUP BY kind, bucket')));
  HORIZONS.forEach((h, i) => {
    for (const r of res[i].results || []) {
      const sd = Math.sqrt(Math.max(0, r.ee - r.e * r.e));
      const rec = { method: GRADING_METHOD, days: r.days, n: r.n, right: r.ok, plain: r.plain, ties: r.ties || 0, edge: Math.round(r.e * 1e6) / 1e6, t: r.days > 2 && sd > 0 ? Math.round(r.e / (sd / Math.sqrt(r.days - 1)) / Math.sqrt(h) * 100) / 100 : 0 };
      ((out[r.kind][r.bucket] ||= {})[h] = { ...rec, weight: weightOf(rec) });
    }
  });
  return out;
}

const leanRows = (db, limit) => db.prepare("SELECT day, f1 - b1 x1, f5 - b5 x5, f20 - b20 x20 FROM market_forecasts WHERE kind = 'days' AND key = 'sp100' ORDER BY day DESC LIMIT ?").bind(limit).all();
const toLean = (rows) => { const r = [...(rows || [])].reverse(); return { days: r.map((x) => x.day), 1: r.map((x) => x.x1), 5: r.map((x) => x.x5), 20: r.map((x) => x.x20) }; };

export async function postForecasts({ DB: db }, body, now = Date.now()) {
  const { rows = [], grades = [], replay = null } = body || {};
  if (!Array.isArray(rows) || !Array.isArray(grades) || rows.length > ROWS_MAX || grades.length > ROWS_MAX) return bad(`rows and grades are lists of at most ${ROWS_MAX}`);
  for (const r of rows) { const e = rowError(r); if (e) return bad(e); }
  if (grades.some((g) => !g || typeof g.id !== 'string' || !HORIZONS.every((h) => move(g['a' + h])))) return bad('a grade is { id, a1?, a5?, a20? }');
  if (replay != null && (typeof replay !== 'object' || JSON.stringify(replay).length > 20_000)) return bad('replay is a summary under 20 KB');
  const J = (k) => `json_extract(value, '$.${k}')`, st = [];
  const cols = ['f', 'b', 'a'].flatMap((p) => HORIZONS.map((h) => p + h));
  // Written once: a forecast already stored keeps its first numbers.
  if (rows.length) st.push(db.prepare(`INSERT INTO market_forecasts (id, day, kind, key, sym, bucket, run, past, src, ${cols.join(', ')}, at) ` +
    `SELECT ${['id', 'day', 'kind', 'key', 'sym', 'bucket', 'run', 'past'].map(J).join(', ')}, COALESCE(${J('src')}, 'live'), ${cols.map(J).join(', ')}, ?2 FROM json_each(?1) WHERE true ON CONFLICT(id) DO NOTHING`).bind(JSON.stringify(rows), now));
  if (grades.length) st.push(db.prepare(`UPDATE market_forecasts SET ${HORIZONS.map((h) => `a${h} = COALESCE(market_forecasts.a${h}, g.a${h})`).join(', ')} ` +
    `FROM (SELECT ${J('id')} id, ${HORIZONS.map((h) => `${J('a' + h)} a${h}`).join(', ')} FROM json_each(?1)) g WHERE market_forecasts.id = g.id`).bind(JSON.stringify(grades)));
  if (replay) st.push(put(db, REPLAY, replay, now));
  if (st.length) await db.batch(st);
  const view = await buildView(db, now);
  await put(db, SCORES, await buildScores(db, now, view.replay), now).run();
  return json({ ok: true, stored: rows.length, graded: grades.length, view });
}

/** The Market cards' track record (core/market-forecast.js scoreRows has the shape), added up by SQLite. */
export async function buildScores(db, now, replay = null) {
  const stale = new Date(now - OPEN_DAYS * 86_400_000).toISOString().slice(0, 10), has = (h) => `f${h} IS NOT NULL AND b${h} IS NOT NULL`;
  const sums = HORIZONS.map((h) => `COUNT(CASE WHEN ${has(h)} THEN a${h} END) n${h}, SUM(CASE WHEN ${has(h)} THEN (f${h} > 0) = (a${h} > 0) END) r${h}, SUM(CASE WHEN ${has(h)} THEN (b${h} > 0) = (a${h} > 0) END) u${h}, ` +
    `SUM(${has(h)} AND a${h} IS NULL AND day >= ?2) w${h}, COUNT(DISTINCT CASE WHEN ${has(h)} AND a${h} IS NOT NULL THEN day END) d${h}`).join(', ');
  const from = `FROM market_forecasts WHERE ${COUNTED} AND day >= ?1`, moves = ['f', 'a'].flatMap((p) => HORIZONS.map((h) => p + h)).join(', ');
  const [byKey, byBucket, all, dayLog, streakLog] = (await db.batch([
    db.prepare(`SELECT kind, key, sym, MIN(day) first, ${sums} ${from} GROUP BY kind, key`).bind(SCORE_SINCE, stale),
    db.prepare(`SELECT bucket, ${sums} ${from} AND kind = 'streak' GROUP BY bucket`).bind(SCORE_SINCE, stale),
    db.prepare(`SELECT MIN(day) first, ${sums} ${from} AND kind = 'streak'`).bind(SCORE_SINCE, stale),
    db.prepare(`SELECT key, day, ${moves} ${from} AND kind = 'days' AND day >= (SELECT MIN(day) FROM (SELECT DISTINCT day ${from} AND kind = 'days' ORDER BY day DESC LIMIT ${LOG_DAYS})) ORDER BY day DESC`).bind(SCORE_SINCE),
    db.prepare(`SELECT day, COUNT(*) calls, ${sums} ${from} AND kind = 'streak' GROUP BY day ORDER BY day DESC LIMIT ${LOG_DAYS}`).bind(SCORE_SINCE, stale),
  ])).map((x) => x.results || []);
  const set = (r) => Object.fromEntries(HORIZONS.map((h) => [h, ['n', 'r', 'u', 'w', 'd'].map((p) => r[p + h] || 0)])), r5 = (x) => (x == null ? null : Math.round(x * 1e5) / 1e5);
  const out = { at: now, since: SCORE_SINCE, days: {}, streak: { from: all[0] ? all[0].first : null, h: set(all[0] || {}), buckets: Object.fromEntries(byBucket.map((r) => [r.bucket, set(r)])), syms: {}, log: streakLog.map((r) => ({ day: r.day, calls: r.calls, h: set(r) })) }, past: { days: {}, streak: {} } };
  for (const r of byKey) { if (r.kind === 'days') out.days[r.key] = { sym: r.sym, from: r.first, h: set(r), log: [] }; else out.streak.syms[r.key] = set(r); }
  for (const r of dayLog) out.days[r.key].log.push({ day: r.day, f: HORIZONS.map((h) => r5(r['f' + h])), a: HORIZONS.map((h) => r5(r['a' + h])) });
  // The seven-year test beside it: [graded, right].
  const rep = replay || {}, two = (s) => [(s && s.n) || 0, (s && s.right) || 0];
  for (const [id, s] of Object.entries(rep.days || {})) out.past.days[id] = Object.fromEntries(HORIZONS.map((h) => [h, two(s[h])]));
  for (const h of HORIZONS) out.past.streak[h] = Object.values(rep.streak || {}).map((s) => two(s[h])).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
  out.past.years = rep.years || null;
  return out;
}

/** Everything a reader needs in one stored row, rebuilt only when something was written. */
async function buildView(db, now) {
  const [record, replay, newest, lean] = await Promise.all([recordOf(db), meta(db, REPLAY),
    db.prepare("SELECT day, kind, key, sym, bucket, run, past, f1, f5, f20, b1, b5, b20 FROM market_forecasts WHERE src = 'live' AND day = (SELECT MAX(day) FROM market_forecasts WHERE src = 'live') ORDER BY kind, key").all(),
    leanRows(db, LEAN_KEEP)]);
  const items = newest.results || [];
  const view = { at: now, day: items.length ? items[0].day : null, record, replay, newest: items.map(({ day, ...x }) => x), lean: toLean(lean.results) };
  await put(db, VIEW, view, now).run();
  return view;
}

export async function getForecasts({ DB: db }, url, now = Date.now()) {
  if (url.searchParams.get('open')) {
    const from = new Date(now - OPEN_DAYS * 86_400_000).toISOString().slice(0, 10);
    const r = await db.prepare(`SELECT id, day, kind, key, sym, a1, a5, a20 FROM market_forecasts WHERE ${COUNTED} AND day >= ? AND a20 IS NULL ORDER BY day, id LIMIT ? OFFSET ?`).bind(from, OPEN_PAGE, Math.max(0, Math.floor(Number(url.searchParams.get('skip')) || 0))).all();
    return json({ ok: true, rows: r.results || [], ...((r.results || []).length === OPEN_PAGE ? { more: true } : {}) });   // `more`: ask again with skip
  }
  if (url.searchParams.get('scores')) return json({ ok: true, scores: await meta(db, SCORES) });
  if (url.searchParams.get('series')) return json({ ok: true, lean: toLean((await leanRows(db, 4000)).results) });
  const view = await meta(db, VIEW);
  return json({ ok: true, ...(view || { at: null, day: null, record: { days: {}, streak: {} }, replay: null, newest: [], lean: null }) });
}

/** The stored view (the record a strategy on `forecast.market` must have behind it before paper). */
export const forecastView = (db) => meta(db, VIEW).catch(() => null);

let memo = null;   // { at, lean } for this isolate
/** SPY's lean over the last days, for strategies that read `forecast.market` (one read per 10 minutes per isolate). */
export async function leanNow(db, now = Date.now()) {
  if (memo && now - memo.at < 600_000) return memo.lean;
  const lean = (await meta(db, VIEW).catch(() => null))?.lean || null;
  memo = { at: now, lean };
  return lean;
}
export const resetLeanMemo = () => { memo = null; };

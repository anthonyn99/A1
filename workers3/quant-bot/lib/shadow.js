// Helios shadow (back 2026-12-05 evening, Tony: "bring back Shadow trading, shadow this strat over time, make sure i
// can clearly see the daily shadow results in Helios tab, dont paper trade this yet just shadow"; uncapped the same
// night: "have unlimited shadow entries open and being worked on ... Do unlimited shadow trades, whatever is being tested,
// uncapped").
// A shadow record places no order. Tony's PC runs the backtest engine on the real bars, uncapped (every signal, no position
// or cash limit, about $1,000 a position), every 15 minutes in the session and after the close (A1-Priv
// tools/strat/shadow.mjs: this worker's 10 ms CPU plan cannot), for every strategy in the shadow stage and as an uncapped
// TWIN of every strategy on test (paper, active, waiting). It writes one row per day (the trades that closed that day) and
// the open positions marked to the latest 5-minute close. Since 2026-12-08 (Tony: "do fixes 1-3 together, and have a
// healthy cap") the PC sends, in one request a pass, only the records and days that changed since its last send; a
// record it has no memory of goes whole (a reset), so a day it missed (PC off) is still filled in by the next run.
//   GET  /shadow/list   what the PC shadows: every twin, and the oldest SHADOW_CAP shadow-stage strategies, with specs
//   POST /shadow/days   one whole record { id, version, days, open, asOf, live }, or { records: [...] } (checkRecord)
//   GET  /shadow        every shadow record (shadow stage first, then the twins): summary, open positions, last 90
//                       sessions; 304 when nothing changed
//   GET  /shadow/trades every shadow trade, a page of whole days at a time (the Helios journal's Shadow sub-tab)
import { json } from './lab.js';
import { holdOf } from './hold.js';
import { feedAgent } from './desk-feed.js';
import { readWatchlist } from './watchlist.js';
import { nyClock, nyMidnight } from '../core/clock.js';
import { nyseHalfDays } from '../core/holidays.js';
import { flattenMinute } from '../core/risk-book.js';
import { followWatchlist } from '../core/strategy.js';
import { recordSummary, checkSummary } from '../core/shadow-sum.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/, ID = /^[a-z0-9][a-z0-9-]{2,39}$/;
const MAX_DAYS = 400, MAX_LIST = 400, MAX_RECORDS = 100;
export const SHADOW_STAGES = ['shadow', 'paper', 'active', 'gated'];
const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const r2 = (x) => Math.round(x * 100) / 100;
const num = (x) => (x == null || x === '' ? null : Number.isFinite(+x) ? +x : NaN);
const sym = (x) => String(x || '').slice(0, 12);

const tradeOf = (t) => ({ symbol: sym(t.symbol), side: t.side === 'short' ? 'short' : 'long', shares: num(t.shares), entry: +t.entry, exit: +t.exit, entryT: num(t.entryT), exitT: num(t.exitT),
  pnl: r2(+t.pnl), ret: Math.round(+t.ret * 1e5) / 1e5, reason: String(t.reason || '').slice(0, 12), stop: num(t.stop), target: num(t.target) });
const okTrade = (t) => t.symbol && [t.entry, t.exit, t.pnl, t.ret].every(Number.isFinite) && [t.shares, t.entryT, t.exitT, t.stop, t.target].every((x) => x === null || Number.isFinite(x));

/** One day from the PC, checked → its row values, or a reason. */
export function checkDay(d) {
  if (!d || !DAY.test(String(d.day || ''))) return 'each day needs day YYYY-MM-DD';
  if (!Array.isArray(d.trades) || d.trades.length > MAX_LIST || !Array.isArray(d.holding || []) || (d.holding || []).length > MAX_LIST) return `trades and holding are lists of up to ${MAX_LIST}`;
  if (![d.pnl, d.equity].every(Number.isFinite)) return 'pnl and equity are numbers';
  const trades = d.trades.map(tradeOf);
  if (!trades.every(okTrade)) return 'each trade needs symbol, entry, exit, pnl and ret';
  return { day: d.day, trades, holding: (d.holding || []).map(sym), pnl: r2(d.pnl), equity: r2(d.equity), wins: trades.filter((t) => t.pnl > 0).length };
}

/** The open positions from the PC, checked → the list, or a reason. */
export function checkOpen(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_LIST) return `open is a list of up to ${MAX_LIST}`;
  const out = list.map((p) => ({ symbol: sym(p.symbol), side: p.side === 'short' ? 'short' : 'long', shares: num(p.shares), entry: +p.entry, entryT: num(p.entryT), mark: +p.mark, markT: num(p.markT),
    pnl: r2(+p.pnl), ret: Math.round(+p.ret * 1e5) / 1e5, stop: num(p.stop), target: num(p.target) }));
  if (!out.every((p) => p.symbol && [p.entry, p.mark, p.pnl, p.ret].every(Number.isFinite) && [p.shares, p.entryT, p.markT, p.stop, p.target].every((x) => x === null || Number.isFinite(x)))) return 'each open position needs symbol, entry, mark, pnl and ret';
  return out;
}

function shortBounds(day, flattenBy, halfDays) {
  const year = Number(day.slice(0, 4));
  if (!halfDays.has(year)) halfDays.set(year, nyseHalfDays(year));
  const midnight = nyMidnight(day);
  return [midnight + 570 * 60_000, midnight + flattenMinute('short', { half: halfDays.get(year).has(day), flattenBy }) * 60_000];
}

/** One record from the PC, checked against its strategy row → the values to write, or { status, error }. */
export function checkRecord(b, row, at) {
  if (!b || !ID.test(String(b.id || '')) || !Number.isInteger(b.version) || !Array.isArray(b.days) || b.days.length > MAX_DAYS) return { status: 400, error: `id, version and up to ${MAX_DAYS} days are needed` };
  if (!row) return { status: 404, error: 'no strategy ' + b.id + ' version ' + b.version };
  if (!SHADOW_STAGES.includes(row.stage)) return { status: 409, error: `${b.id} is ${row.stage}: only a shadow strategy or one on test is shadowed` };
  const days = [];
  for (const d of b.days) { const c = checkDay(d); if (typeof c === 'string') return { status: 400, error: c }; days.push(c); }
  days.sort((x, y) => (x.day < y.day ? -1 : 1));
  const open = checkOpen(b.open);
  if (typeof open === 'string') return { status: 400, error: open };
  const reset = b.reset !== false;
  const drop = reset ? [] : b.drop == null ? [] : b.drop;
  if (!Array.isArray(drop) || drop.length > MAX_DAYS || !drop.every((x) => DAY.test(String(x)))) return { status: 400, error: `drop is a list of up to ${MAX_DAYS} days` };
  // A whole record (a reset): the summary is computed here. Only the changed days: the PC sends the summary of all of them.
  const summary = reset ? recordSummary(days) : checkSummary(b.summary);
  if (!summary) return { status: 400, error: 'a record of changed days needs its summary' };
  const asOf = Number.isFinite(b.asOf) ? b.asOf : at;
  const spec = JSON.parse(row.spec);
  let verified = 0;
  if (spec.record === 'streaks') {   // shorts held overnight, in shadow only (lib/lifecycle.js paperBlock): no same-session rule
    if (days.some((d) => d.trades.some((t) => t.side !== 'short')) || open.some((p) => p.side !== 'short')) return { status: 400, error: 'a streak fade is a short' };
    verified = 1;
  } else if (spec.side === 'short') {
    const halfDays = new Map();
    for (const d of days) {
      const [start, cutoff] = shortBounds(d.day, spec.flattenBy, halfDays);
      if (d.trades.some((t) => t.side !== 'short' || !Number.isFinite(t.entryT) || !Number.isFinite(t.exitT) ||
        t.entryT < start || t.exitT < t.entryT || t.exitT > Math.min(cutoff, asOf) || t.reason === 'end' || t.reason === 'unpriced')) {
        return { status: 400, error: 'short shadow trades need a verified entry and cover in the same session by the cutoff' };
      }
    }
    const [start, cutoff] = shortBounds(nyClock(asOf).date, spec.flattenBy, halfDays);
    if (open.some((p) => p.side !== 'short' || !Number.isFinite(p.entryT) || !Number.isFinite(p.markT) ||
      p.entryT < start || p.markT < p.entryT || p.markT > asOf || asOf >= cutoff)) return { status: 400, error: 'open shadow shorts must be in the current session before the cutoff' };
    verified = b.intradayVerified === true ? 1 : 0;
  }
  return { id: b.id, version: b.version, days, drop, reset, summary, open, asOf, live: b.live ? 1 : 0, verified };
}

// Every statement below is ONE statement for the whole batch (json_each), so a pass costs the same few D1 queries
// whether it carries one record or a hundred, and only the rows that changed are written. A row older than what is
// already kept for its record (shadow_open.at) is never applied.
const NEWER = (j) => `NOT EXISTS (SELECT 1 FROM shadow_open o WHERE o.id = json_extract(${j}.value, '$.id') AND o.version = json_extract(${j}.value, '$.v') AND o.at > json_extract(${j}.value, '$.asOf'))`;
const UPSERT_DAYS = 'INSERT INTO shadow_days (id, version, day, at, trades, wins, pnl, equity, body) ' +
  "SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.v'), json_extract(j.value, '$.day'), json_extract(j.value, '$.at'), json_extract(j.value, '$.n'), " +
  "json_extract(j.value, '$.wins'), json_extract(j.value, '$.pnl'), json_extract(j.value, '$.equity'), json_extract(j.value, '$.body') FROM json_each(?) j WHERE " + NEWER('j') + ' ' +
  'ON CONFLICT(id, version, day) DO UPDATE SET at = excluded.at, trades = excluded.trades, wins = excluded.wins, pnl = excluded.pnl, equity = excluded.equity, body = excluded.body ' +
  'WHERE shadow_days.body IS NOT excluded.body OR shadow_days.pnl IS NOT excluded.pnl OR shadow_days.equity IS NOT excluded.equity';
const DROP_DAYS = "DELETE FROM shadow_days WHERE (id, version, day) IN (SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.v'), json_extract(j.value, '$.day') FROM json_each(?) j WHERE " + NEWER('j') + ')';
const RESET_DAYS = "DELETE FROM shadow_days WHERE id IN (SELECT json_extract(j.value, '$.id') FROM json_each(?1) j) " +
  "AND (id || '@' || version) IN (SELECT json_extract(j.value, '$.id') || '@' || json_extract(j.value, '$.v') FROM json_each(?1) j WHERE " + NEWER('j') + ') ' +
  "AND (id || '@' || version || '@' || day) NOT IN (SELECT value FROM json_each(?2))";
const UPSERT_OPEN = 'INSERT INTO shadow_open (id, version, at, live, body, days, trades, wins, gross_win, gross_loss, pnl, intraday_verified, summary) ' +
  "SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.v'), json_extract(j.value, '$.asOf'), json_extract(j.value, '$.live'), json_extract(j.value, '$.body'), " +
  "json_extract(j.value, '$.days'), json_extract(j.value, '$.trades'), json_extract(j.value, '$.wins'), json_extract(j.value, '$.gw'), json_extract(j.value, '$.gl'), " +
  "json_extract(j.value, '$.pnl'), json_extract(j.value, '$.verified'), json_extract(j.value, '$.summary') FROM json_each(?) j WHERE 1 " +
  'ON CONFLICT(id, version) DO UPDATE SET at = excluded.at, live = excluded.live, body = excluded.body, days = excluded.days, trades = excluded.trades, wins = excluded.wins, ' +
  'gross_win = excluded.gross_win, gross_loss = excluded.gross_loss, pnl = excluded.pnl, intraday_verified = excluded.intraday_verified, summary = excluded.summary WHERE excluded.at >= shadow_open.at';

/** POST /shadow/days: one whole record (the old shape, a reset), or { records: [...] } of up to MAX_RECORDS, each a reset
 *  or only its changed days (`reset: false`, `drop`, `summary`). A bad record is refused alone; the rest are written. */
export async function postShadowDays(env, b, at = Date.now()) {
  const single = !!b && !Array.isArray(b.records);
  const list = single ? [b] : Array.isArray(b?.records) && b.records.length <= MAX_RECORDS ? b.records : null;
  if (!list) return bad(`id, version and days, or records: a list of up to ${MAX_RECORDS}`);
  const keys = list.filter((r) => r && ID.test(String(r.id || '')) && Number.isInteger(r.version)).map((r) => ({ id: r.id, v: r.version }));
  const { results: rows } = keys.length ? await env.DB.prepare("SELECT s.id, s.version, s.stage, s.spec FROM strategies s JOIN json_each(?) j ON s.id = json_extract(j.value, '$.id') AND s.version = json_extract(j.value, '$.v')")
    .bind(JSON.stringify(keys)).all() : { results: [] };
  const rowOf = new Map(rows.map((r) => [r.id + '@' + r.version, r]));
  const out = [], good = [];
  for (const r of list) {
    const c = checkRecord(r, r && rowOf.get(r.id + '@' + r.version), at);
    if (c.error) out.push({ id: r?.id ?? null, version: r?.version ?? null, ok: false, status: c.status, error: c.error });
    else { good.push(c); out.push({ id: c.id, version: c.version, ok: true, days: c.days.length, open: c.open.length }); }
  }
  if (single && out[0].ok === false) return bad(out[0].error, out[0].status);
  if (good.length) {
    const days = [], drops = [], resets = [], keep = [], opens = [];
    for (const c of good) {
      for (const d of c.days) days.push({ id: c.id, v: c.version, day: d.day, at, n: d.trades.length, wins: d.wins, pnl: d.pnl, equity: d.equity, asOf: c.asOf, body: JSON.stringify({ trades: d.trades, holding: d.holding }) });
      for (const day of c.drop) drops.push({ id: c.id, v: c.version, day, asOf: c.asOf });
      if (c.reset) { resets.push({ id: c.id, v: c.version, asOf: c.asOf }); for (const d of c.days) keep.push(c.id + '@' + c.version + '@' + d.day); }
      const { days: n, trades, wins, grossWin, grossLoss, pnl, ...rest } = c.summary;
      opens.push({ id: c.id, v: c.version, asOf: c.asOf, live: c.live, body: JSON.stringify(c.open), days: n, trades, wins, gw: grossWin, gl: grossLoss, pnl, verified: c.verified, summary: JSON.stringify(rest) });
    }
    const stmts = [];
    if (resets.length) stmts.push(env.DB.prepare(RESET_DAYS).bind(JSON.stringify(resets), JSON.stringify(keep)));
    if (drops.length) stmts.push(env.DB.prepare(DROP_DAYS).bind(JSON.stringify(drops)));
    if (days.length) stmts.push(env.DB.prepare(UPSERT_DAYS).bind(JSON.stringify(days)));
    stmts.push(env.DB.prepare(UPSERT_OPEN).bind(JSON.stringify(opens)));
    await env.DB.batch(stmts);
    const last = good[good.length - 1];
    await feedAgent(env, { id: 'shadow', status: 'ok', msg: good.length === 1 ? `Forward-testing; latest: ${last.id} with ${last.summary.days} sessions on record and ${last.open.length} open`
      : `Forward-testing ${good.length} records; latest: ${last.id} with ${last.summary.days} sessions on record and ${last.open.length} open` }, at).catch(() => {});   // D3
  }
  if (single) return json({ ok: true, id: out[0].id, version: out[0].version, days: out[0].days, open: out[0].open });
  return json({ ok: true, results: out });
}

/** A record's kept summary (or one computed from its recent days) and open positions → the summary the tab shows. */
export function viewSummary(sum, open = []) {
  const openPnl = open.reduce((a, p) => a + p.pnl, 0);
  return { days: sum.days, upDays: sum.upDays, trades: sum.trades, wins: sum.wins, winRate: sum.trades ? sum.wins / sum.trades : null, pf: sum.grossLoss > 0 ? r2(sum.grossWin / sum.grossLoss) : null,
    pnl: r2(sum.pnl), avg: sum.trades ? r2(sum.pnl / sum.trades) : null, drawdown: r2(sum.drawdown), open: open.length, openPnl: r2(openPnl), total: r2(sum.pnl + openPnl),
    first: sum.first || null, last: sum.last || null };
}

/** Shadow strategies tested at once (Tony 2026-12-08: "have a healthy cap then, dont slowly increase it"). Sized inside
 *  Cloudflare's free D1 limits: about 400 records changing one day row and one open row a pass, every pass of the day,
 *  stays far under 100,000 rows written; the rest wait their turn (oldest first) and replay from their start when it
 *  comes, since a record is computed from the bars. The twins of the strategies on test are not counted. */
export const SHADOW_CAP = 400;

/** GET /shadow/list: what the PC shadows, uncapped by any page size: every strategy on test (its twin) and the oldest
 *  SHADOW_CAP strategies in the shadow stage, each with its spec (following the watchlist) and what is kept of its record
 *  (`kept`: when it was last written and how many days; a host whose memory disagrees sends it whole)
 *  → { strategies, waiting, cap }. */
export async function getShadowList({ DB }) {
  const { results } = await DB.prepare("SELECT s.id, s.version, s.stage, s.spec, s.updated, l.since, l.trial_from, o.at AS kept_at, o.days AS kept_days FROM strategies s " +
    "LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version LEFT JOIN shadow_open o ON o.id = s.id AND o.version = s.version " +
    "WHERE s.stage IN ('shadow','paper','active','gated') ORDER BY CASE s.stage WHEN 'shadow' THEN 1 ELSE 0 END, COALESCE(l.since, s.updated), s.id").all();
  const wl = await readWatchlist(DB);
  const strategies = [], waiting = [];
  let shadows = 0;
  for (const r of results) {
    const spec = JSON.parse(r.spec);
    if (spec.source === 'scanner' && !spec.record) continue;   // a lane with its own shadow record is listed (tools/strat/shadow-lanes.mjs)
    if (r.stage === 'shadow' && ++shadows > SHADOW_CAP) { waiting.push(r.id); continue; }
    const followed = followWatchlist(spec, wl && wl.symbols);
    strategies.push({ id: r.id, version: r.version, stage: r.stage, source: spec.source || null, since: r.since ?? r.updated, trialFrom: r.trial_from || null,
      symbols: followed.universe?.symbols || [], spec, kept: r.kept_at == null ? null : { at: r.kept_at, days: r.kept_days } });
  }
  return json({ ok: true, strategies, waiting, cap: SHADOW_CAP });
}

const SESSIONS = 90, WINDOW_DAYS = 132;   // 90 sessions of days, read through the day index (about 132 calendar days)

export async function getShadow({ DB }, req = null, now = Date.now()) {
  const cutoff = new Date(now - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  // The tab asks every 30 s while it is open: a 304 when nothing it shows has changed (a write moves shadow_open.at; a
  // stage move, strategies.updated).
  const t = await DB.prepare('SELECT (SELECT MAX(at) FROM shadow_open) AS a, (SELECT COUNT(*) FROM shadow_open) AS n, (SELECT MAX(updated) FROM strategies) AS u, (SELECT COUNT(*) FROM strategies) AS s').first();
  const etag = `"sh-${t?.a || 0}-${t?.n || 0}-${t?.u || 0}-${t?.s || 0}-${cutoff}"`;
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', etag };
  if (req && req.headers && req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  // The shadow stage, and the twins: the newest version on test that the PC has written a record for.
  const { results: strategies } = await DB.prepare("SELECT s.id, s.version, s.name, s.stage, s.spec, s.report, s.updated, l.since, l.trial_from, l.why, o.at AS as_of, o.live, o.body AS open, o.summary, " +
    "o.days AS t_days, o.trades AS t_trades, o.wins AS t_wins, o.gross_win, o.gross_loss, o.pnl AS t_pnl FROM strategies s " +
    "LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version LEFT JOIN shadow_open o ON o.id = s.id AND o.version = s.version " +
    "WHERE s.stage = 'shadow' OR (s.stage IN ('paper','active','gated') AND (o.id IS NOT NULL OR EXISTS (SELECT 1 FROM shadow_days d WHERE d.id = s.id AND d.version = s.version))) " +
    "ORDER BY CASE s.stage WHEN 'shadow' THEN 0 ELSE 1 END, s.updated DESC").all();
  const { results: rows } = await DB.prepare('SELECT id, version, day, at, trades, wins, pnl, equity, body FROM shadow_days WHERE day >= ? ORDER BY day').bind(cutoff).all();
  const byKey = new Map();
  for (const r of rows) {
    const k = r.id + '@' + r.version;
    if (!byKey.has(k)) byKey.set(k, []);
    let b = {}; try { b = JSON.parse(r.body); } catch (e) { /* an unreadable day shows its numbers only */ }
    byKey.get(k).push({ day: r.day, at: r.at, trades: r.trades, wins: r.wins, pnl: r.pnl, equity: r.equity, list: b.trades || [], holding: b.holding || [] });
  }
  const out = [];
  for (const s of strategies) {
    const days = (byKey.get(s.id + '@' + s.version) || []).slice(-SESSIONS);
    const spec = JSON.parse(s.spec), open = s.open ? JSON.parse(s.open) : [];
    let kept = null; try { kept = s.summary ? JSON.parse(s.summary) : null; } catch (e) { kept = null; }
    const sum = kept && s.t_days != null ? { ...kept, days: s.t_days, trades: s.t_trades, wins: s.t_wins, grossWin: s.gross_win, grossLoss: s.gross_loss, pnl: s.t_pnl }
      : recordSummary(days.map((d) => ({ day: d.day, pnl: d.pnl, trades: d.list })));
    const recent = days.flatMap((d) => d.list).sort((a, b) => (b.exitT || 0) - (a.exitT || 0)).slice(0, 100);
    out.push({ id: s.id, version: s.version, name: s.name, stage: s.stage, twin: s.stage !== 'shadow', since: s.stage === 'shadow' ? s.since ?? s.updated : s.trial_from ?? s.since ?? s.updated,
      why: s.why || null, thesis: spec.thesis || null, style: spec.horizon || null, side: spec.side || null, timeframe: spec.timeframe || null,
      entryAt: spec.entryAt || 'open', exitAtOpen: ((spec.exit && spec.exit.any) || []).some((x) => x && x.bars != null && x.at === 'open'),
      asOf: s.as_of || null, live: !!s.live,
      backtest: s.report ? (({ trades, winRate, profitFactor, expectancy, cagr, maxDD }) => ({ trades, winRate, pf: profitFactor, expectancy, cagr, maxDD }))(JSON.parse(s.report)) : null,
      summary: viewSummary(sum, open), open, recent, days: days.reverse() });
  }
  return new Response(JSON.stringify({ ok: true, strategies: out, cap: SHADOW_CAP }), { status: 200, headers });
}

/** Batch 5 D9 (A20): every shadow trade for the Helios journal's Shadow sub-tab, newest day first, none dropped: a page
 *  is `days` whole days (never half a day, so the next page starts cleanly), the first page also carries every open
 *  position. Two or three reads a page; the tab asks page after page only while its Journal is open.
 *  GET /shadow/trades?before=YYYY-MM-DD&days=N → { trades: [...], open: [...] (first page), next: 'YYYY-MM-DD' | null } */
export async function getShadowTrades({ DB }, url) {
  const b = url.searchParams.get('before') || '', before = DAY.test(b) ? b : null;
  const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 120);
  const { results: dl } = await DB.prepare('SELECT DISTINCT day FROM shadow_days' + (before ? ' WHERE day < ?' : '') + ' ORDER BY day DESC LIMIT ?')
    .bind(...(before ? [before, days + 1] : [days + 1])).all();
  const page = dl.slice(0, days).map((r) => r.day), next = dl.length > days ? page[page.length - 1] : null;
  const trades = [];
  if (page.length) {
    const { results } = await DB.prepare('SELECT d.id, d.version, d.day, d.body, s.name FROM shadow_days d LEFT JOIN strategies s ON s.id = d.id AND s.version = d.version WHERE d.day <= ? AND d.day >= ? ORDER BY d.day DESC, d.id')
      .bind(page[0], page[page.length - 1]).all();
    for (const r of results) {
      let body = null; try { body = JSON.parse(r.body); } catch (e) { continue; }
      for (const t of (body && body.trades) || []) trades.push({ ...t, strategy: r.id, version: r.version, name: r.name || r.id, day: r.day });
    }
  }
  const open = [];
  if (!before) {
    const { results } = await DB.prepare('SELECT o.id, o.version, o.at, o.body, s.name, s.spec FROM shadow_open o JOIN strategies s ON s.id = o.id AND s.version = o.version WHERE s.stage IN (' + SHADOW_STAGES.map(() => '?').join(',') + ')').bind(...SHADOW_STAGES).all();   // a stopped strategy's last row is never written again: not open
    for (const r of results) {
      let list = null; try { list = JSON.parse(r.body); } catch (e) { continue; }
      const hold = r.spec ? holdOf(r.spec) : null;   // when it runs out of time (2026-12-28)
      for (const p of Array.isArray(list) ? list : []) open.push({ ...p, strategy: r.id, version: r.version, name: r.name || r.id, asOf: r.at, ...(hold ? { hold: { ...hold, side: p.side || hold.side } } : {}) });
    }
  }
  return json({ ok: true, trades, open, next });
}

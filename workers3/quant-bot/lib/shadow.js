// Neo Cortex shadow (back 2026-12-05 evening, Tony: "bring back Shadow trading, shadow this strat over time, make sure i
// can clearly see the daily shadow results in Neo Cortex tab, dont paper trade this yet just shadow"; uncapped the same
// night: "have unlimited shadow entries open and being worked on ... Do unlimited shadow trades, whatever is being tested,
// uncapped").
// A shadow record places no order. Tony's PC runs the backtest engine on the real bars, uncapped (every signal, no position
// or cash limit, about $1,000 a position), every 15 minutes in the session and after the close (A1-Priv
// tools/strat/shadow.mjs: this worker's 10 ms CPU plan cannot), for every strategy in the shadow stage and as an uncapped
// TWIN of every strategy on test (paper, active, waiting). It writes one row per day (the trades that closed that day) and
// the open positions marked to the latest 5-minute close. The PC re-sends the whole record each time, so a day it missed
// (PC off) is filled in by the next run.
//   POST /shadow/days  { id, version, days: [{ day, trades: [...], holding: [...], pnl, equity }], open: [...], asOf, live }
//   GET  /shadow       every shadow record (shadow stage first, then the twins): summary, open positions, last 90 days
//   GET  /shadow/trades every shadow trade, a page of whole days at a time (the Neo Cortex journal's Shadow sub-tab)
import { json } from './lab.js';
import { feedAgent } from './desk-feed.js';
import { nyClock, nyMidnight } from '../core/clock.js';
import { nyseHalfDays } from '../core/holidays.js';
import { flattenMinute } from '../core/risk-book.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/, ID = /^[a-z0-9][a-z0-9-]{2,39}$/;
const MAX_DAYS = 400, MAX_LIST = 400;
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

export async function postShadowDays(env, b, at = Date.now()) {
  if (!b || !ID.test(String(b.id || '')) || !Number.isInteger(b.version) || !Array.isArray(b.days) || b.days.length > MAX_DAYS) return bad(`id, version and up to ${MAX_DAYS} days are needed`);
  const row = await env.DB.prepare('SELECT stage, spec FROM strategies WHERE id = ? AND version = ?').bind(b.id, b.version).first();
  if (!row) return bad('no strategy ' + b.id + ' version ' + b.version, 404);
  if (!SHADOW_STAGES.includes(row.stage)) return bad(`${b.id} is ${row.stage}: only a shadow strategy or one on test is shadowed`, 409);
  const days = [];
  for (const d of b.days) { const c = checkDay(d); if (typeof c === 'string') return bad(c); days.push(c); }
  const open = checkOpen(b.open);
  if (typeof open === 'string') return bad(open);
  const asOf = Number.isFinite(b.asOf) ? b.asOf : at;
  const spec = JSON.parse(row.spec);
  let verified = 0;
  if (spec.side === 'short') {
    const halfDays = new Map();
    for (const d of days) {
      const [start, cutoff] = shortBounds(d.day, spec.flattenBy, halfDays);
      if (d.trades.some((t) => t.side !== 'short' || !Number.isFinite(t.entryT) || !Number.isFinite(t.exitT) ||
        t.entryT < start || t.exitT < t.entryT || t.exitT > Math.min(cutoff, asOf) || t.reason === 'end' || t.reason === 'unpriced')) {
        return bad('short shadow trades need a verified entry and cover in the same session by the cutoff');
      }
    }
    const [start, cutoff] = shortBounds(nyClock(asOf).date, spec.flattenBy, halfDays);
    if (open.some((p) => p.side !== 'short' || !Number.isFinite(p.entryT) || !Number.isFinite(p.markT) ||
      p.entryT < start || p.markT < p.entryT || p.markT > asOf || asOf >= cutoff)) return bad('open shadow shorts must be in the current session before the cutoff');
    verified = b.intradayVerified === true ? 1 : 0;
  }
  // The whole record is re-sent each time (deterministic from the bars): replace it, so a revised bar revises the day.
  const fresh = 'NOT EXISTS (SELECT 1 FROM shadow_open WHERE id = ? AND version = ? AND at > ?)';
  const stmts = [env.DB.prepare('DELETE FROM shadow_days WHERE id = ? AND version = ? AND ' + fresh).bind(b.id, b.version, b.id, b.version, asOf)];
  for (const d of days) {
    stmts.push(env.DB.prepare('INSERT INTO shadow_days (id, version, day, at, trades, wins, pnl, equity, body) SELECT ?,?,?,?,?,?,?,?,? WHERE ' + fresh)
      .bind(b.id, b.version, d.day, at, d.trades.length, d.wins, d.pnl, d.equity, JSON.stringify({ trades: d.trades, holding: d.holding }), b.id, b.version, asOf));
  }
  const t = totalsOf(days);
  stmts.push(env.DB.prepare('INSERT INTO shadow_open (id, version, at, live, body, days, trades, wins, gross_win, gross_loss, pnl, intraday_verified) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ' +
    'ON CONFLICT(id, version) DO UPDATE SET at = excluded.at, live = excluded.live, body = excluded.body, days = excluded.days, trades = excluded.trades, wins = excluded.wins, ' +
    'gross_win = excluded.gross_win, gross_loss = excluded.gross_loss, pnl = excluded.pnl, intraday_verified = excluded.intraday_verified WHERE excluded.at >= shadow_open.at')
    .bind(b.id, b.version, asOf, b.live ? 1 : 0, JSON.stringify(open), t.days, t.trades, t.wins, t.grossWin, t.grossLoss, t.pnl, verified));
  await env.DB.batch(stmts);
  await feedAgent(env, { id: 'shadow', status: 'ok', msg: `Forward-testing; latest: ${b.id} with ${days.length} sessions on record and ${open.length} open` }, at).catch(() => {});   // D3
  return json({ ok: true, id: b.id, version: b.version, days: days.length, open: open.length });
}

/** Checked days → the totals kept beside the open positions (shadow_open), read by the lifecycle. */
export function totalsOf(days) {
  let trades = 0, wins = 0, grossWin = 0, grossLoss = 0, pnl = 0;
  for (const d of days) for (const t of d.trades) { trades++; pnl += t.pnl; if (t.pnl > 0) { wins++; grossWin += t.pnl; } else grossLoss -= t.pnl; }
  return { days: days.length, trades, wins, grossWin: r2(grossWin), grossLoss: r2(grossLoss), pnl: r2(pnl) };
}

/** The days of one record (oldest first) and its open positions → its summary. */
export function summaryOf(days, open = []) {
  let pnl = 0, peak = 0, dd = 0, trades = 0, wins = 0, gw = 0, gl = 0, up = 0;
  for (const d of days) {
    pnl += d.pnl; trades += d.trades; wins += d.wins;
    if (d.pnl > 0) up++;
    for (const t of d.list || []) { if (t.pnl > 0) gw += t.pnl; else gl -= t.pnl; }
    peak = Math.max(peak, pnl); dd = Math.max(dd, peak - pnl);
  }
  const openPnl = open.reduce((a, p) => a + p.pnl, 0);
  return { days: days.length, upDays: up, trades, wins, winRate: trades ? wins / trades : null, pf: gl > 0 ? r2(gw / gl) : null,
    pnl: r2(pnl), avg: trades ? r2(pnl / trades) : null, drawdown: r2(dd), open: open.length, openPnl: r2(openPnl), total: r2(pnl + openPnl),
    first: days[0]?.day || null, last: days.at(-1)?.day || null };
}

export async function getShadow({ DB }) {
  // The shadow stage, and the twins: the newest version on test that the PC has written a record for.
  const { results: strategies } = await DB.prepare("SELECT s.id, s.version, s.name, s.stage, s.spec, s.report, s.updated, l.since, l.trial_from, l.why, o.at AS as_of, o.live, o.body AS open FROM strategies s " +
    "LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version LEFT JOIN shadow_open o ON o.id = s.id AND o.version = s.version " +
    "WHERE s.stage = 'shadow' OR (s.stage IN ('paper','active','gated') AND (o.id IS NOT NULL OR EXISTS (SELECT 1 FROM shadow_days d WHERE d.id = s.id AND d.version = s.version))) " +
    "ORDER BY CASE s.stage WHEN 'shadow' THEN 0 ELSE 1 END, s.updated DESC LIMIT 200").all();
  const out = [];
  for (const s of strategies) {
    const { results } = await DB.prepare('SELECT day, at, trades, wins, pnl, equity, body FROM shadow_days WHERE id = ? AND version = ? ORDER BY day').bind(s.id, s.version).all();
    const days = results.map((r) => { const b = JSON.parse(r.body); return { day: r.day, at: r.at, trades: r.trades, wins: r.wins, pnl: r.pnl, equity: r.equity, list: b.trades, holding: b.holding }; });
    const spec = JSON.parse(s.spec), open = s.open ? JSON.parse(s.open) : [];
    const recent = days.flatMap((d) => d.list || []).sort((a, b) => (b.exitT || 0) - (a.exitT || 0)).slice(0, 100);
    out.push({ id: s.id, version: s.version, name: s.name, stage: s.stage, twin: s.stage !== 'shadow', since: s.stage === 'shadow' ? s.since ?? s.updated : s.trial_from ?? s.since ?? s.updated,
      why: s.why || null, thesis: spec.thesis || null, style: spec.horizon || null, side: spec.side || null, timeframe: spec.timeframe || null,
      entryAt: spec.entryAt || 'open', exitAtOpen: ((spec.exit && spec.exit.any) || []).some((x) => x && x.bars != null && x.at === 'open'),
      asOf: s.as_of || null, live: !!s.live,
      backtest: s.report ? (({ trades, winRate, profitFactor, expectancy, cagr, maxDD }) => ({ trades, winRate, pf: profitFactor, expectancy, cagr, maxDD }))(JSON.parse(s.report)) : null,
      summary: summaryOf(days, open), open, recent, days: days.slice(-90).reverse() });
  }
  return json({ ok: true, strategies: out });
}

/** Batch 5 D9 (A20): every shadow trade for the Neo Cortex journal's Shadow sub-tab, newest day first, none dropped: a page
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
    const { results } = await DB.prepare('SELECT o.id, o.version, o.at, o.body, s.name FROM shadow_open o LEFT JOIN strategies s ON s.id = o.id AND s.version = o.version').all();
    for (const r of results) {
      let list = null; try { list = JSON.parse(r.body); } catch (e) { continue; }
      for (const p of Array.isArray(list) ? list : []) open.push({ ...p, strategy: r.id, version: r.version, name: r.name || r.id, asOf: r.at });
    }
  }
  return json({ ok: true, trades, open, next });
}

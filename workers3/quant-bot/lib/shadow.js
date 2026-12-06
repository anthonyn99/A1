// Neo Cortex shadow (back 2026-12-05 evening, Tony: "bring back Shadow trading, shadow this strat over time, make sure i
// can clearly see the daily shadow results in Neo Cortex tab, dont paper trade this yet just shadow").
// A shadow strategy places no order. Tony's PC runs the backtest engine on the real bars after each close (A1-Priv
// tools/strat/shadow.mjs: this worker's 10 ms CPU plan cannot) and writes one row per day: the trades that closed that
// day as if on the $5,000 book, and what it holds into the next session. The PC re-sends the whole record since the
// strategy entered shadow, so a day it missed (PC off) is filled in by the next run.
//   POST /shadow/days  { id, version, days: [{ day, trades: [...], holding: [...], pnl, equity }] }   (Tony's key)
//   GET  /shadow       every shadow strategy: its summary and its last 90 days
import { json } from './lab.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/, ID = /^[a-z0-9][a-z0-9-]{2,39}$/;
const MAX_DAYS = 400;
const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const r2 = (x) => Math.round(x * 100) / 100;

/** One day from the PC, checked → its row values, or a reason. */
export function checkDay(d) {
  if (!d || !DAY.test(String(d.day || ''))) return 'each day needs day YYYY-MM-DD';
  if (!Array.isArray(d.trades) || d.trades.length > 60 || !Array.isArray(d.holding || []) || (d.holding || []).length > 60) return 'trades and holding are lists of up to 60';
  if (![d.pnl, d.equity].every(Number.isFinite)) return 'pnl and equity are numbers';
  const trades = d.trades.map((t) => ({ symbol: String(t.symbol || '').slice(0, 12), side: t.side === 'short' ? 'short' : 'long', entry: +t.entry, exit: +t.exit, pnl: r2(+t.pnl), ret: Math.round(+t.ret * 1e5) / 1e5, reason: String(t.reason || '').slice(0, 12) }));
  if (trades.some((t) => !t.symbol || ![t.entry, t.exit, t.pnl, t.ret].every(Number.isFinite))) return 'each trade needs symbol, entry, exit, pnl and ret';
  return { day: d.day, trades, holding: (d.holding || []).map((s) => String(s).slice(0, 12)), pnl: r2(d.pnl), equity: r2(d.equity), wins: trades.filter((t) => t.pnl > 0).length };
}

export async function postShadowDays(env, b, at = Date.now()) {
  if (!b || !ID.test(String(b.id || '')) || !Number.isInteger(b.version) || !Array.isArray(b.days) || b.days.length > MAX_DAYS) return bad(`id, version and up to ${MAX_DAYS} days are needed`);
  const row = await env.DB.prepare('SELECT stage FROM strategies WHERE id = ? AND version = ?').bind(b.id, b.version).first();
  if (!row) return bad('no strategy ' + b.id + ' version ' + b.version, 404);
  if (row.stage !== 'shadow') return bad(`${b.id} is ${row.stage}, not in shadow`, 409);
  const days = [];
  for (const d of b.days) { const c = checkDay(d); if (typeof c === 'string') return bad(c); days.push(c); }
  // The whole record is re-sent each time (deterministic from the bars): replace it, so a revised bar revises the day.
  const stmts = [env.DB.prepare('DELETE FROM shadow_days WHERE id = ? AND version = ?').bind(b.id, b.version)];
  for (const d of days) {
    stmts.push(env.DB.prepare('INSERT INTO shadow_days (id, version, day, at, trades, wins, pnl, equity, body) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(b.id, b.version, d.day, at, d.trades.length, d.wins, d.pnl, d.equity, JSON.stringify({ trades: d.trades, holding: d.holding })));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, id: b.id, version: b.version, days: days.length });
}

/** The days of one strategy (oldest first) → its summary. */
export function summaryOf(days, start = 5000) {
  let pnl = 0, peak = start, dd = 0, trades = 0, wins = 0, gw = 0, gl = 0, up = 0;
  for (const d of days) {
    pnl += d.pnl; trades += d.trades; wins += d.wins;
    if (d.pnl > 0) up++;
    for (const t of d.list || []) { if (t.pnl > 0) gw += t.pnl; else gl -= t.pnl; }
    const eq = start + pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq);
  }
  return { days: days.length, upDays: up, trades, wins, winRate: trades ? wins / trades : null, pf: gl > 0 ? r2(gw / gl) : gw > 0 ? null : null,
    pnl: r2(pnl), ret: Math.round(pnl / start * 1e4) / 1e4, drawdown: r2(dd), first: days[0]?.day || null, last: days.at(-1)?.day || null };
}

export async function getShadow({ DB }) {
  const { results: strategies } = await DB.prepare("SELECT s.id, s.version, s.name, s.spec, s.report, s.updated, l.since, l.why FROM strategies s " +
    "LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version WHERE s.stage = 'shadow' ORDER BY s.updated DESC LIMIT 20").all();
  const out = [];
  for (const s of strategies) {
    const { results } = await DB.prepare('SELECT day, at, trades, wins, pnl, equity, body FROM shadow_days WHERE id = ? AND version = ? ORDER BY day').bind(s.id, s.version).all();
    const days = results.map((r) => { const b = JSON.parse(r.body); return { day: r.day, at: r.at, trades: r.trades, wins: r.wins, pnl: r.pnl, equity: r.equity, list: b.trades, holding: b.holding }; });
    const spec = JSON.parse(s.spec);
    out.push({ id: s.id, version: s.version, name: s.name, since: s.since ?? s.updated, why: s.why || null, thesis: spec.thesis || null,
      backtest: s.report ? (({ trades, winRate, profitFactor, expectancy, cagr, maxDD }) => ({ trades, winRate, pf: profitFactor, expectancy, cagr, maxDD }))(JSON.parse(s.report)) : null,
      summary: summaryOf(days), days: days.slice(-90).reverse() });
  }
  return json({ ok: true, strategies: out });
}

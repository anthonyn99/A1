// Today's Desk regime for the bot (Batch 5 D4, A1-Priv docs/TradeHub/quant-desk.md): one of trend-up, trend-down, chop,
// high-vol, risk-off, from SPY's daily bars by core/desk-regime.js, the same code the PC's backtest and shadow use.
// Worked out once a trade date: the first paper tick reads SPY's daily bars (one Alpaca call), stores the label in
// bot_meta `desk:regime`, and tells the Desk (Regime's line, a brain entry). Every later tick reads it from this isolate's
// memory, or one D1 read. A strategy with `regimes` opens trades only on a listed day; exits are never blocked.
import { deskRegime, REGIME_TEXT } from '../core/desk-regime.js';
import { objects } from './market.js';
import { postBatch } from './desk.js';

const KEY = 'desk:regime', SPAN = 420 * 86_400_000, RETRY = 15 * 60_000;
let memo = null;   // { date, label } for this isolate

/** → { date, label, since, rv, phase, asOf } for `date` (label null when SPY's bars cannot be read: nothing is blocked). */
export async function todayRegime(env, date, now, { broker, fresh = false } = {}) {
  if (!fresh && memo && memo.date === date && (memo.label || now < memo.retryAt)) return memo;
  const row = await env.DB.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(KEY).first().catch(() => null);
  let cur = null;
  try { cur = row ? JSON.parse(row.v) : null; } catch { cur = null; }
  if (cur && cur.date === date) return (memo = cur);
  let r = null;
  try { r = deskRegime(objects((await broker.bars(['SPY'], '1d', now - SPAN, now)).SPY || []), now); } catch (e) { console.warn('Desk regime:', e.message); }
  // A failed read is not stored: this isolate tries again after RETRY (one Alpaca call per 15 minutes at most), never in a loop.
  if (!r) return (memo = { date, label: null, retryAt: now + RETRY });
  const out = { date, ...r };
  const msg = `Today: ${REGIME_TEXT[r.label] || r.label} (${r.label}, ${r.since} day${r.since === 1 ? '' : 's'}; SPY 20-day volatility ${(Math.round((r.rv || 0) * 1000) / 10).toFixed(1)}%, ${String(r.phase || '').toLowerCase()})`;
  await env.DB.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(KEY, JSON.stringify(out), now).run();
  await postBatch(env, { agents: [{ id: 'regime', status: 'ok', msg }],
    brain: [{ kind: 'regime', hash: date, family: r.label, title: msg, source: 'regime', metrics: { label: r.label, since: r.since, rv: r.rv, phase: r.phase, asOf: r.asOf } }] }, now).catch((e) => console.warn('Desk regime post:', e.message));
  return (memo = out);
}

/** For tests: forget this isolate's memo. */
export const resetRegimeMemo = () => { memo = null; };

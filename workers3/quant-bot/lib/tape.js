// The session so far, "the tape", for the bot (Tony 2026-12-09; A1-Priv TradeHub/core/desk-tape.js). The Desk regime
// (lib/regime.js) is set by the previous close; the tape says what today is doing: rally, advancing, mixed, declining or
// selloff. Each ticker reads ITS OWN market: SPY, QQQ when it is a Nasdaq 100 stock, and its sector fund (SOXX for chips,
// XLF for banks, ...), averaged (core/desk-tape.js tapeFunds / tickerTape). The paper tick reads every fund the
// strategies' tickers need once a minute and hands the reads to every shard (session.fundTapes), so a 1-minute strategy
// (whose own 120 bars do not reach yesterday's close) still sees its ticker's session.
// Cost: the funds' 5-minute bars come through market.js loadBars as ONE group, cached per closed bar, so at most one
// Alpaca call per five minutes for all of them. A change of SPY's label or of any fund's (a few times a day) is stored in
// bot_meta `desk:tape` and posted on Regime's line; an unchanged read writes nothing (rulebook 20).
import { tapeNow, tapeText, fundsFor, FUND_NAME, TAPE_TEXT, MARKET_FUND } from '../core/desk-tape.js';
import { REGIME_TEXT } from '../core/desk-regime.js';
import { loadBars, objects } from './market.js';
import { postBatch } from './desk.js';

const KEY = 'desk:tape';
let memo = null;   // { date, sig } last stored, for this isolate

/** → { tape, fundTapes } now: SPY's tape (null before the first bar closes, or SPY unreadable: nothing is lifted) and
 *  each fund's read ({ SPY: tape, QQQ: tape, SOXX: tape, ... }) for the funds `symbols` need. */
export async function todayTape(env, now, session, { broker, cache, regime = null, symbols = [] } = {}) {
  const funds = fundsFor(symbols), fundTapes = {};
  try {
    const got = await loadBars(broker, funds, '5m', now, session, cache);
    for (const f of funds) { const r = tapeNow(objects(got[f] || []), 5, now); if (r) fundTapes[f] = r; }
  } catch (e) { console.warn('Desk tape:', e.message); }
  const tape = fundTapes[MARKET_FUND] || null;
  if (!tape) return { tape: null, fundTapes: {} };
  const sig = funds.map((f) => f + ':' + (fundTapes[f] ? fundTapes[f].label : '-')).join(',');
  if (!memo || memo.date !== session.date) {
    const row = await env.DB.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(KEY).first().catch(() => null);
    try { memo = row ? JSON.parse(row.v) : null; } catch { memo = null; }
  }
  if (memo && memo.date === session.date && memo.sig === sig) return { tape, fundTapes };
  memo = { date: session.date, sig, label: tape.label };
  const others = funds.filter((f) => f !== MARKET_FUND && fundTapes[f]).map((f) => `${FUND_NAME[f] || f} ${TAPE_TEXT[fundTapes[f].label] || fundTapes[f].label}`);
  const msg = `Today: ${REGIME_TEXT[regime] || 'regime unknown'}${regime ? ` (${regime})` : ''}; the session so far: ${tapeText(tape)}`
    + (others.length ? `; ${others.join(', ')}` : '') + '. Each ticker reads its own market (S&P 500, the Nasdaq 100 if it is in it, its sector); Day and Scalp may trade with it when it backs their side.';
  const store = { ...memo, move: tape.move, intraday: tape.intraday, asOf: tape.asOf,
    funds: Object.fromEntries(Object.entries(fundTapes).map(([f, r]) => [f, { label: r.label, move: r.move, intraday: r.intraday }])) };
  await env.DB.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at')
    .bind(KEY, JSON.stringify(store), now).run().catch((e) => console.warn('Desk tape store:', e.message));
  await postBatch(env, { agents: [{ id: 'regime', status: 'ok', msg }] }, now).catch((e) => console.warn('Desk tape post:', e.message));
  return { tape, fundTapes };
}

/** For tests: forget this isolate's memo. */
export const resetTapeMemo = () => { memo = null; };

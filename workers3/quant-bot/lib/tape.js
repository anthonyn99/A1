// The session so far, "the tape", for the bot (Tony 2026-12-09; A1-Priv TradeHub/core/desk-tape.js). The Desk regime
// (lib/regime.js) is set by the previous close; the tape says what today is doing: rally, advancing, mixed, declining or
// selloff, from SPY's regular-hours 5-minute bars. The paper tick reads it once a minute and hands it to every shard, so
// a 1-minute strategy (whose own 120 bars do not reach yesterday's close) still sees the session.
// Cost: SPY's 5-minute bars come through market.js loadBars, cached per closed bar, so at most one Alpaca call per five
// minutes. A change of label (a few times a day) is stored in bot_meta `desk:tape` and posted on Regime's line; an
// unchanged label writes nothing (rulebook 20).
import { tapeNow, tapeText } from '../core/desk-tape.js';
import { REGIME_TEXT } from '../core/desk-regime.js';
import { loadBars, objects } from './market.js';
import { postBatch } from './desk.js';

const KEY = 'desk:tape';
let memo = null;   // { date, label } last stored, for this isolate

/** → { label, move, intraday, asOf } for now, or null (before the first bar closes, or SPY unreadable: nothing is lifted). */
export async function todayTape(env, now, session, { broker, cache, regime = null } = {}) {
  let tape = null;
  try { tape = tapeNow(objects((await loadBars(broker, ['SPY'], '5m', now, session, cache)).SPY || []), 5, now); } catch (e) { console.warn('Desk tape:', e.message); }
  if (!tape) return null;
  if (!memo || memo.date !== session.date) {
    const row = await env.DB.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(KEY).first().catch(() => null);
    try { memo = row ? JSON.parse(row.v) : null; } catch { memo = null; }
  }
  if (memo && memo.date === session.date && memo.label === tape.label) return tape;
  memo = { date: session.date, label: tape.label };
  const msg = `Today: ${REGIME_TEXT[regime] || 'regime unknown'}${regime ? ` (${regime})` : ''}; the session so far: ${tapeText(tape)}. Day and Scalp may trade with the session when it backs their side.`;
  await env.DB.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at')
    .bind(KEY, JSON.stringify({ ...memo, move: tape.move, intraday: tape.intraday, asOf: tape.asOf }), now).run().catch((e) => console.warn('Desk tape store:', e.message));
  await postBatch(env, { agents: [{ id: 'regime', status: 'ok', msg }] }, now).catch((e) => console.warn('Desk tape post:', e.message));
  return tape;
}

/** For tests: forget this isolate's memo. */
export const resetTapeMemo = () => { memo = null; };

// COPY of A1-Priv TradeHub/core/family.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: a strategy's family (Batch 5 D3, docs/TradeHub/quant-desk.md). Pure; no imports, so strategy.js can
// re-export it. familyHash says when two strategies are "the same idea" (the graveyard); familyOf names the family.
const sessionsOf = (s) => (Array.isArray(s.sessions) && s.sessions.length ? s.sessions : ['regular']);   // strategy.js's rule

/** Batch 5 D3, the graveyard: a hash of what makes two strategies "the same idea" (side, timeframe, horizon, entry and
 *  exit rules, entry timing, sessions, regimes), with every number bucketed on a log scale (±12%), so RSI 14 and RSI 15, or a
 *  1.5 and 1.6 ATR stop, collide, while RSI 14 and RSI 20 do not. Sizing, limits, names and symbols are left out.
 *  Shared by the PC's Quant (refuses a repeat death) and quant-bot (writes the death). 'f' + 8 hex digits. */
export function familyHash(spec) {
  const s = spec || {};
  const bucket = (x) => (x === 0 ? 0 : Math.sign(x) * Math.round(Math.log(Math.abs(x)) / Math.log(1.25)));
  const canon = (x) => (Array.isArray(x) ? '[' + x.map(canon).join(',') + ']' : x && typeof x === 'object'
    ? '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}'
    : typeof x === 'number' ? String(bucket(x)) : JSON.stringify(x));
  const str = canon({ side: s.side, timeframe: s.timeframe, horizon: s.horizon, entry: s.entry, exit: s.exit, entryAt: s.entryAt, sessions: sessionsOf(s), style: s.style, leader: s.leader, regimes: s.regimes });
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'f' + h.toString(16).padStart(8, '0');
}

export const FAMILIES = ['trend', 'mean-revert', 'breakout', 'scalp', 'leader', 'multi-tf', 'event', 'short', 'other'];
/** The family a strategy belongs to, for the board, the funnel and Scout's spread (one word from FAMILIES). */
export function familyOf(spec) {
  const s = spec || {}, j = JSON.stringify([s.entry, s.exit]).toLowerCase();
  if (s.style === 'scalp') return 'scalp';
  if (s.leader || /"src":"lead"|"lag\.ret"/.test(j)) return 'leader';   // D6: core/leader.js
  if (/"tf\(/.test(j) || /"tf":"/.test(j)) return 'multi-tf';
  if (s.earningsBlackout === false || /earnings|gap|catalyst|event/.test(j) || s.entryAt === 'close') return 'event';
  if (/breakout|orb|opening-range|donchian|"high"|range/.test(j)) return 'breakout';
  if (/rsi|bollinger|zscore|stoch|meanrev|revert|vwapdev/.test(j)) return 'mean-revert';
  if (/ema|sma|adx|macd|trend|supertrend|relstrength/.test(j)) return 'trend';
  if (s.side === 'short') return 'short';
  return 'other';
}

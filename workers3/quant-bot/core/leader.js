// COPY of A1-Priv TradeHub/core/leader.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: leader signals (Batch 5 D6, docs/TradeHub/quant-desk.md). Pure.
//
// A strategy may follow another symbol: `leader: { symbol: 'SOXX' }`. A rule reference with `src: 'lead'` reads that
// indicator on the leader's bars of the strategy's own timeframe, lined up by exact bar time (a bar the leader does not
// have is no signal); `lag.ret` (n) is the leader's n-bar return minus the stock's own, the follower's lag. Exit rules
// may read the leader too (a leader flip closes the trade). Only indicators made from the bars alone may be read on the
// leader (core/strategy-rules.js HTF_INDICATORS).
export const SYM_RE = /^\^?[A-Z0-9][A-Z0-9.\-]{0,9}$/;

/** The leader's ticker, or null. */
export const leaderOf = (spec) => (spec && spec.leader && typeof spec.leader === 'object' && typeof spec.leader.symbol === 'string' ? spec.leader.symbol : null);
/** Does any rule (strategy.js rulesOf) read the leader? */
export const usesLeader = (rules) => (rules || []).some((r) => r && (r.src === 'lead' || r.ind === 'lag.ret'));

/** Why the spec's leader is wrong → reasons (empty = fine). `rules` = rulesOf(spec). */
export function checkLeader(spec, rules) {
  const e = [];
  if (spec.leader != null) {
    if (typeof spec.leader !== 'object' || Array.isArray(spec.leader) || !SYM_RE.test(spec.leader.symbol || '')) e.push('leader must be { symbol: a ticker }');
    else if (spec.leader.timeframe != null && spec.leader.timeframe !== spec.timeframe) e.push('the leader is read on the strategy\'s own timeframe');
    else if (!usesLeader(rules)) e.push(`no rule reads the leader ${spec.leader.symbol} (src: "lead" or lag.ret)`);
  } else if (usesLeader(rules)) e.push('a rule reads the leader: name it as leader: { symbol }');
  return e;
}

// COPY of A1-Priv TradeHub/core/size-learn.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: position size learns from a losing streak (Batch 5 D8b, docs/TradeHub/quant-desk.md). Pure.
//
// Conviction (N5) already grows a strategy's size with a measured edge. This adds the other half of what a trader does:
// after a run of losses, or a drawdown, trade smaller until it recovers. quant-bot's review works the factor out once
// after the close from the strategy's closed paper trades of its current trial (strategy_life.size_x) and the entry
// scales the shares by it. It only ever shrinks a position (never under one share), so no risk limit can be passed.
//
//   sizeFactor(rs) → { x, streak, ddR, why }   rs: the R of each closed trade, oldest first
//     x 1, 0.75 or 0.5 (with recovery steps between): after STEP_1.losses losses in a row or a STEP_1.ddR R drawdown
//     from the trial's best, x 0.75; after STEP_2's, x 0.5; each winning trade after that gives back RECOVER, up to 1.
export const STEP_1 = Object.freeze({ losses: 3, ddR: 3, x: 0.75 }), STEP_2 = Object.freeze({ losses: 5, ddR: 5, x: 0.5 }), RECOVER = 0.25;
const r2 = (x) => Math.round(x * 100) / 100;

/** The size factor after these trades (see above), with the reason in words. */
export function sizeFactor(rs = []) {
  let x = 1, streak = 0, cum = 0, peak = 0;
  for (const r of rs || []) {
    if (!Number.isFinite(r)) continue;
    cum += r; peak = Math.max(peak, cum);
    const dd = peak - cum;
    if (r > 0) { streak = 0; x = Math.min(1, x + RECOVER); continue; }
    streak++;
    if (streak >= STEP_2.losses || dd >= STEP_2.ddR) x = Math.min(x, STEP_2.x);
    else if (streak >= STEP_1.losses || dd >= STEP_1.ddR) x = Math.min(x, STEP_1.x);
  }
  const ddR = r2(peak - cum);
  const why = x >= 1 ? 'full size' : `size x${x}: ${streak ? `${streak} loss${streak === 1 ? '' : 'es'} in a row` : 'recovering'}, ${ddR}R below its best${x < 1 && !streak ? ', a win at a time back to full' : ''}`;
  return { x, streak, ddR, why };
}

/** Shares scaled by the factor: never under one share, never more than sized. */
export const scaleShares = (qty, x) => (Number.isFinite(x) && x < 1 && qty >= 1 ? Math.max(1, Math.floor(qty * x)) : qty);

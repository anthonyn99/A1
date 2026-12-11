// COPY of A1-Priv TradeHub/core/readiness.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: live readiness (Batch 5 D8, docs/TradeHub/quant-desk.md). Pure; quant-bot computes it for every
// strategy on paper (GET /lifecycle) and the Neo Cortex tab shows it as a score and a checklist. Paper is the rehearsal
// for live: each check compares what paper really did with what shadow and the backtest promised. Live trading stays off
// (a later batch): the checklist says what would have to be true first.
//
//   readiness({ style, need, paper, shadow, slip, replay, sessions, critic, trail }) → { score, ready, items }
//     paper   { trades, wins, pf, pnl, rs: [R of each closed trade] }        the trial's closed paper trades
//     shadow  { trades, winRate, pf } | null                                 its uncapped shadow twin, same version
//     slip    { fills, avg, model } | null    average adverse slippage a share at the opening fill vs the cost model ($)
//     replay  { signals, matched }                                         the PC replay: live signals it saw vs the bot
//     sessions                                                             paper sessions so far
//     critic  { pass, cause } | null; trail { on, moved, trades } | null   moved = trades whose stop moved off stop0
//   items: [{ key, label, pass (true / false / null = not judged yet), value, need, part (0-1) }]; score = mean part x 100
//   of the judged items; ready = every scored item passes.
export const READY = Object.freeze({ sessions: 10, minPF: 1.15, driftWin: 0.15, driftPF: 0.75, slipX: 1.5, missedMax: 0.1, lossMean: -1.25, lossWorst: -2, minCompare: 10, minFills: 5, minSignals: 10 });
/** Paper trades a style needs before it could go live (the same counts shadow asks before paper). */
export const READY_TRADES = Object.freeze({ scalp: 100, day: 30, swing: 20, invest: 20 });

const pct = (x) => Math.round(x * 100) + '%';
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');
const clamp = (x) => Math.max(0, Math.min(1, x));

/** Scores one strategy against every paper-to-live check and lists each one with its value and what it needs. */
export function readiness({ style = 'swing', need = null, paper = {}, shadow = null, slip = null, replay = null, sessions = 0, critic = null, trail = null } = {}) {
  const items = [], add = (key, label, pass, value, needText, part, scored = true) => items.push({ key, label, pass, value, need: needText, part: pass == null ? null : clamp(part), scored });
  const n = paper.trades || 0, want = need || READY_TRADES[style] || 20;
  add('trades', 'Enough paper trades', n >= want, `${n} trades`, `${want} for a ${style} strategy`, n / want);
  add('sessions', 'Enough sessions', sessions >= READY.sessions, `${sessions} sessions`, `${READY.sessions} sessions`, sessions / READY.sessions);
  const pf = paper.pf, edge = n ? (pf === Infinity || pf >= READY.minPF) && paper.pnl > 0 : null;
  add('edge', 'An edge after costs', edge, n ? `PF ${pf === Infinity ? 'no losses' : f2(pf)}, ${paper.pnl >= 0 ? '+' : '-'}$${Math.abs(paper.pnl || 0).toFixed(2)}` : 'no trades yet', `PF ${READY.minPF} and a profit`, pf === Infinity ? 1 : (pf || 0) / READY.minPF);
  // Paper against its shadow twin: the same rules, held to Tony's limits on one side, uncapped on the other.
  if (shadow && shadow.trades >= READY.minCompare && n >= READY.minCompare) {
    const wr = paper.wins / n, dw = Math.abs(wr - (shadow.winRate || 0)), ratio = Number.isFinite(shadow.pf) && shadow.pf > 0 ? (pf === Infinity ? 2 : (pf || 0) / shadow.pf) : 1;
    add('drift', 'Paper matches shadow', dw <= READY.driftWin && ratio >= READY.driftPF, `won ${pct(wr)} vs ${pct(shadow.winRate || 0)}, PF ${f2(pf === Infinity ? null : pf)} vs ${f2(shadow.pf)}`, `win rate within ${pct(READY.driftWin)}, PF at least ${pct(READY.driftPF)} of shadow's`, Math.min(1 - Math.max(0, dw - READY.driftWin), ratio / READY.driftPF));
  } else add('drift', 'Paper matches shadow', null, 'not enough trades on both sides yet', `${READY.minCompare} trades each`, 0);
  if (slip && slip.fills >= READY.minFills && slip.model > 0) {
    const x = slip.avg / slip.model;
    add('slippage', 'Fills as costed', x <= READY.slipX, `$${slip.avg.toFixed(3)} a share vs $${slip.model.toFixed(3)} costed`, `at most ${READY.slipX}x the cost model`, READY.slipX / Math.max(x, READY.slipX) * (x <= READY.slipX ? 1 : 0.8));
  } else add('slippage', 'Fills as costed', null, 'not enough fills yet', `${READY.minFills} fills`, 0);
  if (replay && replay.signals >= READY.minSignals) {
    const missed = 1 - (replay.matched || 0) / replay.signals;
    add('missed', 'Live caught its signals', missed <= READY.missedMax, `${pct(missed)} missed (${replay.signals - (replay.matched || 0)} of ${replay.signals})`, `at most ${pct(READY.missedMax)}`, missed <= READY.missedMax ? 1 : READY.missedMax / missed);
  } else add('missed', 'Live caught its signals', null, 'not enough replayed signals yet', `${READY.minSignals} signals`, 0);
  // Losses the planned size: a stop that gaps or slips through shows up here before it shows up live.
  const losses = (paper.rs || []).filter((r) => Number.isFinite(r) && r < 0);
  if (losses.length >= 3) {
    const mean = losses.reduce((a, r) => a + r, 0) / losses.length, worst = Math.min(...losses);
    add('losses', 'Losses the planned size', mean >= READY.lossMean && worst >= READY.lossWorst, `average loss ${f2(mean)}R, worst ${f2(worst)}R`, `average at most ${Math.abs(READY.lossMean)}R, none past ${Math.abs(READY.lossWorst)}R`, Math.min(READY.lossMean / Math.min(mean, READY.lossMean), READY.lossWorst / Math.min(worst, READY.lossWorst)));
  } else add('losses', 'Losses the planned size', null, 'too few losses to judge', '3 losing trades', 0);
  if (trail && trail.on) {
    const judged = trail.trades >= READY.minCompare;
    add('trail', 'The trailing stop works', judged ? trail.moved > 0 : null, `moved on ${trail.moved} of ${trail.trades} trades`, `moves on at least one of ${READY.minCompare}`, judged && trail.moved > 0 ? 1 : 0);
  }
  add('critic', critic && critic.gate === false ? 'The Neo Gate' : 'The Critic', true, critic && critic.pass === false ? `overridden by a stricter shadow record (${critic.cause || 'flagged'})` : critic && critic.pass ? 'clean' : 'not run', 'clean, or overridden by a stronger shadow record', 1, false);
  add('live', 'Live trading', null, 'off (a later batch)', 'Tony turns it on, never Neo Cortex', 0, false);
  const scored = items.filter((x) => x.scored && x.pass != null);
  const score = scored.length ? Math.round(scored.reduce((a, x) => a + x.part, 0) / items.filter((x) => x.scored).length * 100) : 0;
  return { score, ready: items.filter((x) => x.scored).every((x) => x.pass === true), items: items.map(({ scored: s, ...x }) => ({ ...x, scored: s })) };
}

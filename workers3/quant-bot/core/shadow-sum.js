// COPY of A1-Priv TradeHub/core/shadow-sum.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Helios shadow: one record's summary, computed in ONE place (2026-12-08, the shadow write fix). Tony's PC (and the
// Oracle VM) holds every day of a record and sends only the days that changed; quant-bot keeps the summary beside the
// open positions (shadow_open), so neither the lifecycle nor the Shadow sub-tab has to read every day again. When a whole
// record arrives (a reset), quant-bot computes the same summary itself from this same function.

const r2 = (x) => Math.round(x * 100) / 100;

/**
 * The summary of one shadow record, from its days oldest first.
 * @param {Array<{day: string, pnl: number, trades: Array<{pnl: number}>}>} days every day of the record, oldest first
 * `activeDays` is how many days closed a trade and `daySq` the sum of their squared results: the luck check judges a record
 * by days, because one signal that fires on many tickers at once is one event (Batch 16 HR2).
 * @returns {{days: number, upDays: number, activeDays: number, daySq: number, trades: number, wins: number, grossWin: number, grossLoss: number, pnl: number, drawdown: number, first: string|null, last: string|null}}
 */
export function recordSummary(days) {
  // pnl is the sum of the closed trades (what the lifecycle judges); up days and drawdown follow each day's own pnl.
  let trades = 0, wins = 0, grossWin = 0, grossLoss = 0, pnl = 0, curve = 0, peak = 0, drawdown = 0, upDays = 0, activeDays = 0, daySq = 0;
  for (const d of days || []) {
    let dayPnl = 0;
    for (const t of d.trades || []) { trades++; pnl += t.pnl; dayPnl += t.pnl; if (t.pnl > 0) { wins++; grossWin += t.pnl; } else grossLoss -= t.pnl; }
    if ((d.trades || []).length) { activeDays++; daySq += dayPnl * dayPnl; }
    curve += d.pnl;
    if (d.pnl > 0) upDays++;
    peak = Math.max(peak, curve); drawdown = Math.max(drawdown, peak - curve);
  }
  const list = days || [];
  return { days: list.length, upDays, activeDays, daySq: r2(daySq), trades, wins, grossWin: r2(grossWin), grossLoss: r2(grossLoss), pnl: r2(pnl), drawdown: r2(drawdown),
    first: list[0]?.day || null, last: list.at(-1)?.day || null };
}

/**
 * A summary sent by the PC, checked → the summary, or null when any field is missing or not a number.
 * @param {object} s the summary as sent
 * @returns {ReturnType<typeof recordSummary>|null}
 */
export function checkSummary(s) {
  if (!s || typeof s !== 'object') return null;
  const n = ['days', 'upDays', 'trades', 'wins', 'grossWin', 'grossLoss', 'pnl', 'drawdown'];
  if (!n.every((k) => Number.isFinite(s[k]))) return null;
  // Sent since December 17, 2026; a host still on older code sends none, and that record waits for its day counts.
  const byDay = Number.isInteger(s.activeDays) && s.activeDays >= 0 && s.daySq >= 0 && Number.isFinite(s.daySq) ? { activeDays: s.activeDays, daySq: r2(s.daySq) } : {};
  const day = (x) => (x == null ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(x)) ? String(x) : undefined);
  const first = day(s.first), last = day(s.last);
  if (first === undefined || last === undefined) return null;
  return { days: s.days, upDays: s.upDays, ...byDay, trades: s.trades, wins: s.wins, grossWin: r2(s.grossWin), grossLoss: r2(s.grossLoss), pnl: r2(s.pnl), drawdown: r2(s.drawdown), first, last };
}

import { flattenDue, lossCloses } from '../core/risk-book.js';
import { dayStyle } from '../core/scalp.js';
import { nyClock } from '../core/clock.js';
import { reconcile, deployedOf } from './reconcile.js';
import { clientId, closeIntent, confirmMoves, exitDueOf, handOf, keepExitDue, liveIntents, lockOf, nightDue, paperEntries, repairFills, restoreProtection, scaleOutIntent, settlePart, splitsOf, syncIntents, trailIntent } from './orders.js';
import { logEvent, readBotState, readSettings } from './state.js';
import { readMarketContext } from './context.js';
import { noteSlot } from './lifecycle.js';
import { weeklyGuard } from './live-guard.js';
import { recheckKill } from './kill.js';
import { MANUAL_WHY, handTarget, manualAsk } from './by-hand.js';
import { lockTick } from './lock.js';
import { nextSession, preopen, settleClosed, settleSplits } from './splits.js';

const MIN = 60000;
const bySymbol = (positions) => new Map(positions.map((row) => [row.symbol, row]));
const isTimed = (row, session) => flattenDue(row, session.minutes, { half: session.half, flattenBy: JSON.parse(row.spec).flattenBy });

async function failure(db, status, now, reason) {
  const errors = Math.min(3, status.errors + 1);
  if (status.errors === errors) return;
  await db.prepare('UPDATE bot_state SET errors = ? WHERE id = 1').bind(errors).run();
  if (errors === 3) await logEvent(db, { key: 'paper-broker-guard-' + Math.floor(now / (15 * MIN)),
    ts: now, kind: 'guard', why: 'The paper broker failed three checks. New entries paused. ' + reason });
}

export async function notePaperFailure(env, at, reason) {
  await failure(env.DB, await readBotState(env.DB), at, reason);
}

async function markRisk(db, broker, session, status, book, limits, at) {
  const frame = Math.floor(at / (15 * MIN));
  const fresh = frame !== Math.floor((status.lastCheck || 0) / (15 * MIN));
  const pauseDay = status.pauseDay === session.date || book.dayPnl <= -limits.book * limits.dailyLossPct / 100 ? session.date : null;
  const state = { pauseDay, ...(status.killReport ? { killReport: status.killReport } : {}), date: session.date, market: session.open ? 'open' : 'closed', half: session.half,
    startingEquity: book.startingEquity, book: book.book, equity: book.equity, peak: book.peak, dayPnl: book.dayPnl,
    ...deployedOf(book, status, session.date), positions: book.positions,
    pending: book.pending, guard: book.risk, buyingPower: book.buyingPower };
  if (fresh || (book.risk.state === 'halt' && !status.halted) || status.errors || pauseDay !== (status.pauseDay || null) || !status.peak || book.peak > status.peak || status.book !== book.book || status.recount) {
    await db.prepare('UPDATE bot_state SET last_check = ?, snapshot = ?, errors = 0, halted = COALESCE(halted, ?) WHERE id = 1')
      .bind(at, JSON.stringify(state), book.risk.state === 'halt' ? book.risk.why : null).run();
  }
  if (book.risk.state !== 'ok' && status.guard?.why !== book.risk.why) {
    await logEvent(db, { key: 'risk-guard-' + session.date + '-' + frame, ts: at, kind: 'guard', why: book.risk.why });
  }
  if (fresh) {
    await settleClosed(db, broker, at).catch((e) => console.warn('Helios closed splits:', e.message));
    await repairFills(db, broker, at).catch((e) => console.warn('Helios fill repair:', e.message));   // before the sleeves are marked; never in the way of trading
    const slot = frame * 15 * MIN;
    const market = new Map(book.positions.filter((p) => p.order).map((p) => [p.order, p.qty * p.price * (p.side === 'short' ? -1 : 1)]));
    const { results } = await db.prepare("SELECT o.strategy, o.version, o.status, f.client_id, SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE -f.qty END) AS net, SUM(CASE f.side WHEN 'sell' THEN f.qty*f.price ELSE -f.qty*f.price END) AS cash FROM bot_fills f JOIN bot_order_intents o ON f.client_id = o.client_id GROUP BY f.client_id, o.strategy, o.version").all();
    const sleeves = new Map(), gap = (row) => row.status === 'closed' && Math.abs(row.net) > 1e-6;
    let tried = {};   // when repairFills first met each gap
    if (results.some(gap)) try { tried = JSON.parse((await db.prepare("SELECT v FROM bot_meta WHERE k = 'ledger:repair'").first())?.v || '{}'); } catch (e) { tried = {}; }
    for (const row of results) {
      const key = row.strategy + ':' + row.version;
      const sleeve = sleeves.get(key) || { strategy: row.strategy, version: row.version, pnl: 0 };
      // 2026-12-29: a closed trade still waiting on a closing fill (lib/ledger.js) marked the whole position as lost in this slot,
      // for good. Its strategy skips the slots until it balances; a gap not repaired within a day is left out, as everywhere else.
      if (gap(row)) { if (tried[row.client_id] && at - tried[row.client_id].first < 86400000) sleeve.waiting = true; }
      else sleeve.pnl += row.cash + (market.get(row.client_id) || 0);
      sleeves.set(key, sleeve);
    }
    if (sleeves.size) await db.batch([...sleeves.values()].filter((row) => !row.waiting).map((row) =>
      db.prepare('INSERT OR IGNORE INTO bot_equity (strategy,version,slot,equity) VALUES (?,?,?,?)').bind(row.strategy,row.version,slot,row.pnl)));
  }
}

/** opts.weekly: the weekly loss limit (lib/live-guard.js; by default on every capped book, i.e. Live), checked on this cycle's reconciled equity
 *  BEFORE any entry (audit 2026-12-22 finding 2); a hit blocks entries and cancels unfilled entry remainders, while every
 *  exit and stop keeps working. */
export async function paperCycle(env, input, broker, clock = Date.now, opts = {}) {
  const { now: scheduledAt, session, outcomes, exits, rows, dataError, trails = [], scales = [] } = input;
  const db = env.DB, config = await readSettings(db);
  const status = await readBotState(db);
  if (config.settings.mode !== 'paper') return { skipped: 'mode-or-kill' };
  // Audit 2026-12-22 (finding 4): a kill switch that has not finished is rechecked every cycle (bounded: one read of
  // positions and orders, a re-close at most every 5 minutes); flat clears kill_pending only, the halt stays for Tony.
  if (status.killPending) return { skipped: 'mode-or-kill', recheck: await recheckKill(env, broker, scheduledAt).catch((e) => ({ ok: false, problems: [e.message] })) };
  if (input.preopen) return preopen(db, broker, scheduledAt).then(() => ({ checked: true }), (e) => ({ skipped: 'preopen', reason: e.message }));
  try {
    const [account, positions, open, known, calendar] = await Promise.all([
      broker.account(), broker.positions(), broker.orders(), liveIntents(db), readMarketContext(env.CONTEXT_DB || db),   // Batch 13: Live reads the main book's calendar
    ]);
    const refreshed = await syncIntents(db, broker, known, positions, open, scheduledAt);
    // 2026-12-28: a position whose stock split goes on its new shares first (lib/splits.js); everything below reads those.
    const split = await settleSplits(db, broker, refreshed, positions, scheduledAt);
    const orders = split.applied.size || split.unfit.size ? await broker.orders() : open;
    if (split.applied.size) status.recount = 1;
    // Its bars may still be in the old ones that day and the next: what is worked out from bars waits; stop and target go on.
    const newShares = (row) => { const day = splitsOf(row).at(-1)?.day; return !!day && session.date <= nextSession(day); };
    const book = reconcile(account, positions, orders, refreshed, { ...status, dayPaused: status.pauseDay === session.date }, config.settings.limits);
    // Finding 5: an exit, trail or partial exit worked out on the other book's row is not this book's (a Live Desk one
    // carries no book and applies to both).
    const mine = (x) => !x.book || x.book === (input.book || 'paper');
    const raw = bySymbol(positions), exitReasons = new Map(exits.filter(mine).map((row) => [row.id, row.why])), trailTo = new Map(trails.filter(mine).map((row) => [row.id, row])), scaleTo = new Map(scales.filter(mine).map((row) => [row.id, row]));
    const working = new Map(orders.map((order) => [order.client_order_id, order]));
    let protective = !split.waiting.size;
    // AQ8: a daily-loss hit (today's, or already marked) closes what Settings ▸ Money's "Daily loss action" says; 'pause' closes nothing.
    const L = config.settings.limits, lossHit = status.pauseDay === session.date || (!split.waiting.size && book.dayPnl != null && book.dayPnl <= -L.book * L.dailyLossPct / 100);
    // Finding 2: the week's loss on the equity reconciled a moment ago, latched before any order can be reserved.
    // A capped book (Live, lib/live.js cappedDb) always has it: no caller can forget it.
    const weekly = opts.weekly ?? (db.limitCap ? (d, at, equity) => weeklyGuard(d, at, { equity }) : null);
    const week = weekly && !split.waiting.size ? await weekly(db, scheduledAt, book.equity) : null;
    const weekHit = !!week?.hit;
    const lossWhy = L.dailyLossAction === 'close-all' ? 'The daily loss limit was hit; closing every position (Settings: close everything)' : 'The daily loss limit was hit; closing Day and Scalp positions (Settings: close day trades)';
    // One trade's check. 2027-01-02: each is on its own, so an order Alpaca refuses on one position no longer ends the
    // minute for every position after it (their exits and end-of-day closes were never sent, and nothing said so).
    const check = async (row) => {
      if (split.waiting.has(row.client_id)) return;
      if (split.applied.has(row.client_id) || (newShares(row) && /^(Signal exit|TP hit)/.test(exitReasons.get(row.client_id) || ''))) exitReasons.delete(row.client_id);
      if (newShares(row)) { trailTo.delete(row.client_id); scaleTo.delete(row.client_id); }
      // A split trade's stop never trails to the price or past it: bars still in the old shares would put it there.
      if (splitsOf(row).length && Number(raw.get(row.symbol)?.current_price) <= trailTo.get(row.client_id)?.stop) trailTo.delete(row.client_id);
      const carry = row.side === 'short' && nyClock(row.opened || row.requested).date < session.date;
      const time = isTimed(row, session) || (session.closedForDay && dayStyle(row.style));
      if (carry) protective = false;
      const why = carry ? 'A short carried past its entry session; covering immediately' : nightDue(row) ? 'The stop was hit overnight and the overnight exit did not fill in full; closing the rest at the open'
        : session.open && manualAsk(row) ? MANUAL_WHY : time ? 'End of day: flat by the session close'
        : lossHit && lossCloses(row.style, L) ? lossWhy : exitReasons.get(row.client_id)
        // 2026-12-29: an exit worked out earlier that waited on its stop's cancel (lib/orders.js exitDueOf).
        || (session.open && !split.applied.has(row.client_id) ? exitDueOf(row, scheduledAt) : null)
        || (session.open ? handTarget(row, raw.get(row.symbol)) : null);
      // Lock in profit (lib/lock.js) first: a trade being sold and bought back is left alone by everything below, and whatever
      // would close it now means it is not bought back.
      if (lockOf(row) && row.status === 'held') {
        // An exit that falls due while the lock runs is kept on the trade: a daily one is worked out in one minute only.
        if (why && session.open && !time) await keepExitDue(db, row, why, scheduledAt);
        const lock = await lockTick(db, broker, row, scheduledAt, { why: why || (lossHit ? 'the daily loss limit was hit' : weekHit ? "the week's loss limit was hit" : null), position: raw.get(row.symbol), open: session.open, pause: opts.pause });
        if (lock) { if (!lock.protected) protective = false; status.recount = 1; return; }
      }
      const pending = working.get(row.client_id);
      // An unfilled entry works for 30 minutes from when it was PLACED. It counted from the signal bar until 2026-12-04:
      // a daily strategy's bar is the previous session's, so every daily limit entry was canceled on the next minute
      // (NET, 9:32 ET), silently. The cancel is journaled now.
      // A Scanner swing lane's zone entry (lib/scanner.js) may take longer to trade into: it works 3 hours.
      const works = String(row.strategy).startsWith('scanner-') && row.style === 'swing' ? 180 : 30;
      const stale = scheduledAt - (row.requested || row.bar_time) > works * MIN || weekHit;
      if ((why || stale) && pending && ['working','held'].includes(row.status) &&
          Number(pending.qty) > Number(pending.filled_qty || 0) && pending.id) {
        try { if (pending.status !== 'pending_cancel') await broker.cancel(pending.id); }
        catch (error) {
          if (row.side !== 'short') { if (![404, 422].includes(error.status)) throw error; }   // Alpaca ended it already
          else {
          protective = false;
          await logEvent(db, { key: 'short-cancel-' + row.client_id + '-' + Math.floor(scheduledAt / (15 * MIN)),
            ts: scheduledAt, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
            why: 'Could not cancel the remaining short entry: ' + error.message });
          }
        }
        if (row.side === 'short' && why) { protective = false; return; } // confirm the remainder is gone before covering
        if (!why && !(Number(pending.filled_qty) > 0)) {
          await logEvent(db, { key: 'unfilled-' + row.client_id, ts: scheduledAt, kind: 'skip', symbol: row.symbol, side: row.side,
            strategy: row.strategy, version: row.version, barTime: row.bar_time, fired: true,
            why: weekHit ? `The limit entry at $${Number(row.entry_price).toFixed(2)} was canceled: the week's loss reached the weekly limit.`
              : `The limit entry at $${Number(row.entry_price).toFixed(2)} did not fill within ${works === 180 ? '3 hours' : '30 minutes'}, so it was canceled.` });
        }
      }
      // Audit 2026-12-22 (finding 3): an exit Alpaca did not accept, or a partial exit that left shares unverified, holds
      // new entries this cycle (it was logged and the cycle went on to enter).
      if (why && raw.has(row.symbol)) { if (!(await closeIntent(db, broker, row, why, scheduledAt, orders))) protective = false; }
      // AQ7: a partial exit due this bar (it puts a stop on the rest itself; the next minute's check confirms it).
      else if (raw.has(row.symbol) && scaleTo.has(row.client_id) && row.status === 'held') {
        const part = {};
        await scaleOutIntent(db, broker, row, handOf(row)?.stop ? { ...scaleTo.get(row.client_id), then: 'hold' } : scaleTo.get(row.client_id), scheduledAt, orders, raw.get(row.symbol), part);
        if (part.protected === false) {
          protective = false;
          await logEvent(db, { key: 'pending-stop-' + row.client_id + '-' + Math.floor(scheduledAt / (15 * MIN)),
            ts: scheduledAt, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
            why: 'Waiting to confirm a protective stop on the shares left after the partial exit. New entries remain paused.' });
        }
      }
      else if (raw.has(row.symbol) && await restoreProtection(db, broker, row, scheduledAt, raw.get(row.symbol), orders)) {
        // D5: protected this tick, so the stop may move toward profit (a trailing stop or breakeven).
        // One Tony set by hand stays where he put it (lib/by-hand.js).
        if (row.status === 'held') await confirmMoves(db, broker, row, scheduledAt);   // a move Alpaca had not confirmed
        if (row.status === 'held') await settlePart(db, broker, row, raw.get(row.symbol), scheduledAt);   // a partial exit that was still selling
        if (trailTo.has(row.client_id) && row.status === 'held' && !handOf(row)?.stop) await trailIntent(db, broker, row, trailTo.get(row.client_id), scheduledAt, orders);
      } else if (raw.has(row.symbol)) {
        protective = false;
        await logEvent(db, { key: 'pending-stop-' + row.client_id + '-' + Math.floor(scheduledAt / (15 * MIN)),
          ts: scheduledAt, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
          why: 'Waiting to confirm a protective stop for the full Alpaca position. New entries remain paused.' });
      }
    };
    const problems = [];
    for (const row of refreshed) {
      try { await check(row); }
      catch (error) {
        protective = false;
        console.warn('Helios check of ' + row.symbol + ':', error.message);
        problems.push(row.symbol + ': ' + error.message);   // an issue when it lasts (service.js step 'positions'), never an alert for one slow answer
      }
    }
    // Finding 2: the book is marked (its snapshot, the daily-loss pause, the guard) even when a data shard failed; the
    // broker's balances were read fine, only the market data was not.
    if (!split.waiting.size) await markRisk(db, broker, session, status, book, config.settings.limits, scheduledAt);
    else await db.prepare('UPDATE bot_state SET last_check = ? WHERE id = 1').bind(scheduledAt).run();
    if (dataError) {
      await noteHeldBack(db, outcomes, scheduledAt, 'Live could not read its account: ' + dataError);
      await failure(db, status, scheduledAt, dataError);
      return { skipped: 'stale-data', reason: dataError };
    }
    const marketCurrent = session.open && clock() - scheduledAt < MIN;
    const managed = new Set(refreshed.map((row) => row.symbol));
    if (marketCurrent && protective && !weekHit && !status.halted && !config.settings.paused && book.risk.state === 'ok' &&
        positions.every((row) => managed.has(row.symbol))) {
      const fresh = session.daily ? await notYet(db, outcomes, scheduledAt) : outcomes;
      await paperEntries(db, broker, fresh, rows, { ...book, positions: [...book.positions, ...book.pending] }, calendar, session, scheduledAt, clock);
      if (rows.length && session.daily) await noteSlot(db, session.date, 0);
      if (rows.length && (session.minutes - session.openMin) % 15 === 1) await noteSlot(db, session.date, Math.floor((session.minutes - session.openMin) / 15));
    } else {
      await noteHeldBack(db, outcomes, scheduledAt, !marketCurrent ? 'The minute had passed before Live could place it'
        : weekHit ? 'Live was past its weekly loss limit' : status.halted ? 'Live was stopped (' + status.halted + ')' : config.settings.paused ? 'Live was paused'
        : book.risk.state !== 'ok' ? 'Live was past a loss limit (' + book.risk.state + ')'
        : 'Live was waiting on a protective stop or held a position it does not manage');
    }
    return { checked: true, ...(problems.length ? { problem: problems.slice(0, 3).join('; ') } : {}), ...(week ? { week } : {}) };
  } catch (error) {
    await failure(db, status, scheduledAt, error.message);
    return { skipped: 'broker', reason: error.message };
  }
}

/** The daily look taken again (lib/paper-tick.js dailyMissed): what the first try already sent or skipped stays as it is. */
async function notYet(db, outcomes, at) {
  const day = nyClock(at).date;
  const [sent, skipped] = await Promise.all([
    db.prepare('SELECT client_id AS id FROM bot_order_intents WHERE requested >= ?').bind(at - 20 * MIN).all(),
    db.prepare("SELECT event_key AS id FROM bot_events WHERE day = ? AND kind = 'skip'").bind(day).all()]);
  const done = new Set([...sent.results, ...skipped.results].map((r) => r.id));
  return outcomes.filter((p) => !p.barTime || (!done.has(clientId(p)) && !done.has('skip-' + clientId(p))));
}

/** Audit 2026-12-14: an entry the live book held back for a book-wide reason (a stop, a pause, a loss limit, a late
 *  minute) is a stated skip, so lib/live-review.js does not count it as missed. Paper's outcomes carry no step, so
 *  paper writes nothing here. */
async function noteHeldBack(db, outcomes, now, why) {
  for (const p of outcomes || []) {
    if (p.step == null || p.skip) continue;
    await logEvent(db, { key: 'skip-' + clientId(p), ts: now, kind: 'skip', symbol: p.symbol, side: p.side,
      strategy: p.strategy, version: p.version, why, barTime: p.barTime, fired: true });
  }
}

// Cloudflare entrypoint. The HTTP API remains independently testable with Node.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import api from './worker.js';
import { inspectShard } from './lib/shard.js';
import { paperBroker } from './lib/alpaca.js';
import { loadVolume } from './lib/market.js';
import { readSettings } from './lib/state.js';
import { flattenPaper } from './lib/kill.js';
import { paperCycle } from './lib/paper-cycle.js';
import { runPaper } from './lib/paper-tick.js';
import { admit, review, closeOf } from './lib/lifecycle.js';
import { briefTick } from './lib/brief.js';
import { flushOutbox } from './lib/outbox.js';
import { refreshWatchlist } from './lib/watchlist.js';
import { feedEvents } from './lib/desk-feed.js';
import { nightGuard } from './lib/night-guard.js';
import { noteSteps, staleBeat } from './lib/issues.js';
import { nyClock } from './core/clock.js';
import { isTradingDay } from './core/holidays.js';

export class CortexShard extends WorkerEntrypoint {
  inspect(symbols, strategies, now, session, managed) {
    return inspectShard(this.env, symbols, strategies, now, session, {
      managed, volumeOf: (symbol, date) => this.ctx.exports.CortexShard.volume(symbol, date),
    });
  }

  volume(symbol, date) {
    return loadVolume(paperBroker(this.env), [symbol], date, caches.default);
  }
}

export class CortexExecution extends DurableObject {
  #tail = Promise.resolve();

  #serial(action) {
    const next = this.#tail.then(action);
    this.#tail = next.catch(() => {});
    return next;
  }

  cycle(input) {
    return this.#serial(() => paperCycle(this.env, input, paperBroker(this.env)));
  }

  liquidate() {
    return this.#serial(() => flattenPaper(this.env));
  }
}

/** Admit waiting strategies straight to paper from 09:00 New York until 15 minutes before the close (every minute to
 *  09:30, then every 5 minutes: a research run's picks start the same session); review the day once after the close
 *  (lib/lifecycle.js). A failure here is logged and never stops the trading tick. */
async function lifecycle(env, at) {
  const { date, minutes } = nyClock(at);
  if (!isTradingDay(date)) return undefined;
  const close = closeOf(date), doAdmit = minutes >= 9 * 60 && minutes <= close - 15 && (minutes <= 9 * 60 + 30 || minutes % 5 === 0), doReview = minutes >= 13 * 60 + 5;
  if (!doAdmit && !doReview) return undefined;
  try {
    if (doAdmit) await admit(env, at);
    if (doReview) await review(env, at);
    return null;
  } catch (e) { console.warn('Neo Cortex lifecycle:', e.message); return e.message || String(e); }
}

/** Batch 11 E3: run one cron step and keep its result for the issues history (lib/issues.js): undefined = it had nothing
 *  to do, null = it ran fine, a string = what went wrong. A step never stops the ones after it. */
async function step(results, k, fn, label) {
  try { const r = await fn(); if (r !== undefined) results[k] = r; }
  catch (e) { console.warn('Neo Cortex ' + label + ':', e.message); results[k] = e.message || String(e); }
}

export default {
  ...api,
  async scheduled(controller, env, ctx) {
    const at = controller.scheduledTime, results = {};
    // D9: the overnight runs (00:00-09:59 UTC, every 5 minutes) do only the overnight mental stop, and nothing else.
    if (new Date(at).getUTCHours() < 10) {
      const night = await nightGuard(env, at, paperBroker(env));
      if (night) results['night-guard'] = night.error || null;
      if (night && (night.acted || night.error)) await step(results, 'outbox', async () => { const o = await flushOutbox(env, at); return o.error || (o.items ? null : undefined); }, 'alerts');
      await noteSteps(env, results, at).catch((e) => console.warn('Neo Cortex issues:', e.message));
      return;
    }
    // Tony's current watchlist first (every 30 minutes of a session; one read otherwise), so admit and the tick use it.
    await step(results, 'watchlist', async () => {
      const wl = await refreshWatchlist(env, at);
      if (wl.startsWith('error')) { console.warn('Neo Cortex watchlist:', wl); return wl.replace(/^error: /, ''); }
      return wl === 'skipped' ? undefined : null;
    }, 'watchlist');
    await step(results, 'lifecycle', () => lifecycle(env, at), 'lifecycle');
    const { settings } = await readSettings(env.DB);
    const inspect = (symbols, strategies, now, session, managed = []) => ctx.exports.CortexShard.inspect(symbols, strategies, now, session, managed);
    if (settings.mode === 'paper') {
      await step(results, 'trading', async () => {
        const outcome = await runPaper(env, at, inspect, (input) => env.EXECUTION.getByName('account').cycle(input));
        if (outcome?.reason) console.warn('Neo Cortex:', outcome.reason);
        if (outcome?.skipped === 'market-unavailable') return 'the market clock could not be read' + (outcome.reason ? ': ' + outcome.reason : '');
        return outcome?.skipped === 'outside-session' ? undefined : null;
      }, 'trading');
    }
    // N8: the daily brief after the close (lib/brief.js); never in the way of the trading tick.
    if (settings.mode !== 'off') await step(results, 'brief', async () => { await briefTick(env, at); return null; }, 'brief');
    // N8: what happened this tick goes to quant-api as alerts (lib/outbox.js), in every mode (a kill while off too).
    await step(results, 'outbox', async () => {
      const out = await flushOutbox(env, at);
      if (out.error) { console.warn('Neo Cortex alerts:', out.error); return out.error; }
      if (out.skipped && out.items) return out.skipped;   // e.g. the secret is missing: alerts are waiting
      return out.items ? null : undefined;   // only a batch that went out proves the alerts work
    }, 'alerts');
    // Batch 5 D3: what the tick did reaches the Desk (one read of new events; nothing written when nothing happened).
    await step(results, 'desk', async () => { await feedEvents(env, at); return null; }, 'desk');
    // Batch 11 E3: has the PC gone quiet (every 15 minutes of a trading day)? Then the issues history, written only on a change.
    await step(results, 'pc-beat', () => staleBeat(env, at), 'PC beat');
    await noteSteps(env, results, at).catch((e) => console.warn('Neo Cortex issues:', e.message));
  },
};

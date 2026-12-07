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
  if (!isTradingDay(date)) return;
  try {
    const close = closeOf(date);
    if (minutes >= 9 * 60 && minutes <= close - 15 && (minutes <= 9 * 60 + 30 || minutes % 5 === 0)) await admit(env, at);
    if (minutes >= 13 * 60 + 5) await review(env, at);
  } catch (e) { console.warn('Neo Cortex lifecycle:', e.message); }
}

export default {
  ...api,
  async scheduled(controller, env, ctx) {
    const at = controller.scheduledTime;
    // D9: the overnight runs (00:00-09:59 UTC, every 5 minutes) do only the overnight mental stop, and nothing else.
    if (new Date(at).getUTCHours() < 10) {
      const night = await nightGuard(env, at, paperBroker(env));
      if (night && (night.acted || night.error)) { try { await flushOutbox(env, at); } catch (e) { console.warn('Neo Cortex alerts:', e.message); } }
      return;
    }
    // Tony's current watchlist first (every 30 minutes of a session; one read otherwise), so admit and the tick use it.
    const wl = await refreshWatchlist(env, at);
    if (wl.startsWith('error')) console.warn('Neo Cortex watchlist:', wl);
    await lifecycle(env, at);
    const { settings } = await readSettings(env.DB);
    const inspect = (symbols, strategies, now, session, managed = []) => ctx.exports.CortexShard.inspect(symbols, strategies, now, session, managed);
    let outcome;
    if (settings.mode === 'paper') {
      outcome = await runPaper(env, at, inspect, (input) => env.EXECUTION.getByName('account').cycle(input));
    }
    if (outcome?.reason) console.warn('Neo Cortex:', outcome.reason);
    // N8: the daily brief after the close (lib/brief.js); never in the way of the trading tick.
    if (settings.mode !== 'off') {
      try { await briefTick(env, at); } catch (e) { console.warn('Neo Cortex brief:', e.message); }
    }
    // N8: what happened this tick goes to quant-api as alerts (lib/outbox.js), in every mode (a kill while off too).
    try { const out = await flushOutbox(env, at); if (out.error) console.warn('Neo Cortex alerts:', out.error); } catch (e) { console.warn('Neo Cortex alerts:', e.message); }
    // Batch 5 D3: what the tick did reaches the Desk (one read of new events; nothing written when nothing happened).
    try { await feedEvents(env, at); } catch (e) { console.warn('Neo Cortex desk:', e.message); }
  },
};

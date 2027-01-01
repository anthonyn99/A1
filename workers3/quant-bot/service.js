// Cloudflare entrypoint. The HTTP API remains independently testable with Node.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import api, { sha256Hex } from './worker.js';
import { inspectShard } from './lib/shard.js';
import { paperBroker } from './lib/alpaca.js';
import { loadVolume } from './lib/market.js';
import { readSettings } from './lib/state.js';
import { flattenPaper, recheckKill } from './lib/kill.js';
import { paperCycle } from './lib/paper-cycle.js';
import { runPaper, packsOf } from './lib/paper-tick.js';
import { liveBroker, liveConfigured, liveEnv, liveInput, liveOn, liveRoster } from './lib/live.js';
import { liveReviewTick } from './lib/live-review.js';
import { admit, review, closeOf } from './lib/lifecycle.js';
import { briefTick } from './lib/brief.js';
import { flushOutbox, QUANT_API } from './lib/outbox.js';
import { refreshWatchlist } from './lib/watchlist.js';
import { feedEvents } from './lib/desk-feed.js';
import { booksTick } from './lib/books.js';
import { manualClose, manualLevels, manualNote } from './lib/by-hand.js';
import { manualLock } from './lib/lock.js';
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

  // TEMPORARY load probe (2027-01-01, removed the same day): its own cache, no orders, nothing written to D1.
  async probe(symbols, rows, now, session) {
    const cache = await caches.open('probe'), broker = paperBroker(this.env);
    return (await inspectShard(this.env, symbols, rows, now, session, { cache, volumeOf: (symbol, date) => loadVolume(broker, [symbol], date, cache) })).length;
  }

  volume(symbol, date) {
    return loadVolume(paperBroker(this.env), [symbol], date, caches.default);
  }
}

/** Oracle gave Helios a VM (workers3/neo-vm, over a service binding only): one alert to Tony by the same road as every
 *  Helios alert. quant-api fires each key once, so asking again is harmless. -> did quant-api take it? */
export class VmNews extends WorkerEntrypoint {
  async claimed({ id, title, body }) {
    if (!this.env.CORTEX_SECRET) return false;
    const items = [{ key: 'vm:' + String(id).slice(-40), type: 'issues', ts: Date.now(), title, body, route: 'cortex:desk' }];
    const res = await fetch((this.env.QUANT_API_URL || QUANT_API) + '/alerts/cortex', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cortex-secret': this.env.CORTEX_SECRET }, body: JSON.stringify({ items }) });
    return res.ok;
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

  /** The overnight stop, in the same queue: it writes the same rows as Tony's own closes and levels. */
  night(at, live = false) {
    return this.#serial(() => (live ? nightGuard(liveEnv(this.env), at, (settings) => liveBroker(this.env, settings)) : nightGuard(this.env, at, () => paperBroker(this.env))));
  }

  /** Audit 2026-12-22 finding 4: the kill switch's recheck, in the same queue as the cycle. */
  recheck() {
    return this.#serial(() => recheckKill(this.env, paperBroker(this.env)));
  }

  /** Tony closes a position, or moves its stop and target, by hand (lib/by-hand.js), in the same queue as the cycle. */
  closeTrade(ask, live) {
    return this.#serial(() => manualClose(live ? liveEnv(this.env) : this.env, ask, live ? liveBroker(this.env) : paperBroker(this.env)));
  }

  /** Tony locks in a profit: sold, then bought back (lib/lock.js), in the same queue. */
  lockTrade(ask, live) {
    return this.#serial(() => manualLock(live ? liveEnv(this.env) : this.env, ask, live ? liveBroker(this.env) : paperBroker(this.env)));
  }

  tradeNote(ask, live) {
    return this.#serial(() => manualNote(live ? liveEnv(this.env) : this.env, ask));
  }

  tradeLevels(ask, live) {
    return this.#serial(() => manualLevels(live ? liveEnv(this.env) : this.env, ask, live ? liveBroker(this.env) : paperBroker(this.env)));
  }

  liveRecheck() {
    return this.#serial(() => recheckKill(liveEnv(this.env), liveBroker(this.env)));
  }

  /** Batch 13: the Live book, on the instance named 'live' (its own queue): the same cycle on LIVE_DB and the
   *  live account (lib/live.js). */
  liveCycle(input) {
    return this.#serial(async () => {
      const env = liveEnv(this.env), { settings } = await readSettings(env.DB);
      // L2 + audit 2026-12-22 finding 2: the week's loss is checked inside the cycle, on the equity just reconciled, before
      // any entry (it was checked after the cycle, on the 15-minute snapshot, so one order could pass a breach).
      return paperCycle(env, { ...input, book: 'live' }, liveBroker(this.env, settings));
    });
  }

  liveLiquidate() {
    return this.#serial(() => flattenPaper(liveEnv(this.env), { broker: liveBroker(this.env) }));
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
  } catch (e) { console.warn('Helios lifecycle:', e.message); return e.message || String(e); }
}

/** Batch 11 E3: run one cron step and keep its result for the issues history (lib/issues.js): undefined = it had nothing
 *  to do, null = it ran fine, a string = what went wrong. A step never stops the ones after it. */
async function step(results, k, fn, label) {
  try { const r = await fn(); if (r !== undefined) results[k] = r; }
  catch (e) { console.warn('Helios ' + label + ':', e.message); results[k] = e.message || String(e); }
}

export default {
  ...api,
  async fetch(req, env, ctx) {
    if (new URL(req.url).pathname !== '/probe/packs') return api.fetch(req, env, ctx);
    const hash = await sha256Hex((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
    if (req.method !== 'POST' || !String(env.ALLOWED_KEYS || '').toLowerCase().split(',').map((x) => x.trim()).includes(hash)) return new Response('no', { status: 401 });
    const b = await req.json(), calls = b.whole ? b.groups.map((g) => [g, b.rows, []]) : packsOf(b.groups, b.rows, [], b.session);
    const out = await Promise.allSettled(calls.map(([g, rows]) => ctx.exports.CortexShard.probe(g, rows, b.now, b.session)));
    return Response.json({ calls: calls.length, signals: out.reduce((n, x) => n + (x.value || 0), 0), failed: out.filter((x) => x.status === 'rejected').map((x) => String(x.reason?.message || x.reason).slice(0, 160)) });
  },
  async scheduled(controller, env, ctx) {
    const at = controller.scheduledTime, results = {};
    // D9: the overnight runs (00:00-09:59 UTC, every 5 minutes) do only the overnight mental stop, and nothing else.
    if (new Date(at).getUTCHours() < 10) {
      const night = await env.EXECUTION.getByName('account').night(at);
      if (night) results['night-guard'] = night.error || null;
      // The same check on the Live book and its account; skipped when nothing is approved for overnight.
      const live = night && night.approved !== 0 && liveConfigured(env) ? await env.EXECUTION.getByName('live').night(at, true) : null;
      if (night && liveConfigured(env)) results['night-guard-live'] = live?.error || null;
      if ([night, live].some((r) => r && (r.acted || r.error))) await step(results, 'outbox', async () => { const o = await flushOutbox(env, at); return o.error || (o.items ? null : undefined); }, 'alerts');
      await noteSteps(env, results, at).catch((e) => console.warn('Helios issues:', e.message));
      return;
    }
    // Tony's current watchlist first (every 30 minutes of a session; one read otherwise), so admit and the tick use it.
    await step(results, 'watchlist', async () => {
      const wl = await refreshWatchlist(env, at);
      if (wl.startsWith('error')) { console.warn('Helios watchlist:', wl); return wl.replace(/^error: /, ''); }
      return wl === 'skipped' ? undefined : null;
    }, 'watchlist');
    await step(results, 'lifecycle', () => lifecycle(env, at), 'lifecycle');
    const { settings } = await readSettings(env.DB);
    const inspect = (symbols, strategies, now, session, managed = []) => ctx.exports.CortexShard.inspect(symbols, strategies, now, session, managed);
    if (settings.mode === 'paper') {
      await step(results, 'trading', async () => {
        // Batch 13: Live runs after paper on the same signals, only while it has a strategy or a position.
        const roster = await liveRoster(env).catch((e) => { results.live = e.message || String(e); return null; });
        const live = liveOn(roster);
        const outcome = await runPaper(env, at, inspect, async (input) => {
          const done = await env.EXECUTION.getByName('account').cycle(input);
          if (live) await step(results, 'live', async () => {
            const o = await env.EXECUTION.getByName('live').liveCycle(liveInput(input, roster.enrolled, undefined, { paused: settings.paused === true }));
            return o?.reason ? o.reason : o?.checked ? null : undefined;
          }, 'Live');
          return done;
        }, { liveHeld: live ? roster.intents : [] });
        if (outcome?.reason) console.warn('Helios:', outcome.reason);
        if (outcome?.skipped === 'market-unavailable') return 'the market clock could not be read' + (outcome.reason ? ': ' + outcome.reason : '');
        // Audit 2026-12-22 (finding 7): a cycle the broker or the market data stopped is an issue until a cycle really runs.
        if (outcome?.skipped === 'broker') return 'the paper broker could not be reconciled' + (outcome.reason ? ': ' + outcome.reason : '');
        if (outcome?.skipped === 'stale-data') return 'the market data could not be read' + (outcome.reason ? ': ' + outcome.reason : '');
        return outcome?.skipped === 'outside-session' ? undefined : null;
      }, 'trading');
    }
    // Batch 13 L4/L5: Live's review after the close, once a day (lib/live-review.js): the ramp and the drift demotion.
    if (env.LIVE_DB && settings.mode === 'paper') await step(results, 'live-review', () => liveReviewTick(env, at), 'Live review');
    // Batch 16 HR8: every trade logged? Once after the close (lib/books.js).
    if (settings.mode === 'paper') await step(results, 'books', () => booksTick(env, at, () => paperBroker(env)), 'trade records');
    // Audit 2026-12-22 (finding 8): the Live book's records too, against its own account, kept in its own bot_meta.
    if (settings.mode === 'paper' && liveConfigured(env)) await step(results, 'books-live', () => booksTick(liveEnv(env), at, () => liveBroker(env)), 'Live trade records');
    // N8: the daily brief after the close (lib/brief.js); never in the way of the trading tick.
    if (settings.mode !== 'off') await step(results, 'brief', async () => { await briefTick(env, at); return null; }, 'brief');
    // N8: what happened this tick goes to quant-api as alerts (lib/outbox.js), in every mode (a kill while off too).
    await step(results, 'outbox', async () => {
      const out = await flushOutbox(env, at);
      if (out.error) { console.warn('Helios alerts:', out.error); return out.error; }
      if (out.skipped && out.items) return out.skipped;   // e.g. the secret is missing: alerts are waiting
      return out.items ? null : undefined;   // only a batch that went out proves the alerts work
    }, 'alerts');
    // Batch 5 D3: what the tick did reaches the Desk (one read of new events; nothing written when nothing happened).
    await step(results, 'desk', async () => { await feedEvents(env, at); return null; }, 'desk');
    // Batch 11 E3: has the PC gone quiet (every 15 minutes of a trading day)? Then the issues history, written only on a change.
    await step(results, 'pc-beat', () => staleBeat(env, at), 'PC beat');
    await noteSteps(env, results, at).catch((e) => console.warn('Helios issues:', e.message));
  },
};

// quant-api: TradeHub Quant's worker (A1-Priv docs/TradeHub/quant-plan.md).
// One door for market data, the budget ledger, and (later phases) signals,
// history, alerts and its file archive. Everything it stores is in D1 (two databases); it uses no KV.
//
// Who may call it: Tony's Orca key, sent as `Authorization: Bearer orca_sk_…`.
// The worker holds only the SHA-256 of the keys it accepts (secret
// ALLOWED_KEYS), so the key itself is never stored here, and with no
// ALLOWED_KEYS set every route but /health is refused.
//
// Routes
//   GET  /health                   { ok, db, time }                        no key needed
//   GET  /whoami                   { ok }
//   GET  /usage                    today's calls per service with caps, provider health, which keys are set
//   GET  /quotes?symbols=A,B       { quotes: {SYM: Quote}, asOf, missing, tried }   max 60; 503 when nobody answered
//   GET  /bars?symbol&tf&from&to&adj=1[&edge=0][&lane=cortex] { symbol, tf, bars, provider, complete, known, tried, check? }
//   GET  /bars/many?symbols(<=40)&tf(1m-1h)&from(<=7 days)[&lane=cortex] { tf, from, to, bars: {SYM: [...]}, complete }
//                                  check: daily history before 2016 from Yahoo, compared with Tiingo (lib/data.js compareReturns)
//   GET  /splits?symbol           { symbol, splits: [{ t, ratio, ex }] }  from Alpaca's corporate actions (Yahoo fallback), 6 h
//   GET  /trade/brokers            Batch 4 T1: { brokers: [{id, ready}] }; /trade/alpaca/* = /paper/*, /trade/webull/* = lib/brokers/webull.js (sandbox)
//   GET/PUT /trade/:broker/book, POST /trade/:broker/book/reset   Batch 4 T5: TradeHub's capital per broker (lib/books.js)
//   GET  /webull/probe             Batch 4 T0: the Webull sandbox, read-only (host, token, accounts, shared-account signs)
//   GET  /stream-keys              { alpaca: {key, secret, tradeKey: false} | null, finnhub: {key} }   the page's two live streams (Alpaca: the data-only account's key, never the trading one)
//   GET  /corrections?limit=50     the data doctor's log, newest first
//   POST /corrections              { items: [{kind, symbol, field, old_v, new_v, source, note}] }  max 50
//   GET  /snapshot?day[&slot]      { snapshot, watchlist }  the newest market snapshot up to that New York day
//   POST /snapshot                 { snapshot }  kept under its (day, slot); from the runner or the page
//   POST /snapshot/claim           { day, slot } → { granted }  one device builds a slot the runner missed
//   POST /watchlist                { symbols }   the watchlist the runner builds the snapshot for
//   GET/POST /cortex/list          the watchlist Helios watches (Helios settings; lib/cortex-list.js)
//                                  (it also marks the drawings of symbols that left it; 30 days gone = deleted)
//   GET  /drawings?symbol=X        { symbol, drawings, at }   Tony's drawings on that chart
//   PUT  /drawings                 { symbol, drawings }       replace them (at most 200, 64 KB)
//   POST /alerts/cortex            N8: Helios alerts from quant-bot (x-cortex-secret, no Orca key)   lib/cortex-alerts.js
//   GET  /cortex/signals?since&horizons  open GO / WATCH day, swing and invest signals for Helios's Scanner lanes (x-cortex-secret)   lib/signals.js
//   /alerts, /alerts/…             alert rules of every kind, the fires (the bell), config, catalysts,
//                                  a test push, the check on demand (lib/alerts.js; Phase 14)
//   GET  /signals?since&status&symbol&limit   { signals }   the scanner's ledger, newest first (lib/signals.js)
//   POST /signals                  { signals }   new signals; one already stored is left as it is
//   POST /grades                   { grades }    what happened to open signals
//   GET/PUT /signal-days          the Scanner's record per session and verdict (lib/signal-days.js)
//   GET/PUT /calibration           the setups' measured table (lib/backtest.js)
//   /paper/…                       paper trading on Alpaca's PAPER account (lib/paper.js: the only order code)
//   GET /backtests, GET /backtests/:id   read-only strategy backtest history
//   GET  /dossier?symbol&cik       the ticker dossier's parts (lib/dossier.js; at most 6 provider calls)
//   GET  /fundamentals?symbols     basic financials for the nightly ideas (at most 25 symbols)
//   GET/POST /ideas                the nightly ideas
//   POST /short-volume             FINRA short volume rows from the runner
//   /files/…                       the file archive, its own D1 database (lib/files.js; replaced Google Drive 2026-11-29)
//   /memory, /memory/:id, /memory/used   memory cards (lib/memory.js; Iris only proposes)
//   /history, /history/:id, /history/turn   conversations, one row per turn
//   GET /export/tables, GET /export, GET /history/old, POST /history/purge, POST /restore   (lib/archive.js)
//   POST /ai/chat                  Iris's fast lane, streamed (lib/ai.js)
//   POST /ai/gemini, /ai/gemini/discover   Gemini's ladder for search, images, long reads (lib/gemini.js)
//   POST /ai/hear                  Iris's hearing: Groq Whisper → Workers AI → Gemini audio (lib/hear.js)
//   GET  /ai/models, GET/POST /ai/evals    the model table and the graded question set's scores
//   GET/POST /brief                the daily brief and "What changed?" (lib/brief.js)
//   GET/POST/DELETE /wanted        what Iris was asked for and cannot do yet (lib/wanted.js)
//   GET  /options?symbol=X         Alpaca's free delayed chain (compact) + our IV log (lib/context.js)
//   GET  /macro                    rates, credit, the dollar and oil from FRED (no key), refreshed ≤ every 6 h
//   GET  /background               fed funds futures, VIX curve, put/call, futures positions (lib/background.js; the cron reads them)
//   GET  /macro/dates              past release days per kind (FRED's release calendar, 2025 on) for the event studies
//   GET  /earnings?symbols=A,B     earnings history from D1; GET /earnings/want + POST /earnings/days fill it (A1-Priv tools/earnings-feed.mjs reads Nasdaq)
//   GET  /summary?symbol=X         Yahoo's analysts, targets and key stats (R7's Analysis and Key Stats cards; lib/stock.js)
//   GET  /heatmap?symbols=A,B      market cap and the day's change for up to 600 symbols (R7's Heat Map; edge-cached)
//
// Cron (every minute, wrangler.toml): the alert check, which returns at once
// unless New York is in a session (lib/alerts.js check).
//
// Quote and Bar are exactly A1-Priv TradeHub/core/contracts.js. The worker
// never sends a freshness label: the page works it out from provider, t,
// heard, realtime and delayMs, so it can turn STALE by time alone.
import { CAPS, Ledger, day, readLatency, median } from './lib/ledger.js';
import { getQuotes, getBars, parseSymbols } from './lib/data.js';
import { getSplits } from './lib/splits.js';
import { debriefSearch } from './lib/debrief-search.js';
import { getPlan, putPlan } from './lib/debrief-plan.js';
import { isTracker, isYield } from './providers/trackers.js';
import { widgetRows, WIDGET_MAX, WIDGET_TTL } from './lib/widget-rows.js';
import { TFS, INTRADAY } from './lib/bars.js';
import { marketHours, nyMonthStart, nyMidnight } from './lib/time.js';
import * as alpaca from './providers/alpaca.js';
import { finnhub, publicCom, tiingo } from './providers/others.js';
import { fail, json } from './lib/http.js';
import { getSignals, postSignals, postGrades, cortexSignals } from './lib/signals.js';
import { getSignalDays, putSignalDays } from './lib/signal-days.js';
import { getCalibration, putCalibration, listBacktests, getBacktest } from './lib/backtest.js';
import { getDossier, getFundamentals, getIdeas, postIdeas, postShortVolume } from './lib/dossier.js';
import { getFilings } from './lib/filings.js';
import * as files from './lib/files.js';
import * as mem from './lib/memory.js';
import { getWanted, postWanted, deleteWanted } from './lib/wanted.js';
import * as arc from './lib/archive.js';
import * as ai from './lib/ai.js';
import { agent as aiAgent, agentLimits } from './lib/ai-agent.js';
import * as gem from './lib/gemini.js';
import { hear } from './lib/hear.js';
import * as paper from './lib/paper.js';
import { readBook, bookRoute } from './lib/books.js';
import * as webullProbe from './lib/webull-probe.js';
import * as webull from './lib/brokers/webull.js';
import { getBrief, postBrief } from './lib/brief.js';
import { getOptions, getEarnings, getEarningsWant, postEarningsDays } from './lib/context.js';
import { getMacro, getMacroDates, getMacroWant, postMacro } from './lib/macro.js';
import { usageMore } from './lib/usage-more.js';
import * as background from './lib/background.js';   // Batch 31 TH2
import { DRAWINGS_KEEP_MS, getDrawings, putDrawings } from './lib/charts.js';
import * as alerts from './lib/alerts.js';
import * as orderWatch from './lib/order-watch.js';
import * as halts from './lib/halts.js';   // Batch 31: trading halts
import { nightWindow, nightArmed, disarmNight } from './lib/night-watch.js';
import { cortexAlerts } from './lib/cortex-alerts.js';
import { freshPick, getCortexList, putCortexList, parsePick } from './lib/cortex-list.js';   // the watchlist Helios watches (2026-12-09)
import { tellCouncil } from './lib/council-clock.js';
import { dispatch } from './lib/dispatch.js';   // 2026-11-29: starts the GitHub runner on time (its own cron ran hours late)
import { getSummary, getSummaryWant, postSummary, getHeatmap } from './lib/stock.js';

export { DRAWINGS_MAX, DRAWINGS_BYTES, DRAWINGS_KEEP_MS } from './lib/charts.js';
export { ALERTS_MAX } from './lib/alerts.js';

export { CAPS, HEALTH_EVERY_MS, spend, noteHealth, day } from './lib/ledger.js';

const ORIGINS = [
  /^https:\/\/a1-priv\.av1\.workers\.dev$/,
  /^https:\/\/anthonyn99\.github\.io$/,
  /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/,
];
const DAY = 86400_000;
// The widest span one /bars request may ask for, per timeframe.
export const MAX_SPAN = { '1m': 45 * DAY, '5m': 400 * DAY, '15m': 400 * DAY, '30m': 400 * DAY, '1h': 2200 * DAY, '4h': 2200 * DAY };

export default {
  async fetch(req, env, ctx) {
    const cors = corsHeaders(req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const r = await route(req, env, new URL(req.url), ctx);
      const out = new Response(r.body, r);   // a cached response's headers are immutable
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    } catch (e) {
      return json({ ok: false, error: e.message || String(e), ...(e.extra || {}) }, e.status || 500, cors);
    }
  },
  // Every minute. Outside a New York session, only standing push retries run.
  async scheduled(event, env, ctx) {
    const t = (event && event.scheduledTime) || Date.now();
    ctx.waitUntil(alerts.check(env, t).catch((e) => console.warn('alert check:', e.message || e)));
    ctx.waitUntil(dispatch(env, t).then((r) => { if (r.sent || r.error) console.log('runner dispatch:', JSON.stringify(r)); }).catch((e) => console.warn('runner dispatch:', e.message || e)));
    // Orca's cloud council hears when a scheduled report is due (three calls a report, nothing on other minutes).
    ctx.waitUntil(tellCouncil(env, t).then((r) => { if (r) console.log('report due:', JSON.stringify(r)); }).catch((e) => console.warn('report due:', e.message || e)));
    // The paper account's daily record after the close (was the evening paper runner, retired 2026-12-11): a clock test each minute, two Alpaca reads a day.
    if (paper.recordDue(t)) ctx.waitUntil(paper.dailyRecord(env, t).then((r) => { if (r && (r.day || r.error)) console.log('paper record:', JSON.stringify(r)); }).catch((e) => console.warn('paper record:', e.message || e)));
    // Batch 31 TH2: the Market background figures, looked at twice an hour and read only when one can be new.
    ctx.waitUntil(background.tick(env, t).then((r) => { if (r && Object.keys(r.failed).length) console.warn('background:', JSON.stringify(r.failed)); }).catch((e) => console.warn('background:', e.message || e)));
    if (!alerts.inSession(t)) {
      // Batch 5 D2: overnight, the order watch runs only while an order placed for the night may still fill; it disarms
      // once every broker it read shows no open order.
      if (nightWindow(t) && await nightArmed(env, t)) ctx.waitUntil(orderWatch.watch(env, t).then((r) => (r && (!r.brokers || Object.values(r.brokers).every((x) => x.open === 0)) ? disarmNight(env) : null))
        .catch((e) => console.warn('order watch (night):', e.message || e)));
      return;
    }
    // T7: a paper order filled, partly filled, canceled or rejected → an alert (one read per broker; nothing when off).
    ctx.waitUntil(orderWatch.watch(env, t).catch((e) => console.warn('order watch:', e.message || e)));
    // Batch 31: a held or watched stock halted, or given a resume time → an alert (one small read; D1 only when the list changed).
    ctx.waitUntil(halts.watch(env, t).then((r) => { if (r.error) console.warn('halts:', r.error); }).catch((e) => console.warn('halts:', e.message || e)));
  },
};

async function route(req, env, url, ctx) {
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;
  if (m === 'GET' && (p === '/' || p === '/health')) {
    let db = false;
    try { db = !!(await env.DB.prepare('SELECT 1 AS one').first()); } catch (e) {}
    return json({ ok: true, db, time: Date.now() });
  }
  // N8: Helios's alerts from quant-bot's outbox, authorised by the shared CORTEX_SECRET (quant-bot holds no Orca key).
  if (m === 'POST' && p === '/alerts/cortex') return cortexAlerts(env, req, Date.now());
  // Helios trades Tony's CURRENT watchlist (2026-12-05): quant-bot reads it here every 15 minutes of a session. Since
  // 2026-12-09 that is the list picked in Helios settings (lib/cortex-list.js; a Webull list read fresh), else the followed lists.
  if (m === 'GET' && p === '/cortex/watchlist') {
    if (!env.CORTEX_SECRET) throw fail(503, 'CORTEX_SECRET is not set on quant-api');
    if (!same(req.headers.get('x-cortex-secret') || '', env.CORTEX_SECRET)) throw fail(401, 'bad secret');
    const pick = await freshPick(env, Date.now());
    if (pick) return json({ ok: true, symbols: pick.symbols, at: pick.at, list: { id: pick.id, name: pick.name } });
    const wl = await readWatchlist(env);
    return json({ ok: true, symbols: wl ? wl.symbols : null, at: wl ? wl.at : null, list: null });
  }
  // The Scanner lanes (2026-12-05 evening): quant-bot reads fresh GO and WATCH signals here every minute of a session.
  if (m === 'GET' && p === '/cortex/signals') {
    if (!env.CORTEX_SECRET) throw fail(503, 'CORTEX_SECRET is not set on quant-api');
    if (!same(req.headers.get('x-cortex-secret') || '', env.CORTEX_SECRET)) throw fail(401, 'bad secret');
    return cortexSignals(env, url);
  }
  // The phone widget's rows: prices only, no key (lib/widget-rows.js says why).
  if (m === 'GET' && p === '/widget/rows') return widgetRowsRoute(env, url, ctx);
  await auth(req, env);
  if (m === 'GET' && p === '/whoami') return json({ ok: true });
  if (m === 'GET' && p === '/usage') return usage(env);
  if (m === 'GET' && p === '/cortex/list') return getCortexList(env);
  if (m === 'POST' && p === '/cortex/list') return putCortexList(env, req);
  if (m === 'POST' && p === '/debrief/search') return debriefSearch(env, req);
  if (m === 'GET' && p === '/debrief/plan') return getPlan(env, url);
  if (m === 'POST' && p === '/debrief/plan') return putPlan(env, req);
  if (m === 'GET' && p === '/quotes') return quotes(env, url, ctx);
  if (m === 'GET' && p === '/bars') return bars(env, url, ctx);
  if (m === 'GET' && p === '/bars/many') return barsMany(env, url, ctx);
  if (m === 'GET' && p === '/splits') {   // the page joins bars from different reads by these (lib/splits.js)
    const sym = String(url.searchParams.get('symbol') || '').trim().toUpperCase(), now = Date.now(), L = await Ledger.load(env, now);
    try { return json({ ok: true, symbol: sym, splits: await getSplits(L, env, sym, now, { years: Math.max(0, Math.min(15, Math.floor(Number(url.searchParams.get('years')) || 0))) }) }); } finally { await later(ctx, L.flush(ctx)); }
  }
  if (m === 'GET' && p === '/stream-keys') {
    return json({
      ok: true,
      // The page's Alpaca stream gets a key from an EMPTY paper account used for data only (ALPACA_DATA_*),
      // never the key of the paper account TradeHub trades in: Alpaca has no data-only keys, so a key handed
      // to the page could place orders past every check in lib/paper.js. Without the data key the page gets no
      // Alpaca stream at all (Batch 12 AQ8: the trading-key fallback is gone; it fails closed).
      alpaca: env.ALPACA_DATA_KEY && env.ALPACA_DATA_SECRET ? { key: env.ALPACA_DATA_KEY, secret: env.ALPACA_DATA_SECRET, tradeKey: false } : null,
      finnhub: finnhub.has(env) ? { key: env.FINNHUB_KEY } : null,
    });
  }
  if (p === '/corrections' && m === 'GET') {
    const n = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
    const rows = (await env.DB.prepare('SELECT * FROM corrections ORDER BY at DESC, id DESC LIMIT ?').bind(n).all()).results || [];
    return json({ ok: true, corrections: rows });
  }
  if (p === '/corrections' && m === 'POST') return addCorrections(env, req);
  if (p === '/snapshot' && m === 'GET') return getSnapshot(env, url);
  if (p === '/snapshot' && m === 'POST') return putSnapshot(env, req, ctx);
  if (p === '/snapshot/claim' && m === 'POST') return claimSnapshot(env, req);
  if (p === '/watchlist' && m === 'POST') return putWatchlist(env, req);
  if (p === '/drawings' && m === 'GET') return getDrawings(env, url);
  if (p === '/drawings' && m === 'PUT') return putDrawings(env, req);
  if (p === '/alerts' || p.startsWith('/alerts/')) return alertsRoute(req, env, url, p, m);
  if (p === '/signals' && m === 'GET') return getSignals(env, url);
  if (p === '/signal-days' && m === 'GET') return getSignalDays(env, url);
  if (p === '/signal-days' && m === 'PUT') return putSignalDays(env, req);
  // New GO signals and graded signals he took raise their alerts after the answer (Phase 14).
  if (p === '/signals' && m === 'POST') return postSignals(env, req, (fresh) => later(ctx, alerts.raise(env, 'signal', fresh).catch((e) => console.warn('signal alerts:', e.message || e))));
  if (p === '/grades' && m === 'POST') return postGrades(env, req, (hits) => later(ctx, alerts.raise(env, 'graded', hits).catch((e) => console.warn('graded alerts:', e.message || e))));
  if (p === '/calibration' && m === 'GET') return getCalibration(env);
  if (p === '/calibration' && m === 'PUT') return putCalibration(env, req);
  // Paper trading (Phase 9C, lib/paper.js): the only order code, Alpaca PAPER only.
  if (p.startsWith('/paper/')) return paperRoute(req, env, url, p, m);
  // One address per broker (Batch 4 T1): /trade/alpaca/* is /paper/*, /trade/webull/* the Webull sandbox.
  if (p === '/trade/brokers' || p.startsWith('/trade/')) return tradeRoute(req, env, url, p, m);
  // Webull SANDBOX probe (Batch 4 T0): read-only; no order is placed (lib/webull-probe.js).
  if (m === 'GET' && p === '/webull/probe') return json(await webullProbe.probe(env));
  if (p === '/backtests' && m === 'GET') return listBacktests(env);
  if (p === '/dossier' && m === 'GET') return getDossier(env, url, ctx, later);
  if (p === '/fundamentals' && m === 'GET') return getFundamentals(env, url, ctx, later);
  // SEC 8-K catalysts (skills upgrade Q5): each symbol's recent 8-Ks, tagged by item, 2 hours in D1.
  if (p === '/filings' && m === 'GET') return getFilings(env, url, ctx, later);
  if (p === '/ideas' && m === 'GET') return getIdeas(env);
  if (p === '/ideas' && m === 'POST') return postIdeas(env, req);
  if (p === '/short-volume' && m === 'POST') return postShortVolume(env, req);
  // Phase 8: the archive, memory, history.
  // The file archive (lib/files.js, its own D1 database; replaced Drive 2026-11-29).
  if (p === '/files/health' && m === 'GET') return files.health(env);
  if (p === '/files/f' && m === 'PUT') return files.putRoute(env, req, url);
  if (p === '/files/list' && m === 'GET') return files.list(env, url);
  const ff = /^\/files\/f\/([\w-]{10,200})$/.exec(p);
  if (ff && m === 'GET') return files.getFile(env, ff[1]);
  if (ff && m === 'DELETE') return files.deleteFile(env, ff[1]);
  if (p === '/memory' && m === 'GET') return mem.getMemory(env, url);
  if (p === '/memory' && m === 'POST') return mem.postMemory(env, req);
  if (p === '/memory/used' && m === 'POST') return mem.usedMemory(env, req);
  const mc = /^\/memory\/([\w-]+)$/.exec(p);
  if (mc && m === 'PATCH') return mem.patchMemory(env, req, mc[1]);
  if (mc && m === 'DELETE') return mem.deleteMemory(env, mc[1]);
  if (p === '/history' && m === 'GET') return mem.getHistory(env, url);
  if (p === '/history' && m === 'DELETE') return mem.deleteAllHistory(env, url);
  if (p === '/history/turn' && m === 'POST') return mem.postTurn(env, req);
  if (p === '/history/turns' && m === 'GET') return mem.getTurnsSince(env, url);
  if (p === '/history/old' && m === 'GET') return arc.historyOld(env, url);
  if (p === '/history/purge' && m === 'POST') return arc.historyPurge(env, req);
  const hc = /^\/history\/([\w-]+)$/.exec(p);
  if (hc && m === 'GET') return mem.getConversation(env, hc[1]);
  if (hc && m === 'PATCH') return mem.patchConversation(env, req, hc[1]);
  if (hc && m === 'DELETE') return mem.deleteConversation(env, hc[1]);
  if (p === '/export/tables' && m === 'GET') return arc.exportTables(env);
  if (p === '/export' && m === 'GET') return arc.exportPage(env, url);
  if (p === '/restore' && m === 'POST') return arc.restore(env, req);
  // Phase 11: what Iris was asked for and cannot do yet (Control shows it).
  if (p === '/wanted' && m === 'GET') return getWanted(env);
  if (p === '/wanted' && m === 'POST') return postWanted(env, req);
  if (p === '/wanted' && m === 'DELETE') return deleteWanted(env, url);
  // Phase 9: Iris's AI lanes, the model table, evals, briefs.
  if (p === '/ai/chat' && m === 'POST') return ai.chat(env, req, ctx);
  // Iris on Claude, IC6: one step of Iris's tool loop on a free model while the PC is off.
  if (p === '/ai/agent' && m === 'POST') return aiAgent(env, req);
  if (p === '/ai/agent/limits' && (m === 'GET' || m === 'PUT')) return agentLimits(env, req);
  if (p === '/ai/gemini' && m === 'POST') return gem.gemini(env, req, ctx);
  if (p === '/ai/gemini/discover' && m === 'POST') return gem.discoverRoute(env);
  if (p === '/ai/hear' && m === 'POST') return hear(env, req);
  if (p === '/ai/models' && m === 'GET') return ai.getModels(env);
  if (p === '/ai/evals' && m === 'GET') return ai.getEvals(env, url);
  if (p === '/ai/evals' && m === 'POST') return ai.postEval(env, req);
  if (p === '/brief' && m === 'GET') return getBrief(env, url);
  // Phase 13: options, macro and earnings context (lib/context.js).
  if (p === '/options' && m === 'GET') return getOptions(env, url);
  if (p === '/macro' && m === 'GET') return getMacro(env);
  if (p === '/macro/dates' && m === 'GET') return getMacroDates(env);
  if (p === '/macro/want' && m === 'GET') return getMacroWant(env);
  if (p === '/macro' && m === 'POST') return postMacro(env, req);
  // Batch 31 TH2: fed funds futures, the VIX curve, put/call and futures positions, for two Market cards (context only).
  if (p === '/background' && m === 'GET') return background.getBackground(env);
  if (p === '/background/read' && m === 'POST') return json({ ok: true, ...(await background.tick(env, Date.now(), { force: true })) });   // what is due, now
  if (p === '/earnings' && m === 'GET') return getEarnings(env, url);
  // R7: the Analysis, Key Stats and Heat Map cards (lib/stock.js, Yahoo).
  if (p === '/summary/want' && m === 'GET') return getSummaryWant(env);
  if (p === '/summary' && m === 'POST') return postSummary(env, req);
  if (p === '/summary' && m === 'GET') return getSummary(env, url, ctx, later);
  if (p === '/heatmap' && m === 'GET') return getHeatmap(env, url, ctx, later);
  if (p === '/earnings/want' && m === 'GET') return getEarningsWant(env, url);
  if (p === '/earnings/days' && m === 'POST') return postEarningsDays(env, req);
  if (p === '/brief' && m === 'POST') return postBrief(env, req);
  const bt = /^\/backtests\/([\w-]+)$/.exec(p);
  if (bt && m === 'GET') return getBacktest(env, bt[1]);
  throw fail(404, 'no such route');
}

/* ── /alerts/… (Phase 14, lib/alerts.js) ───────────────────────────────── */
function alertsRoute(req, env, url, p, m) {
  if (p === '/alerts' && m === 'GET') return alerts.getAlerts(env, url);
  if (p === '/alerts' && m === 'POST') return alerts.putAlert(env, req);
  if (p === '/alerts' && m === 'DELETE') return alerts.deleteAlert(env, url);
  if (p === '/alerts/order' && m === 'POST') return alerts.orderAlerts(env, req);
  if (p === '/alerts/fires' && m === 'GET') return alerts.getFires(env, url);
  if (p === '/alerts/seen' && m === 'POST') return alerts.seenFires(env, req);
  if (p === '/alerts/clear' && m === 'POST') return alerts.clearFires(env, req);   // C3: the center's Clear
  if (p === '/alerts/config' && m === 'GET') return alerts.getConfig(env);
  if (p === '/alerts/config' && m === 'PUT') return alerts.putConfig(env, req);
  if (p === '/alerts/catalysts' && m === 'PUT') return alerts.putCatalysts(env, req);
  if (p === '/alerts/test' && m === 'POST') return alerts.testPush(env);
  if (p === '/alerts/test-all' && m === 'POST') {   // B10: every kind once; { only: [i, …] } sends just those again
    return req.json().catch(() => ({})).then((b) => alerts.testAll(env, Date.now(), { only: b && Array.isArray(b.only) ? b.only.slice(0, 11) : null }));
  }
  if (p === '/alerts/check' && m === 'POST') return alerts.checkRoute(env, url);
  if (p === '/alerts/halts-check' && m === 'POST') return halts.watch(env, Date.now()).then((r) => json({ ok: !r.error, ...r }));   // Batch 31: the cron's halt watch, on demand
  if (p === '/alerts/orders-check' && m === 'POST') return orderWatch.watch(env, Date.now()).then((r) => json({ ok: true, ...r }));   // T7: the cron's order watch, on demand
  throw fail(404, 'no such route');
}

/* ── /snapshot, /watchlist ──────────────────────────────────────────────── */
// Minutes after New York midnight each slot is due (A1-Priv TradeHub/core/slots.js SLOTS): since 2026-12-08 a build
// every half hour of the session, 10:00 (open30) to 3:30 (12:30 keeps its old name, midday).
export const SLOT_MIN = { premarket: 510, open30: 600, h1030: 630, h1100: 660, h1130: 690, h1200: 720, midday: 750,
  h1300: 780, h1330: 810, h1400: 840, h1430: 870, h1500: 900, h1530: 930, close: 970, nightly: 1230 };
export const SLOT_NAMES = Object.keys(SLOT_MIN);
/** The session's half-hour builds: worth having only on their own day, so a past day's are deleted (putSnapshot). */
export const INTRADAY_SLOTS = SLOT_NAMES.filter((s) => SLOT_MIN[s] >= 600 && SLOT_MIN[s] < 960);
/** A slot's name for people: 'pre-market', '10:30 AM ET', 'close', 'nightly'. */
export function slotText(slot) {
  if (slot === 'premarket') return 'pre-market';
  if (!INTRADAY_SLOTS.includes(slot)) return slot;
  const m = SLOT_MIN[slot], h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} ET`;
}
export const CLAIM_MS = 10 * 60_000;   // how long a device's claim to build a slot holds
/** When `slot` of New York day `day` is due (ms). */
export const slotDue = (day, slot) => nyMidnight(day) + SLOT_MIN[slot] * 60_000;
export const SNAPSHOT_MAX = 300_000;   // bytes of JSON one snapshot may be
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The watchlist the page last sent (meta row `watchlist`), or null. */
async function readWatchlist(env) {
  const row = await env.DB.prepare("SELECT v, at FROM meta WHERE k = 'watchlist'").first();
  if (!row) return null;
  try { const a = JSON.parse(row.v); return Array.isArray(a) ? { symbols: a, at: row.at } : null; } catch (e) { return null; }
}
/** GET /snapshot?day=YYYY-MM-DD[&slot=]: the newest snapshot of that New York
 *  day or any day before it (so a morning with no build yet still shows last
 *  night's); with slot=, exactly that one or null. No day = the newest of all. */
async function getSnapshot(env, url) {
  const day = url.searchParams.get('day') || '', slot = url.searchParams.get('slot') || '';
  if (day && !DAY_RE.test(day)) throw fail(400, 'day must be YYYY-MM-DD');
  if (slot && !SLOT_NAMES.includes(slot)) throw fail(400, 'slot must be one of ' + SLOT_NAMES.join(' '));
  if (slot && !day) throw fail(400, 'slot= needs day=');
  const row = slot ? await env.DB.prepare('SELECT * FROM snapshots WHERE day = ? AND slot = ?').bind(day, slot).first()
    : day ? await env.DB.prepare('SELECT * FROM snapshots WHERE day <= ? ORDER BY due DESC LIMIT 1').bind(day).first()
      : await env.DB.prepare('SELECT * FROM snapshots ORDER BY due DESC LIMIT 1').first();
  let snapshot = null;
  if (row) { try { snapshot = JSON.parse(row.body); } catch (e) {} }
  // The followed lists and Helios's pick in one read (the runner's dossier trades the pick: lib/cortex-list.js).
  const metas = (await env.DB.prepare("SELECT k, v, at FROM meta WHERE k IN ('watchlist', 'cortex-list')").all()).results || [];
  const wlRow = metas.find((x) => x.k === 'watchlist'), pick = parsePick(metas.find((x) => x.k === 'cortex-list'));
  let wl = null;
  if (wlRow) { try { const a = JSON.parse(wlRow.v); if (Array.isArray(a)) wl = { symbols: a, at: wlRow.at }; } catch (e) {} }
  return json({ ok: true, snapshot, watchlist: wl ? wl.symbols : null, watchlistAt: wl ? wl.at : null,
    cortexWatchlist: pick ? pick.symbols : null, cortexList: pick ? { id: pick.id, name: pick.name, at: pick.at } : null });
}
/** POST /snapshot { snapshot }: keep it under its (day, slot). One write. When
 *  its regime label differs from the snapshot before it, the regime alerts are
 *  raised after the answer (one more read, of that snapshot). */
async function putSnapshot(env, req, ctx) {
  let text;
  try { text = await req.text(); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  if (text.length > SNAPSHOT_MAX + 100) throw fail(413, 'a snapshot may be at most ' + SNAPSHOT_MAX + ' bytes');
  let body;
  try { body = JSON.parse(text); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  const s = body && body.snapshot;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail(400, 'snapshot is needed');
  if (!DAY_RE.test(s.day || '')) throw fail(400, 'snapshot.day must be YYYY-MM-DD');
  if (!SLOT_NAMES.includes(s.slot)) throw fail(400, 'snapshot.slot must be one of ' + SLOT_NAMES.join(' '));
  if (!Number.isFinite(s.at) || !s.rows || typeof s.rows !== 'object' || !s.regime) throw fail(400, 'snapshot needs at, rows and regime');
  const now = Date.now();
  // `due` orders the snapshots, so it is worked out here, never taken from the sender.
  s.due = slotDue(s.day, s.slot);
  if (s.due > now + 60_000) throw fail(400, 'that slot is not due yet');
  const out = JSON.stringify(s);
  if (out.length > SNAPSHOT_MAX) throw fail(413, 'a snapshot may be at most ' + SNAPSHOT_MAX + ' bytes');
  const label = regimeLabel(s.regime);
  let before = null;
  if (label) { try { before = await env.DB.prepare('SELECT day, slot, body FROM snapshots WHERE due < ? ORDER BY due DESC LIMIT 1').bind(Math.round(s.due)).first(); } catch (e) {} }
  await env.DB.prepare('INSERT INTO snapshots (day, slot, due, at, by, body) VALUES (?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT (day, slot) DO UPDATE SET due = excluded.due, at = excluded.at, by = excluded.by, body = excluded.body')
    .bind(s.day, s.slot, Math.round(s.due), now, s.by === 'runner' ? 'runner' : 'page', out).run();
  // The day's first build (premarket, or the close when the runner missed it) deletes the past days' half-hour builds:
  // the premarket, close and nightly stay as the record. One statement a day, over a table of a few hundred rows.
  if (s.slot === 'premarket' || s.slot === 'close') {
    await env.DB.prepare(`DELETE FROM snapshots WHERE day < ? AND slot IN (${INTRADAY_SLOTS.map(() => '?').join(',')})`).bind(s.day, ...INTRADAY_SLOTS).run()
      .catch((e) => console.warn('snapshot cleanup:', e.message || e));
  }
  let was = null;
  if (before) { try { was = regimeLabel(JSON.parse(before.body).regime); } catch (e) {} }
  const when = slotText(s.slot), ring = async () => {
    if (was && was !== label) await alerts.raise(env, 'regime', [{ from: was, to: label, day: s.day, slot: s.slot, when }]);
    if (s.slot === 'close') await alerts.regimeAtClose(env, { day: s.day, label, when });
  };
  if (label && ((was && was !== label) || s.slot === 'close')) await later(ctx, ring().catch((e) => console.warn('regime alerts:', e.message || e)));
  return json({ ok: true, day: s.day, slot: s.slot });
}
/** A snapshot's regime label ('Risk-on', …), from its regime object or string. */
function regimeLabel(r) {
  const v = r && typeof r === 'object' ? (r.label || r.name) : r;
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : null;
}
/** POST /snapshot/claim { day, slot }: may the caller build this slot? Granted
 *  only while it is absent and nobody holds an active claim. One bounded lease per slot. */
async function claimSnapshot(env, req) {
  let body;
  try { body = await req.json(); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  const day = body && body.day, slot = body && body.slot;
  if (!DAY_RE.test(day || '') || !SLOT_NAMES.includes(slot)) throw fail(400, 'day and slot are needed');
  const now = Date.now();
  const row = await env.DB.prepare('INSERT INTO meta (k, v, at) SELECT ?, ?, ? '
    + 'WHERE NOT EXISTS (SELECT 1 FROM snapshots WHERE day = ? AND slot = ?) '
    + 'ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at '
    + 'WHERE meta.v < excluded.v OR (meta.v = excluded.v AND meta.at <= ?) RETURNING at')
    .bind('snapshot-lease:' + slot, day, now, day, slot, now - CLAIM_MS).first();
  return json({ ok: true, granted: !!row });
}
/** POST /watchlist { symbols }: what the runner should include (meta row `watchlist`). */
async function putWatchlist(env, req) {
  let body;
  try { body = await req.json(); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  if (!Array.isArray(body && body.symbols)) throw fail(400, 'symbols is needed');
  const syms = [...new Set(body.symbols.map((x) => String(x).toUpperCase().trim()))].filter((x) => /^\^?[A-Z0-9][A-Z0-9.\-=]{0,14}$/.test(x)).slice(0, 200);
  const now = Date.now(), list = JSON.stringify(syms);
  await env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at').bind('watchlist', list, now).run();
  // Drawings follow the watchlist: a symbol that left it is marked, one back
  // in it unmarked, and one gone for DRAWINGS_KEEP_MS deleted. Never fails the
  // watchlist itself (a database without the drawings table, say).
  const stmts = [
    env.DB.prepare('UPDATE drawings SET gone_at = ? WHERE gone_at IS NULL AND symbol NOT IN (SELECT value FROM json_each(?))').bind(now, list),
    env.DB.prepare('UPDATE drawings SET gone_at = NULL WHERE gone_at IS NOT NULL AND symbol IN (SELECT value FROM json_each(?))').bind(list),
    env.DB.prepare('DELETE FROM drawings WHERE gone_at IS NOT NULL AND gone_at < ?').bind(now - DRAWINGS_KEEP_MS),
  ];
  try { if (env.DB.batch) await env.DB.batch(stmts); else for (const st of stmts) await st.run(); }
  catch (e) { console.warn('drawings sweep:', e.message || e); }
  return json({ ok: true, symbols: syms });
}

/* ── /usage ─────────────────────────────────────────────────────────────── */
async function usage(env) {
  const d = day();
  const rows = (await env.DB.prepare('SELECT service, n FROM usage WHERE day = ? ORDER BY service').bind(d).all()).results || [];
  const health = (await env.DB.prepare('SELECT * FROM provider_health ORDER BY provider').all()).results || [];
  health.push(...await background.lastReads(env, health).catch(() => []));
  const [lat, more] = await Promise.all([readLatency(env), usageMore(env)]);
  for (const h of health) h.median_ms = median(lat[h.provider]);
  return json({
    ok: true, day: d, now: Date.now(),
    usage: rows.map((r) => ({ service: r.service, n: r.n, cap: CAPS[r.service.split(':')[0]] || null })),
    health,
    more,
    caps: CAPS,
    keys: { alpaca: alpaca.has(env), 'alpaca-boats': alpaca.has(env), 'alpaca-options': alpaca.has(env), public: publicCom.has(env), finnhub: finnhub.has(env), yahoo: true, fred: true, alfred: true, tiingo: tiingo.has(env), alphavantage: !!env.ALPHAVANTAGE_KEY, ...ai.keysSet(env), gemini: !!env.GEMINI_KEY, github: !!env.GH_DISPATCH_TOKEN },
  });
}

/* ── /paper/… (Phase 9C) ──────────────────────────────────────────────────── */
/** The latest price, for the paper size checks (the quote chain, as /quotes; unknown on a failure: the checks then refuse). */
const paperPrice = (env) => async (sym) => {
  if (!sym || !/^[A-Z][A-Z0-9.]{0,9}$/.test(sym)) return null;
  const now = Date.now(), L = await Ledger.load(env, now);
  try { const q = await getQuotes(L, env, [sym], now); return q.quotes[sym] ? q.quotes[sym].price : null; } catch (e) { return null; } finally { await L.flush().catch(() => {}); }
};
async function paperRoute(req, env, url, p, m) {
  if (p === '/paper/probe' && m === 'GET') return paper.probe(env);
  if (p === '/paper/account' && m === 'GET') return paper.account(env, undefined, await readBook(env, 'alpaca'));
  if (p === '/paper/positions' && m === 'GET') return paper.positions(env);
  if (p === '/paper/orders' && m === 'GET') return paper.orders(env, url);
  if (p === '/paper/activities' && m === 'GET') return paper.activities(env, url);
  if (p === '/paper/log' && m === 'GET') return paper.log(env, url);
  if (p === '/paper/orders' && m === 'POST') return paper.place(env, req, { priceOf: paperPrice(env), book: await readBook(env, 'alpaca') });
  if (p === '/paper/kill' && m === 'POST') return paper.kill(env, req);
  const o = /^\/paper\/orders\/([\w-]{1,64})$/.exec(p);
  if (o && m === 'PATCH') return paper.replace(env, req, o[1], { priceOf: paperPrice(env), book: await readBook(env, 'alpaca') });
  if (o && m === 'DELETE') return paper.cancel(env, o[1]);
  const dl = /^\/paper\/orders\/([\w-]{1,64})\/drop$/.exec(p);
  if (dl && m === 'POST') return paper.dropLeg(env, req, dl[1]);
  const ps = /^\/paper\/positions\/([A-Z][A-Z0-9.]{0,9})$/.exec(p);
  if (ps && m === 'DELETE') return paper.closePosition(env, ps[1]);
  throw fail(404, 'no such route');
}

export const BROKERS = ['alpaca', 'webull'];
/** /trade/:broker/… (Batch 4 T1). Paper only: a request for live trading is refused here, before any broker code runs. */
async function tradeRoute(req, env, url, p, m) {
  if (url.searchParams.get('mode') === 'live' || req.headers.get('x-trade-mode') === 'live') throw fail(400, 'live trading is not built: TradeHub trades paper only (Batch 4 §1)');
  if (p === '/trade/brokers' && m === 'GET') return json({ ok: true, mode: 'paper', brokers: BROKERS.map((b) => ({ id: b, ready: b === 'alpaca' ? alpaca.has(env) : !!(env.WEBULL_PAPER_KEY && env.WEBULL_PAPER_SECRET) })) });
  const mm = /^\/trade\/(\w+)(\/.*)?$/.exec(p);
  if (!mm || !BROKERS.includes(mm[1])) throw fail(404, 'no such broker (alpaca or webull)');
  const rest = mm[2] || '/';
  // T5: the book (TradeHub's capital over the broker's balance); its reset flattens that broker only.
  if (rest === '/book' || rest === '/book/reset') return bookRoute(env, req, mm[1], rest, m, mm[1] === 'alpaca'
    ? { rawAccount: () => paper.rawAccount(env), flatten: () => paper.flatten(env) }
    : { rawAccount: () => webull.rawAccount(env, url), flatten: () => webull.flatten(env, url) });
  if (mm[1] === 'alpaca') return paperRoute(req, env, url, '/paper' + rest, m);
  if (rest === '/account' && m === 'GET') return webull.account(env, url, undefined, await readBook(env, 'webull'));
  if (rest === '/positions' && m === 'GET') return webull.positions(env, url);
  if (rest === '/orders' && m === 'GET') return webull.orders(env, url);
  if (rest === '/activities' && m === 'GET') return webull.activities(env, url);
  if (rest === '/log' && m === 'GET') {
    const n = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200));
    let rows = [];
    try { rows = (await env.DB.prepare("SELECT * FROM paper_orders WHERE broker = 'webull' ORDER BY at DESC LIMIT ?").bind(n).all()).results || []; }
    catch (e) { if (!/no such column|has no column/i.test(String(e.message))) throw e; }
    return json({ ok: true, orders: rows.map((r) => ({ ...r, body: JSON.parse(r.body || 'null') })) });
  }
  if (rest === '/orders' && m === 'POST') return webull.place(env, req, url, { priceOf: paperPrice(env), book: await readBook(env, 'webull') });
  if (rest === '/kill' && m === 'POST') return webull.kill(env, req, url);
  const o = /^\/orders\/([A-Za-z0-9]{1,32})$/.exec(rest);
  if (o && m === 'PATCH') return webull.replace(env, req, url, o[1], { priceOf: paperPrice(env), book: await readBook(env, 'webull') });
  if (o && m === 'DELETE') return webull.cancel(env, url, o[1]);
  const dl = /^\/orders\/([A-Za-z0-9]{1,32})\/drop$/.exec(rest);
  if (dl && m === 'POST') return webull.dropLeg(env, req, url, dl[1]);
  const ps = /^\/positions\/([A-Z][A-Z0-9.]{0,9})$/.exec(rest);
  if (ps && m === 'DELETE') return webull.closePosition(env, url, ps[1]);
  throw fail(404, 'no such route for webull (strategy runs are Alpaca-only until N3)');
}

/* ── /quotes ────────────────────────────────────────────────────────────── */
async function quotes(env, url, ctx) {
  const syms = parseSymbols(url.searchParams.get('symbols'));
  if (!syms.length) throw fail(400, 'symbols= is needed');
  const now = Date.now();
  const ttl = syms.every(isYield) ? 300 : syms.every(isTracker) ? 60 : marketHours(now) ? 2 : 60;
  const key = 'https://quant-api.cache/quotes?v=3&s=' + [...syms].sort().join(',');
  const hit = await cacheGet(key);
  if (hit) return hit;
  const L = await Ledger.load(env, now);
  let out;
  try { out = await getQuotes(L, env, syms, now); }
  finally { await later(ctx, L.flush(ctx)); }
  if (!Object.keys(out.quotes).length) throw fail(503, 'no provider answered', { tried: out.tried, missing: out.missing });
  const r = json({ ok: true, quotes: out.quotes, asOf: now, missing: out.missing, tried: out.tried }, 200, { 'cache-control': 'public, max-age=' + ttl });
  await later(ctx, cachePut(key, r.clone()));
  return r;
}

/* ── /bars ──────────────────────────────────────────────────────────────── */
/** A time from the query: ms since 1970, or YYYY-MM-DD (UTC). */
function when(v, d) {
  if (v == null || v === '') return d;
  if (/^\d+$/.test(v)) return Number(v);
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw fail(400, 'not a time: ' + v);
  return t;
}
async function bars(env, url, ctx) {
  const q = url.searchParams;
  const symbol = parseSymbols(q.get('symbol'))[0];
  const tf = q.get('tf') || '1d';
  if (!symbol) throw fail(400, 'symbol= is needed');
  if (!TFS.includes(tf)) throw fail(400, 'tf must be one of ' + TFS.join(' '));
  const now = Date.now();
  const to = Math.min(when(q.get('to'), now), now);
  const from = Math.max(0, when(q.get('from'), to - (INTRADAY.has(tf) ? 5 * DAY : 365 * DAY)));
  if (from > to) throw fail(400, 'from is after to');
  if (MAX_SPAN[tf] && to - from > MAX_SPAN[tf]) throw fail(400, `at most ${Math.round(MAX_SPAN[tf] / DAY)} days of ${tf} bars a request`);
  const adj = q.get('adj') !== '0';
  const night = q.get('night') === '1' && INTRADAY.has(tf);
  const edge = q.get('edge') !== '0';   // edge=0: no Yahoo patch of the newest IEX bars (lib/data.js getBars)
  // A range that ends before this New York month began never changes again,
  // raw. Split-adjusted history changes the day a split happens, so it is
  // kept for a day only.
  const closed = to < nyMonthStart(now) && !(isYield(symbol) && to >= now - 7 * DAY);
  const key = `https://quant-api.cache/bars?v=4&s=${symbol}&tf=${tf}&from=${from}&to=${to}&adj=${adj ? 1 : 0}`;
  const cacheKey = night ? key + '&night=1' : key;
  if (closed) { const hit = await cacheGet(cacheKey); if (hit) return hit; }
  const L = await Ledger.load(env, now);
  // Batch 11 E2: the PC's reads (lane=cortex) stop at CORTEX_SHARE of Alpaca's day, so the charts always have the rest.
  if (q.get('lane') === 'cortex' && cortexLaneFull(L)) throw fail(429, 'the Helios lane is spent for today; the rest is kept for the charts');
  let out;
  try { out = await getBars(L, env, symbol, tf, from, to, adj, now, { night, edge }); }
  finally { await later(ctx, L.flush(ctx)); }
  if (!out) throw fail(503, 'no provider answered', { tried: [] });
  out.known = await noteHistory(env, symbol, tf, out, now);
  // Days where Yahoo's old history and Tiingo disagree go to the data doctor's log.
  if (out.check && out.check.mismatches && out.check.mismatches.length) await later(ctx, logMismatches(env, symbol, out.check.mismatches, now));
  const cc = !(closed && out.complete) ? 'public, max-age=' + (marketHours(now) ? 15 : 300)
    : adj ? 'public, max-age=86400' : 'public, max-age=31536000, immutable';
  const r = json({ ok: true, ...out }, 200, { 'cache-control': cc });
  if (closed && out.complete) await later(ctx, cachePut(cacheKey, r.clone()));
  return r;
}
async function widgetRowsRoute(env, url, ctx) {
  const symbols = parseSymbols(url.searchParams.get('symbols')).slice(0, WIDGET_MAX);
  if (!symbols.length) throw fail(400, 'symbols= is needed');
  const key = 'https://quant-api.cache/widget-rows?v=1&s=' + encodeURIComponent(symbols.join(','));
  const hit = await cacheGet(key);
  if (hit) return hit;
  const now = Date.now(), L = await Ledger.load(env, now);
  let out;
  try {
    if (!L.spend('widget-rows', 1)) throw fail(429, 'the widget has had its builds for today');
    out = await widgetRows(L, env, symbols.join(','), now);
  } finally { await later(ctx, L.flush(ctx)); }
  if (!out.rows.length) throw fail(503, 'no provider answered');
  const r = json(out, 200, { 'cache-control': 'public, max-age=' + WIDGET_TTL });
  await later(ctx, cachePut(key, r.clone()));
  return r;
}
/* ── /bars/many (Batch 11 E2) ─────────────────────────────────────────────
 * The PC's top-ups: intraday bars of up to MANY_MAX stocks since `from` (at most MANY_DAYS back), from Alpaca's
 * multi-symbol bars (a page or two for all of them, where /bars spends two calls a stock). No split re-basing here:
 * the PC's weekly full refresh reads /bars, and its bar audit quarantines an unadjusted split. Never cached. */
export const MANY_MAX = 40, MANY_DAYS = 7;
/** The share of Alpaca's daily cap Helios (lane=cortex) may spend; the rest is kept for the charts and alerts. */
export const CORTEX_SHARE = 0.7;
export const cortexLaneFull = (L) => (L.used.alpaca || 0) >= Math.floor(CAPS.alpaca * CORTEX_SHARE);
async function barsMany(env, url, ctx) {
  const q = url.searchParams;
  const symbols = parseSymbols(q.get('symbols')).filter((s) => alpaca.canQuote(s));
  const tf = q.get('tf') || '5m';
  if (!symbols.length) throw fail(400, 'symbols= is needed (stocks only)');
  if (symbols.length > MANY_MAX) throw fail(400, `at most ${MANY_MAX} symbols`);
  if (!['1m', '5m', '15m', '30m', '1h'].includes(tf)) throw fail(400, 'tf must be 1m 5m 15m 30m 1h');
  const now = Date.now(), from = when(q.get('from'), now - DAY);
  if (!(from < now) || now - from > MANY_DAYS * DAY) throw fail(400, `from must be within the last ${MANY_DAYS} days`);
  if (!alpaca.has(env)) throw fail(503, 'no Alpaca key');
  const L = await Ledger.load(env, now);
  try {
    if (q.get('lane') === 'cortex' && cortexLaneFull(L)) throw fail(429, 'the Helios lane is spent for today; the rest is kept for the charts');
    const why = L.blocked('alpaca');
    if (why) throw fail(503, 'Alpaca ' + why);
    let out;
    try { out = await alpaca.barsMany(L, env, symbols, tf, from, now, q.get('adj') !== '0', now); }
    catch (e) { if (e && e.status) throw e; throw fail(503, 'Alpaca: ' + (e.message || e)); }
    return json({ ok: true, tf, from, to: now, bars: out.bars, complete: !out.clipped, provider: 'alpaca' }, 200, { 'cache-control': 'no-store' });
  } finally { await later(ctx, L.flush(ctx)); }
}

/** bars_meta: widen what is known of this symbol's history; one read, and a write only when it reaches further back or a
 *  day further on. The newest bar alone moved the row on every read of a live chart (1,300 writes a weekday, 2026-12-26);
 *  the answer still carries the newest bar served. */
async function noteHistory(env, symbol, tf, out, now) {
  const row = await env.DB.prepare('SELECT first_t, last_t FROM bars_meta WHERE symbol = ? AND tf = ?').bind(symbol, tf).first();
  if (!out.bars.length) return row || null;
  const first = out.bars[0].t, last = out.bars[out.bars.length - 1].t;
  const next = { first_t: row && row.first_t != null ? Math.min(row.first_t, first) : first, last_t: row && row.last_t != null ? Math.max(row.last_t, last) : last };
  if (!row || row.last_t == null || next.first_t !== row.first_t || next.last_t - row.last_t >= DAY) {
    await env.DB.prepare('INSERT INTO bars_meta (symbol, tf, first_t, last_t, provider, at) VALUES (?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT (symbol, tf) DO UPDATE SET first_t = excluded.first_t, last_t = excluded.last_t, provider = excluded.provider, at = excluded.at')
      .bind(symbol, tf, next.first_t, next.last_t, out.provider, now).run();
  }
  return next;
}

/** The history check's disagreements → corrections rows (kind 'bars'), one batch. */
async function logMismatches(env, symbol, list, now) {
  const pctx = (x) => (x * 100).toFixed(2) + '%';
  const stmts = list.map((m) => env.DB.prepare('INSERT INTO corrections (at, kind, symbol, field, old_v, new_v, source, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(now, 'bars', symbol, 'daily return ' + new Date(m.t + 12 * 3600_000).toISOString().slice(0, 10), pctx(m.yahoo), pctx(m.tiingo), 'tiingo', 'Yahoo history vs Tiingo: kept Yahoo, flagged'));
  try { if (env.DB.batch) await env.DB.batch(stmts); else for (const st of stmts) await st.run(); } catch (e) { console.warn('history check log:', e.message || e); }
}

/* ── /corrections ───────────────────────────────────────────────────────── */
async function addCorrections(env, req) {
  let body;
  try { body = await req.json(); } catch (e) { throw fail(400, 'a JSON body is needed'); }
  const items = Array.isArray(body && body.items) ? body.items : [];
  if (!items.length) throw fail(400, 'items is empty');
  if (items.length > 50) throw fail(400, 'at most 50 items a call');
  const s = (v, n) => (v == null ? null : String(v).slice(0, n));
  const now = Date.now();
  const stmts = items.map((it) => env.DB.prepare('INSERT INTO corrections (at, kind, symbol, field, old_v, new_v, source, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(Number.isFinite(it.at) ? it.at : now, s(it.kind, 20) || 'quote', s(it.symbol, 16), s(it.field, 40), s(it.old_v, 80), s(it.new_v, 80), s(it.source, 40), s(it.note, 200)));
  if (env.DB.batch) await env.DB.batch(stmts); else for (const st of stmts) await st.run();
  return json({ ok: true, added: items.length });
}

/* ── who may call ───────────────────────────────────────────────────────── */
export async function sha256Hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function auth(req, env) {
  const allowed = String(env.ALLOWED_KEYS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) throw fail(503, 'this worker has no allowed keys set');
  const key = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!/^orca_sk_[\w-]{8,}$/.test(key)) throw fail(401, 'an Orca key is needed');
  const h = await sha256Hex(key);
  // Compare against every allowed hash without stopping early.
  let ok = 0;
  for (const a of allowed) ok |= same(h, a) ? 1 : 0;
  if (!ok) throw fail(403, 'this key may not use quant-api');
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ── small helpers ──────────────────────────────────────────────────────── */
// The edge cache (absent outside Cloudflare, e.g. in the tests).
const edge = () => (typeof caches !== 'undefined' && caches.default) || null;
async function cacheGet(key) { const c = edge(); return c ? (await c.match(key)) || null : null; }
async function cachePut(key, r) { const c = edge(); if (c) await c.put(key, r); }
/** Run `p` after the answer when the runtime allows it, else wait for it. */
async function later(ctx, p) { if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p; }
function corsHeaders(req) {
  const o = req.headers.get('origin') || '';
  if (!ORIGINS.some((re) => re.test(o))) return { vary: 'Origin' };
  return {
    'access-control-allow-origin': o,
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

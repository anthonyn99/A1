// Helios's bot worker (A1-Priv docs/TradeHub/quant-trading.md §N4), account 3.
// N0 (docs/TradeHub/quant/n4-00.md): the probes. N3 (n4-03.md): the strategist's lab and
// strategies (lib/lab.js). N4 adds the trading cron, portfolio risk checks and journal (shadow mode retired 2026-12-03).
//   /settings, /state, /today, /brief/:date                     lib/state.js (Tony’s key)
// N5 (n4-05.md): /lifecycle, /lifecycle/fires, /lifecycle/replay, /strategies/stage           lib/lifecycle.js
// N8 (n4-08.md): GET /briefs (history), the brief written by the cron                          lib/brief.js
// 2026-12-03: /knowledge, /content/studied (lessons from Tony's TradeHub Content)              lib/knowledge.js
// 2026-12-05: GET /watchlist (what every strategy trades: Tony's current watchlist)             lib/watchlist.js
// 2026-12-07 (Batch 5 D3): GET /desk, POST /desk/batch, GET /brain                lib/desk.js; POST /desk/idea, GET /desk/ideas, POST /desk/idea/set  lib/tony-ideas.js
// 2026-12-08 (Batch 7 F3): POST /desk/handoff (a Scout's idea for another desk's Scout)        lib/desk.js
// 2026-12-08 (Batch 7 F7): GET /host, POST /host/beat|lease|cutover (PC + Oracle VM)          lib/hosts.js
//   GET /reports, POST /reports (Orca's catalyst debriefs, kept two years)                     lib/reports.js
//   GET /overlap, PUT /overlap (how alike the watchlist's stocks move, one table a session)   lib/overlap.js
//   GET /magi, POST /magi (MAGI's standing answers, mirrored by the PC for the VM)            lib/knowledge.js
//   GET /sources, POST /sources (Batch 11 E7: the internet sources the PC reads for ideas)      lib/knowledge.js
// 2026-12-08 (Batch 7 F8): POST /trader/intent, GET /trader/live (the Live Desk's Day/Scalp rows + decisions) lib/live-intent.js
// 2026-12-05 evening: GET /shadow, POST /shadow/days (shadow records, uncapped, with open positions) lib/shadow.js;
// 2026-12-08: GET /shadow/list (what the PC shadows, SHADOW_CAP), POST /shadow/days takes a batch of changed records
//   Scanner lanes (GO / WATCH signals on paper, from quant-api's ledger)                        lib/scanner.js
//   GET /alerts/probe   a dry alert batch to quant-api (nothing pushed); the outbox runs after each tick  lib/outbox.js
//
//   GET /health                       { ok, phase }
//   /lab/runs, /strategies, /research/request, /research/claim   lib/lab.js (Tony's key)
//   GET /probe/cpu?n=40&keep=400&stage=full  one bot tick on synthetic 5-min bars (CPU is read from Cloudflare's analytics)
//   GET /probe/d1                     the quantbot database answers
//   GET /probe/alpaca?symbols=A,B     the bot's Alpaca paper account: account, clock, calendar, IEX 5-min bars, shortable
// Auth: Authorization: Bearer <Tony's Orca key>; the worker holds only its SHA-256 (secret ALLOWED_KEYS, as
// quant-api). The probes also take PROBE_KEY (N0's session key).
import { getReports, postReports } from './lib/reports.js';
import { getOverlap, putOverlap } from './lib/overlap.js';
import { withDefaults } from './core/strategy.js';
import { getRuns, postRun, getStrategies, postStrategy, postRequest } from './lib/lab.js';
import { postIdea, getIdeas, setIdea, getRequest, claimRequest } from './lib/tony-ideas.js';
import { getSettings, putSettings, getState, getToday, getBrief } from './lib/state.js';
import { getAccount } from './lib/account.js';
import { putMarketContext } from './lib/context.js';
import { killBot, latchKill, recheckKill } from './lib/kill.js';
import { killLive } from './lib/live-guard.js';
import { postCloseTrade, postLevels, postLock, postNote } from './lib/by-hand.js';
import { LIVE_LABEL, liveBroker, liveConfigured, liveEnv } from './lib/live.js';
import { getLiveBook, getLiveToday, getLiveTrades, postDemote, postEnroll, postResume } from './lib/live-routes.js';
import { getLifecycle, getFires, postReplay, postStage, postSessions, getTrades } from './lib/lifecycle.js';
import { getBriefs } from './lib/brief.js';
import { getKnowledge, postKnowledge, reviveKnowledge, getStudied, postStudied, getMagi, postMagi, getSources, postSources } from './lib/knowledge.js';
import { getWatchlist } from './lib/watchlist.js';
import { getShadow, getShadowList, postShadowDays, getShadowTrades } from './lib/shadow.js';
import { flushOutbox, probeAlerts } from './lib/outbox.js';
import { getDesk, postBatch, getBrain, postHandoff } from './lib/desk.js';
import { getHosts, postBeat, postLease, postCutover } from './lib/hosts.js';
import { getRefresh, postRefresh, takeRefresh, doneRefresh } from './lib/fresh.js';
import { postForecasts, getForecasts } from './lib/forecasts.js';
import { postOutlook, getOutlook } from './lib/outlook.js';
import { getMarks } from './lib/scanner-marks.js';
import { postIntent, getLive } from './lib/live-intent.js';
import { getIssues, postHeal } from './lib/issues.js';
import { ALPACA_PAPER, ALPACA_DATA, paperBroker } from './lib/alpaca.js';
import { getBooks } from './lib/books.js';
import { buildContexts } from './core/simulate.js';
import { decide } from './core/pilot.js';

// Order code may call only these (quant-trading.md §1 rule 2); N0 calls only read paths.
export { ALPACA_PAPER, ALPACA_DATA };

const json = (body, status = 200) => new Response(JSON.stringify(body, null, 1), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export const PROBE_SPEC = {
  name: 'probe', horizon: 'day', timeframe: '5m', side: 'both', universe: { symbols: [] },
  entry: { all: [{ ind: 'close', op: '>', than: { ind: 'vwap' } }, { ind: 'rsi', args: [14], op: '<', than: 70 }, { ind: 'relVolume', args: [20], op: '>', than: 1.5 }, { ind: 'ema', args: [9], op: '>', than: { ind: 'ema', args: [20] } }] },
  exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }, { bars: 24 }] },
  sizing: { kind: 'fixedRisk', value: 1 }, maxPositions: 6,
};

/** Synthetic 5-min sessions: a seeded random walk per symbol, 78 bars a weekday (09:30-15:55 New York, EST), the
 *  last session on `lastOpen` (a Wednesday 14:30 UTC = 09:30 EST). */
export function synthBars(n, keep, lastOpen = Date.UTC(2026, 10, 25, 14, 30)) {
  const opens = [];
  for (let back = 0; opens.length * 78 < keep; back++) { const t = lastOpen - back * 86_400_000, wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) opens.push(t); }
  const out = {};
  for (let k = 0; k < n; k++) {
    let s = 7 + k, p = 50 + k * 9;
    const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const bars = [];
    for (let i = keep - 1; i >= 0; i--) {
      const day = Math.floor(i / 78), slot = 77 - (i % 78), t = opens[day] + slot * 300_000;
      const o = p, c = o * (1 + (rnd() - 0.5) * 0.004), h = Math.max(o, c) * (1 + rnd() * 0.001), l = Math.min(o, c) * (1 - rnd() * 0.001);
      bars.push({ t, o, h, l, c, v: Math.round(5000 + rnd() * 20000) });
      p = c;
    }
    out['S' + String(k).padStart(2, '0')] = bars;
  }
  return out;
}

// stage (each includes the ones before it, so CPU differences isolate a step):
//   synth   the synthetic bars only (the probe's own overhead)
//   body    + the bars as an Alpaca-shaped JSON body (still overhead: the real bot receives it)
//   parse   + JSON.parse of that body (what reading Alpaca's reply costs)
//   full    + buildContexts + decide (one bot tick)
//   engine  synth + buildContexts + decide, no JSON
export function tick({ n = 40, keep = 400, stage = 'full' } = {}) {
  let bars = synthBars(n, keep);
  if (stage === 'synth') return { n, keep, stage };
  if (stage !== 'engine') {
    const body = JSON.stringify({ bars: Object.fromEntries(Object.entries(bars).map(([s, b]) => [s, b.map((x) => ({ t: new Date(x.t).toISOString(), o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, n: 1200, vw: x.c }))])) });
    if (stage === 'body') return { n, keep, stage, bytes: body.length };
    const back = JSON.parse(body).bars; bars = Object.fromEntries(Object.entries(back).map(([s, b]) => [s, b.map((x) => ({ ...x, t: Date.parse(x.t) }))]));
    if (stage === 'parse') return { n, keep, stage, bytes: body.length };
  }
  const { spec } = withDefaults({ ...PROBE_SPEC }, { today: '2026-11-25' });
  const r = decide(spec, { contexts: buildContexts(spec, { bars, daily: {} }), capital: 5000, equity: 5000, at: Date.now() });
  return { n, keep, stage, orders: r.orders.length, notes: r.notes.length };
}

async function alpaca(env, base, p) {
  const t0 = Date.now();
  const r = await fetch(base + p, { headers: { 'APCA-API-KEY-ID': env.BOT_ALPACA_KEY, 'APCA-API-SECRET-KEY': env.BOT_ALPACA_SECRET } });
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
  return { status: r.status, ms: Date.now() - t0, bytes: text.length, body };
}

async function probeAlpaca(env, url) {
  if (!env.BOT_ALPACA_KEY || !env.BOT_ALPACA_SECRET) return json({ ok: false, error: 'BOT_ALPACA_KEY / BOT_ALPACA_SECRET are not set on quant-bot' }, 503);
  const syms = (url.searchParams.get('symbols') || 'SPY,QQQ,NVDA,AMD,TSLA').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9][A-Z0-9.\-]{0,9}$/.test(s)).slice(0, 40);
  if (!syms.length) return json({ ok: false, error: 'no valid symbols' }, 400);
  const today = new Date().toISOString().slice(0, 10), until = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  const [acct, clock, cal, bars] = await Promise.all([
    alpaca(env, ALPACA_PAPER, '/v2/account'), alpaca(env, ALPACA_PAPER, '/v2/clock'),
    alpaca(env, ALPACA_PAPER, `/v2/calendar?start=${today}&end=${until}`),
    alpaca(env, ALPACA_DATA, `/v2/stocks/bars?symbols=${encodeURIComponent(syms.join(','))}&timeframe=5Min&feed=iex&limit=10000&start=${encodeURIComponent(new Date(Date.now() - 3 * 86_400_000).toISOString())}`),
  ]);
  const assets = await Promise.all(syms.slice(0, 20).map((s) => alpaca(env, ALPACA_PAPER, '/v2/assets/' + encodeURIComponent(s))));
  const a = acct.body || {};
  return json({
    ok: acct.status === 200,
    account: { status: acct.status, ms: acct.ms, state: a.status, equity: a.equity, cash: a.cash, buying_power: a.buying_power, shorting_enabled: a.shorting_enabled, multiplier: a.multiplier, number_tail: String(a.account_number || '').slice(-4) },
    clock: { status: clock.status, ms: clock.ms, body: clock.body },
    calendar: { status: cal.status, ms: cal.ms, days: Array.isArray(cal.body) ? cal.body.map((d) => `${d.date} ${d.open}-${d.close}`) : cal.body },
    bars: { status: bars.status, ms: bars.ms, bytes: bars.bytes, next: bars.body && bars.body.next_page_token, perSymbol: bars.body && bars.body.bars ? Object.fromEntries(Object.entries(bars.body.bars).map(([s, b]) => [s, { n: b.length, last: b.length ? b[b.length - 1].t : null }])) : bars.body },
    assets: assets.map((x, i) => ({ sym: syms[i], status: x.status, shortable: x.body && x.body.shortable, easy_to_borrow: x.body && x.body.easy_to_borrow, fractionable: x.body && x.body.fractionable, tradable: x.body && x.body.tradable })),
  });
}

/** Batch 5 D2 (quant-desk.md): the 23-hour market, read-only. What Alpaca's clock says (v2 and v3), which symbols it
 *  marks overnight-tradable, and which free data feeds carry bars outside 04:00-20:00 New York. */
async function probeOvernight(env, url) {
  if (!env.BOT_ALPACA_KEY || !env.BOT_ALPACA_SECRET) return json({ ok: false, error: 'BOT_ALPACA_KEY / BOT_ALPACA_SECRET are not set on quant-bot' }, 503);
  const syms = (url.searchParams.get('symbols') || 'SPY,QQQ,SOXX,INTC,NVDA,AMD').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9][A-Z0-9.\-]{0,9}$/.test(s)).slice(0, 20);
  const hours = Math.min(96, Math.max(1, Number(url.searchParams.get('hours')) || 30));
  const start = encodeURIComponent(new Date(Date.now() - hours * 3_600_000).toISOString());
  const sym = encodeURIComponent(syms[0] || 'SPY');
  const feeds = ['iex', 'sip', 'boats', 'overnight'];
  const [c2, c3, ...rest] = await Promise.all([
    alpaca(env, ALPACA_PAPER, '/v2/clock'), alpaca(env, ALPACA_PAPER, '/v3/clock'),
    ...feeds.map((f) => alpaca(env, ALPACA_DATA, `/v2/stocks/bars?symbols=${sym}&timeframe=1Min&feed=${f}&limit=10000&start=${start}`)),
    ...syms.map((s) => alpaca(env, ALPACA_PAPER, '/v2/assets/' + encodeURIComponent(s))),
  ]);
  const barsBy = rest.slice(0, feeds.length), assets = rest.slice(feeds.length);
  // New York minute of each bar: overnight = 20:00-04:00 (Alpaca's overnight session; exchanges trade 21:00-04:00).
  const nyMin = (iso) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso)); const g = (t) => Number(p.find((x) => x.type === t).value); return g('hour') * 60 + g('minute'); };
  const summary = (r) => {
    const list = r.body && r.body.bars ? Object.values(r.body.bars)[0] || [] : null;
    if (!list) return { status: r.status, error: r.body && (r.body.message || r.body.error) || null };
    const night = list.filter((b) => { const m = nyMin(b.t); return m >= 20 * 60 || m < 4 * 60; });
    return { status: r.status, n: list.length, overnight: night.length, first: list[0] && list[0].t, last: list.length ? list[list.length - 1].t : null, lastNight: night.length ? night[night.length - 1].t : null };
  };
  return json({
    ok: c2.status === 200,
    at: new Date().toISOString(),
    clockV2: { status: c2.status, body: c2.body },
    clockV3: { status: c3.status, body: c3.body },
    bars: Object.fromEntries(feeds.map((f, i) => [f, summary(barsBy[i])])),
    assets: assets.map((x, i) => ({ sym: syms[i], status: x.status, tradable: x.body && x.body.tradable, overnight_tradable: x.body && x.body.overnight_tradable, overnight_halted: x.body && x.body.overnight_halted, shortable: x.body && x.body.shortable, attributes: x.body && x.body.attributes })),
  });
}

export async function sha256Hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
/** Tony's key? Compared by hash, every allowed hash checked (no early stop). */
export async function keyOk(req, env) {
  const allowed = String(env.ALLOWED_KEYS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const key = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!allowed.length || !/^orca_sk_[\w-]{8,}$/.test(key)) return false;
  const h = await sha256Hex(key);
  let ok = 0;
  for (const a of allowed) ok |= a.length === h.length && [...a].every((c, i) => c === h[i]) ? 1 : 0;
  return ok === 1;
}

/** N8: a kill or a finished research run can come outside the cron's hours: hand its alert over at once. */
async function alertNow(env, res) {
  // Also after a refused or partial kill (502: halted, something left open): its guard event is in the journal.
  try { await flushOutbox(env, Date.now()); } catch (e) { console.warn('Helios alerts:', e.message); }
  return res;
}

/** Batch 13: Helios's kill switch stops both books: paper, then Live (mock) when it is set up. Paper's answer comes back,
 *  with the live book's beside it. */
export async function killBoth(env, body, opts = {}) {
  if (body?.confirm !== true || !liveConfigured(env)) return killBot(env, body, opts).catch((e) => json({ ok: false, problems: [e.message || String(e)] }, 502));
  // Audit 2026-12-22 (finding 4): BOTH books are latched before either broker is waited on (a slow paper liquidation once
  // delayed the live latch), then both flatten side by side; each answer is reported on its own.
  const now = opts.now || Date.now();
  const latched = await Promise.allSettled([latchKill(env.DB, now), latchKill(env.LIVE_DB, now, LIVE_LABEL)]);
  const [pl, ll] = latched.map((r) => r.status === 'fulfilled');
  const [paperRes, live] = await Promise.all([
    killBot(env, body, { ...opts, now, latched: pl }).catch((e) => json({ ok: false, problems: [e.message || String(e)] }, 502)),
    killLive(env, body, { ...(opts.live || {}), now, latched: ll }).then((r) => r.json()).catch((e) => ({ ok: false, problems: [e.message] })),
  ]);
  const out = await paperRes.json().catch(() => ({}));
  return json({ ...out, live }, paperRes.status === 200 && live.ok ? 200 : 502);
}

/** Audit finding 4: Control's and Live (mock)'s safe recheck after a kill switch that has not finished: one book, read and
 *  (at most once every 5 minutes) close what has no working close; clears kill_pending when flat; never resumes. */
export async function postRecheck(env, book, body, { now = Date.now(), broker = null } = {}) {
  if (body?.confirm !== true) return json({ ok: false, error: 'Confirm first' }, 400);
  if (book === 'live') {
    if (!liveConfigured(env)) return json({ ok: false, error: LIVE_LABEL + ' is not set up' }, 409);
    if (!broker && env.EXECUTION) return json(await env.EXECUTION.getByName('live').liveRecheck());
    return json(await recheckKill(liveEnv(env), broker || liveBroker(env), now));
  }
  if (!broker && env.EXECUTION) return json(await env.EXECUTION.getByName('account').recheck());
  return json(await recheckKill(env, broker || paperBroker(env), now));
}

const ROUTES = {
  'POST /bot/kill': async (req, env) => alertNow(env, await killBoth(env, await req.json().catch(() => null))),
  'POST /live/kill': async (req, env) => alertNow(env, await killLive(env, await req.json().catch(() => null))),   // Batch 13: Live (mock) only
  'POST /bot/recheck': async (req, env) => alertNow(env, await postRecheck(env, 'paper', await req.json().catch(() => null))),   // audit 2026-12-22 finding 4
  'POST /live/recheck': async (req, env) => alertNow(env, await postRecheck(env, 'live', await req.json().catch(() => null))),
  'POST /trades/close': async (req, env) => alertNow(env, await postCloseTrade(env, await req.json().catch(() => null))),   // Tony's own hand on a position (lib/by-hand.js)
  'POST /trades/lock': async (req, env) => alertNow(env, await postLock(env, await req.json().catch(() => null))),   // lock in profit (lib/lock.js)
  'POST /trades/note': async (req, env) => postNote(env, await req.json().catch(() => null)),   // why he closed it
  'POST /trades/levels': async (req, env) => postLevels(env, await req.json().catch(() => null)),
  'GET /live': (req, env) => getLiveBook(env), 'GET /live/trades': (req, env, url) => getLiveTrades(env, url), 'GET /live/today': (req, env, url) => getLiveToday(req, env, url),
  'POST /live/enroll': async (req, env) => postEnroll(env, await req.json().catch(() => null)),   // lib/live-routes.js
  'POST /live/demote': async (req, env) => postDemote(env, await req.json().catch(() => null)), 'POST /live/resume': async (req, env) => postResume(env, await req.json().catch(() => null)),
  'PUT /market/context': async (req, env) => putMarketContext(env, await req.json().catch(() => null)),
  'GET /settings': (req, env, url) => getSettings(env, url), 'PUT /settings': async (req, env) => putSettings(env, await req.json().catch(() => null)),
  'GET /state': (req, env) => getState(env), 'GET /today': getToday,
  'GET /account': (req, env) => getAccount(req, env),
  'GET /lab/runs': (req, env, url) => getRuns(env, url), 'POST /lab/runs': async (req, env) => alertNow(env, await postRun(env, await req.json())),
  'GET /strategies': (req, env, url) => getStrategies(env, url), 'POST /strategies': async (req, env) => postStrategy(env, await req.json()),
  'GET /research/request': (req, env) => getRequest(env), 'POST /research/request': async (req, env) => postRequest(env, await req.json().catch(() => ({}))),
  'POST /research/claim': async (req, env) => claimRequest(env, await req.json()),
  'GET /lifecycle': (req, env) => getLifecycle(env), 'GET /books': (req, env, url) => getBooks(env, url, () => paperBroker(env)), 'GET /trades': (req, env, url) => getTrades(env, url), 'GET /lifecycle/fires': (req, env, url) => getFires(env, url),
  'POST /lifecycle/replay': async (req, env) => postReplay(env, await req.json().catch(() => null)),
  'POST /strategies/stage': async (req, env) => postStage(env, await req.json().catch(() => null)),
  'POST /strategies/sessions': async (req, env) => postSessions(env, await req.json().catch(() => null)),   // D9: Tony's Allow extended hours
  'GET /briefs': (req, env, url) => getBriefs(env, url),
  'GET /watchlist': (req, env) => getWatchlist(env),
  'GET /shadow': (req, env) => getShadow(env, req), 'GET /shadow/list': (req, env) => getShadowList(env), 'GET /shadow/trades': (req, env, url) => getShadowTrades(env, url), 'POST /shadow/days': async (req, env) => postShadowDays(env, await req.json().catch(() => null)),
  'GET /knowledge': (req, env) => getKnowledge(env), 'POST /knowledge': async (req, env) => postKnowledge(env, await req.json().catch(() => null)),
  'POST /knowledge/revive': async (req, env) => reviveKnowledge(env, await req.json().catch(() => null)),
  'GET /sources': (req, env) => getSources(env), 'POST /sources': async (req, env) => postSources(env, await req.json().catch(() => null)),   // Batch 11 E7
  'GET /content/studied': (req, env) => getStudied(env), 'POST /content/studied': async (req, env) => postStudied(env, await req.json().catch(() => null)),
  'GET /alerts/probe': (req, env) => probeAlerts(env),
  // Batch 5 D3: the Desk (agents, board, funnel, brain), lib/desk.js.
  'GET /desk': (req, env) => getDesk(req, env), 'POST /desk/batch': async (req, env) => postBatch(env, await req.json().catch(() => null)),
  'GET /brain': (req, env, url) => getBrain(env, url), 'POST /desk/idea': async (req, env) => postIdea(env, await req.json().catch(() => null)),
  'GET /desk/ideas': (req, env, url) => getIdeas(env, url), 'POST /desk/idea/set': async (req, env) => setIdea(env, await req.json().catch(() => null)),   // Batch 16 HR3
  'POST /desk/handoff': async (req, env) => postHandoff(env, await req.json().catch(() => null)),
  'GET /host': (req, env) => getHosts(env), 'POST /host/beat': async (req, env) => postBeat(env, await req.json().catch(() => null)),   // F7: PC + VM
  'POST /host/lease': async (req, env) => postLease(env, await req.json().catch(() => null)), 'POST /host/cutover': async (req, env) => postCutover(env, await req.json().catch(() => null)),
  'GET /refresh': (req, env) => getRefresh(env), 'POST /refresh': async (req, env) => postRefresh(env, await req.json().catch(() => null)),   // Batch 16 HR4: the one refresh broker
  'GET /scanner/marks': (req, env, url) => getMarks(env, url),   // Batch 16 HR7
  'GET /outlook': (req, env, url) => getOutlook(env, url), 'POST /outlook': async (req, env) => postOutlook(env, await req.json().catch(() => null)),   // Batch 16 HR6
  'GET /forecasts': (req, env, url) => getForecasts(env, url), 'POST /forecasts': async (req, env) => postForecasts(env, await req.json().catch(() => null)),   // Batch 16 HR5: Days like today and Streaks, graded
  'POST /refresh/take': async (req, env) => takeRefresh(env, await req.json().catch(() => null)), 'POST /refresh/done': async (req, env) => doneRefresh(env, await req.json().catch(() => null)),
  'GET /reports': (req, env, url) => getReports(env, url), 'POST /reports': async (req, env) => postReports(env, await req.json().catch(() => null)),   // Batch 22 HE2: Orca's debriefs, kept
  'GET /overlap': (req, env) => getOverlap(env), 'PUT /overlap': async (req, env) => putOverlap(env, await req.json().catch(() => null)),   // Batch 22 HE5: how alike the stocks move
  'GET /magi': (req, env) => getMagi(env), 'POST /magi': async (req, env) => postMagi(env, await req.json().catch(() => null)),   // F7: MAGI's answers for the VM
  'POST /trader/intent': async (req, env) => alertNow(env, await postIntent(env, await req.json().catch(() => null))),   // F8: the Live Desk's decisions
  'GET /trader/live': (req, env) => getLive(env),
  'GET /issues': (req, env, url) => getIssues(env, url),   // Batch 11 E3: the issues history (lib/issues.js)
  'POST /issues/heal': async (req, env) => postHeal(env, await req.json().catch(() => null)),   // self-healing: Orca's healer reports each issue's place
};

// N6: TradeHub's page calls quant-bot directly (Control ▸ Helios, N7's tab); the same origins as quant-api.
const ORIGINS = [/^https:\/\/a1-priv\.av1\.workers\.dev$/, /^https:\/\/anthonyn99\.github\.io$/, /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/];
export function corsHeaders(req) {
  const o = req.headers.get('origin') || '';
  if (!ORIGINS.some((re) => re.test(o))) return { vary: 'Origin' };
  return { 'access-control-allow-origin': o, 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, if-none-match',
    'access-control-expose-headers': 'etag', 'access-control-max-age': '86400', vary: 'Origin' };
}

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try { res = await handle(req, env); } catch (e) { res = json({ error: String(e && e.message || e) }, 500); }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};

async function handle(req, env) {
  {
    const url = new URL(req.url);
    if (url.pathname === '/health') return json({ ok: true, worker: 'quant-bot', phase: 'paper-direct' });
    const tony = await keyOk(req, env);
    const brief = req.method === 'GET' && /^\/brief\/([^\/]+)$/.exec(url.pathname);
    const route = (brief && ((_req, bindings) => getBrief(bindings, brief[1]))) || ROUTES[`${req.method} ${url.pathname}`];
    if (route) {
      if (!tony) return json({ error: 'unauthorized' }, 401);
      try { return await route(req, env, url); } catch (e) { return json({ error: String(e && e.message || e) }, 500); }
    }
    if (!tony && !(env.PROBE_KEY && req.headers.get('authorization') === 'Bearer ' + env.PROBE_KEY)) return json({ error: 'unauthorized' }, 401);
    if (req.method !== 'GET') return json({ error: 'read-only' }, 405);
    try {
      if (url.pathname === '/probe/cpu') {
        const n = Math.min(+url.searchParams.get('n') || 40, 80), keep = Math.min(+url.searchParams.get('keep') || 400, 2000);
        return json(tick({ n, keep, stage: url.searchParams.get('stage') || 'full' }));
      }
      if (url.pathname === '/probe/d1') { const r = await env.DB.prepare('select 1 as one').first(); return json({ ok: true, d1: r }); }
      if (url.pathname === '/probe/alpaca') return await probeAlpaca(env, url);
      if (url.pathname === '/probe/overnight') return await probeOvernight(env, url);
      return json({ error: 'not found' }, 404);
    } catch (e) { return json({ error: String(e && e.message || e) }, 500); }
  }
}

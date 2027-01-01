// Helios's quant-bot played in the page, for the D9 live tests (tradehub-cortex-tab, tradehub-cortex-devices):
// a running paper bot with moves, strategies, shadow records, briefs, the Desk, the brain and both journals.
//   const bot = fakeBot(); mock.handle = (req) => req.url.startsWith(BOT) ? bot.handle(req) : base(req)
// bot.calls lists every request ({ p, inm }); other fields record what the page sent (kills, stages, ideas, ...).
'use strict';
const { KEY, CLOCK } = require('./quant-mock.js');   // CLOCK: the test page's now, so the shadow trades land on its days
const { DEFAULTS } = require('../../workers3/quant-bot/lib/state.js');   // the bot's own settings (an ES module, read by require)
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';

function fakeBot() {
  const s = { calls: [], kills: 0 };
  // Keep the chart fixture on a session even when the browser suite runs on a weekend.
  const day = '2026-11-30', now = Date.parse(day + 'T16:30:00Z');
  const events = [
    { id: 3, ts: now - 600000, kind: 'exit', sym: 'AMD', side: 'long', qty: 6, price: 167.7, strategy: 'semis-orb', version: 1, why: 'Target hit (2R). Alpaca accepted the exit.', thesis: 'Semis lead in risk-on' },
    { id: 2, ts: now - 1800000, kind: 'shadow', sym: 'MSFT', side: 'long', qty: 2, price: 410, strategy: 'quality', version: 1, why: 'Close above the 50-day at $410.00, stop $401.80, target $426.40.', thesis: null },
    { id: 1, ts: now - 3600000, kind: 'entry', sym: 'AMD', side: 'long', qty: 6, price: 162.4, strategy: 'semis-orb', version: 1, why: 'opening range high 162.10 on 2.10× volume at $162.40, stop $159.75, target $167.70.', thesis: 'Semis lead in risk-on' },
  ];
  const life = { ok: true, strategies: [
    { id: 'semis-orb', version: 1, name: 'Semis opening-range breakout', stage: 'active', sessions: ['regular', 'overnight'], approvedSessions: [], style: 'day', side: 'long', timeframe: '5m', symbols: ['AMD', 'NVDA'], trades: 14, winRate: 0.64, pf: 1.8, pnl: 212.4, open: 1, lockedIn: 27.16, expectancyR: 0.4, backtest: { trades: 87, winRate: 0.58, pf: 1.5, expectancyR: 0.33 }, replay: { signals: 20, matched: 19 }, conviction: 0.62, why: 'Kept after its trial', setups: ['orb'] },
    { id: 'quality', version: 1, name: 'Quality leaders, trend', stage: 'shadow', style: 'swing', side: 'long', timeframe: '1d', symbols: ['MSFT'], trades: 0, winRate: null, pf: null, pnl: 0, expectancyR: null, backtest: { trades: 40, winRate: 0.55, pf: 1.3, expectancyR: 0.2 }, replay: { signals: 0, matched: 0 }, conviction: 0, why: 'Admitted to shadow', setups: [], shadow: { days: 2, trades: 3, winRate: 2 / 3, pf: 2.5, pnl: 7.5, ready: false, progress: 0.15, need: 'needs 17 more closed trades', paperBlock: 'it buys at the close' } },
    // 2026-12-05 evening: a stopped strategy is inactive (never deleted), with Reactivate
    { id: 'gap-go', version: 2, name: 'Gap and go', stage: 'killed', inactive: true, canReactivate: true, source: 'content', style: 'day', side: 'long', timeframe: '5m', symbols: ['AMD'], trades: 15, winRate: 0.07, pf: 0.2, pnl: -48.5, since: now - 86400000, backtest: { trades: 61, winRate: 0.44, pf: 1.3, expectancyR: 0.2 }, replay: { signals: 0, matched: 0 }, conviction: 0, why: 'Stopped: win rate 6.7% over 15 trades; even its 90% upper bound 27.0% is under 34%', setups: [] },
    // F10 Strategies: a paper scalp strategy with no trades yet (its desk group says it once)
    { id: 'vwap-scalp', version: 1, name: 'VWAP reclaim scalp', stage: 'paper', style: 'scalp', side: 'both', timeframe: '2m', symbols: ['TSLA'], trades: 0, winRate: null, pf: null, pnl: 0, expectancyR: null, backtest: { trades: 120, winRate: 0.52, pf: 1.2, expectancyR: 0.1 }, replay: { signals: 0, matched: 0 }, conviction: 0, why: 'Earned paper', setups: [], readiness: { score: 12, ready: false, items: [] } },
  ], slots: { day: 4, swing: 4, invest: 3, scalp: 3 }, book: { trades: 30, closed: 163.9, open: 1, lockedIn: 27.16 },
    setups: [], review: null };
  // 2026-12-05 night: uncapped records with open positions marked live, recent closed trades, and an uncapped twin of a paper trial
  const shadow = { ok: true, strategies: [{ id: 'quality', version: 1, name: 'Quality leaders, trend', stage: 'shadow', twin: false, since: now - 3 * 86400000, thesis: 'Buy the close, sell the open', timeframe: '1d', entryAt: 'close', exitAtOpen: true,
    asOf: now - 120000, live: true, backtest: { trades: 40956, winRate: 0.502, pf: 1.058 },
    summary: { days: 2, upDays: 1, trades: 3, wins: 2, winRate: 2 / 3, pf: 2.5, pnl: 7.5, drawdown: 5, open: 2, openPnl: 12.4, total: 19.9 },
    open: [{ symbol: 'AMD', side: 'long', shares: 9, entry: 105, entryT: now - 86400000, mark: 106.2, markT: now - 120000, pnl: 10.8, ret: 0.0114, stop: null, target: null },
      { symbol: 'NVDA', side: 'long', shares: 5, entry: 182, entryT: now - 86400000, mark: 182.32, markT: now - 120000, pnl: 1.6, ret: 0.0018, stop: 175, target: 195 }],
    recent: [{ symbol: 'MU', side: 'long', shares: 20, entry: 50, exit: 49.75, pnl: -5, ret: -0.005, reason: 'time' }, { symbol: 'AMD', side: 'long', shares: 10, entry: 100, exit: 101, pnl: 10, ret: 0.01, reason: 'time' }, { symbol: 'NVDA', side: 'long', shares: 5, entry: 180, exit: 180.5, pnl: 2.5, ret: 0.0028, reason: 'time' }],
    days: [{ day: day, trades: 1, wins: 0, pnl: -5, equity: 7.5, list: [{ symbol: 'MU', side: 'long', entry: 50, exit: 49.75, pnl: -5, ret: -0.005 }], holding: ['AMD', 'NVDA'] },
      { day: '2026-11-27', trades: 2, wins: 2, pnl: 12.5, equity: 12.5, list: [{ symbol: 'AMD', side: 'long', entry: 100, exit: 101, pnl: 10, ret: 0.01 }, { symbol: 'NVDA', side: 'long', entry: 180, exit: 180.5, pnl: 2.5, ret: 0.0028 }], holding: [] }] },
    { id: 'semis-orb', version: 1, name: 'Semis opening-range breakout', stage: 'active', twin: true, since: now - 5 * 86400000, timeframe: '5m', asOf: now - 120000, live: true, backtest: null,
      summary: { days: 3, upDays: 2, trades: 30, wins: 18, winRate: 0.6, pf: 1.7, pnl: 64, drawdown: 12, open: 1, openPnl: -3.1, total: 60.9 },
      open: [{ symbol: 'SMH', side: 'long', shares: 4, entry: 250, entryT: now - 3600000, mark: 249.22, markT: now - 120000, pnl: -3.1, ret: -0.0031, stop: 247, target: 256 }], recent: [], days: [] }] };
  // Batch 11 E4: one open issue (Scalp Scout, failed 3 times in a row, alerted) and one resolved yesterday (Critic).
  const issues = { open: [{ id: 7, job: 'scout-scalp', agent: 'scout-scalp', desk: 'scalp', severity: 'warn', title: 'Scalp Scout run failed', detail: 'Claude answered 529 (overloaded)', opened: now - 5400000, seen: now - 300000, hits: 3, resolved: null, resolution: null, confirmed: true, alerted: true,
    heal: { state: 'queued', pos: 1, at: now - 240000, note: '', until: null, ref: '' } }],   // self-healing: ORCA's healer has it next in line
    recent: [{ id: 5, job: 'web', agent: 'critic', desk: null, severity: 'info', title: 'Web research failed', detail: 'SEC answered 429', opened: now - 30 * 3600000, seen: now - 28 * 3600000, hits: 2, resolved: now - 26 * 3600000, resolution: 'Web research ran fine again', confirmed: true, alerted: true }] };
  s.handle = (req) => {
    // CR9: a test sets bot.agentStatus = { id: status } to change an agent's live status (its robot follows); the ETag
    // changes with it, so the Desk takes the new body.
    const deskOver = (st, r) => { const o = st.agentStatus; if (!o) return r; for (const ag of r.json.agents) if (o[ag.id]) ag.status = o[ag.id]; for (const id of Object.keys(o)) if (!r.json.agents.some((x) => x.id === id)) r.json.agents.push({ id, name: id, status: o[id], lastRun: now }); r.headers = { etag: '"desk-' + JSON.stringify(o).length + '"' }; return r; };
    const u = new URL(req.url), p = u.pathname, auth = req.headers.Authorization || req.headers.authorization || '';
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    s.calls.push({ p, inm: req.headers['If-None-Match'] || req.headers['if-none-match'] || null, at: Date.now() });
    if (auth !== 'Bearer ' + KEY) return { status: 401, json: { error: 'unauthorized' } };
    if (p === '/settings' && req.method === 'GET') return { json: { ok: true, version: 3, history: [], settings: DEFAULTS } };
    if (p === '/state') return { json: { ok: true, mode: 'paper', paused: false, market: 'open', equity: 5084.2, dayPnl: 84.2, deployed: 1940, positions: [{ sym: 'NVDA', side: 'long', qty: 6, price: 180, style: 'swing' }, { sym: 'AMD', side: 'long', qty: 5, price: 172, style: 'swing' }], shadowSessions: 2, halted: null, lastCheck: now - 60000 } };
    if (p === '/today') {
      const tag = '"neo-' + day + '-0-3"';
      if ((req.headers['If-None-Match'] || req.headers['if-none-match']) === tag) return { status: 304, text: '', headers: { etag: tag } };
      return { json: { ok: true, day, events }, headers: { etag: tag } };
    }
    if (p === '/lifecycle') return { json: life };
    if (p === '/shadow') return { json: shadow };
    if (p === '/host') { s.hostReads = (s.hostReads || 0) + 1; return { json: { ok: true, cutover: [], beats: { pc: { at: now - 120000, jobs: ['scout'] } }, leases: {}, issues: { open: 1, confirmed: 1 } } }; }   // F10: the PC beats, the VM is not up yet
    if (p === '/desk') { s.deskReads = (s.deskReads || 0) + 1; return deskOver(s, { json: { ok: true, at: now, groups: [{ id: 'scouts', label: 'Scouts' }, { id: 'traders', label: 'Traders' }, { id: 'shared', label: 'Shared' }],
      agents: [{ id: 'scout-scalp', name: 'Scalp Scout', letter: 'S', group: 'scouts', desk: 'scalp', role: 'Hunts scalps, both sides', status: 'waiting', lastRun: now - 3 * 3600000, lastMsg: 'Wrote 4 variants of the SOXX lead scalp.', done: 14, open: 2, host: 'pc', issues: { open: 1, resolved: 0 } },
        { id: 'trader-scalp', name: 'Scalp Trader', letter: 'S', group: 'traders', desk: 'scalp', role: 'Trades the scalps all session', status: 'ok', lastRun: now - 720000, lastMsg: 'Covered 30 SOXX at $221.18, +$18.40 in 6 min.', done: 5, open: 0, host: 'live' },
        { id: 'critic', name: 'Critic', letter: 'C', group: 'shared', desk: null, role: 'Tries to kill every strategy', part: 'Not a process of its own: the Gate\'s skeptic checks inside each Scout run\'s backtest', status: 'running', lastRun: now - 60000, lastMsg: null, done: 3, open: 1, host: 'pc', issues: { open: 0, resolved: 1 } }],
      desks: [{ id: 'day', live: 3, slots: 4, shadow: 9, pnl: 42.1, trades: 2 }, { id: 'swing', live: 2, slots: 3, shadow: 14, pnl: -8.35, trades: 1 }, { id: 'invest', live: 0, slots: 2, shadow: 5, pnl: 0, trades: 0 }, { id: 'scalp', live: 2, slots: 3, shadow: 11, pnl: 18.4, trades: 3 }],
      hosts: { cutover: [], beats: { pc: { at: now - 120000, jobs: ['scout', 'shadow'] }, live: { at: now - 30000, jobs: ['live-desk'] } } },
      tasks: [{ id: 't1', agent: 'scout-scalp', kind: 'idea', subject: 'Fade the CPI spike in TLT', source: 'tony', status: 'queued', created: now - 600000 },
        { id: 't2', agent: 'critic', kind: 'critic', subject: 'Kill-test SOXX lead v3', source: 'self', status: 'running', created: now - 240000 },
        { id: 't3', agent: 'scout-scalp', kind: 'review', subject: 'Fix a repeated mistake: Semis ORB', source: 'self', status: 'done', created: now - 7200000, finished: now - 7000000, result: 'kept version 2' },
        { id: 't4', agent: 'critic', kind: 'critic', subject: 'Read 8-K filings', source: 'self', status: 'failed', created: now - 9000000, finished: now - 8900000, result: 'SEC answered 429' }],
      funnel: { day: '2026-11-30', stages: [{ id: 'tested', label: 'Tested', n: 1989, today: 12, by: { day: 820, swing: 560, invest: 190, scalp: 300 } }, { id: 'passed', label: 'Passed the Gate', n: 121, today: 2, by: { day: 44, swing: 38, invest: 9, scalp: 30 } }, { id: 'shadow', label: 'In shadow', n: 118, today: 2, by: { day: 40, swing: 50, invest: 10, scalp: 18 } }, { id: 'paper', label: 'On paper', n: 6, today: 0, by: { day: 3, swing: 2, invest: 0, scalp: 1 } }, { id: 'dead', label: 'Dead', n: 1862, today: 10, by: { day: 10, swing: 4, invest: 0, scalp: 2 } }],
        died: [{ source: 'gate', n: 1700, today: 8 }, { source: 'shadow', n: 140, today: 2 }, { source: 'critic', n: 6, today: 0 }] },
      brain: { lesson: { n: 12, last: now - 3600000 }, graveyard: { n: 40, last: now - 7200000 } }, issues: { ...issues, days: 30 },
      // Batch 11 E9: where ideas come from, as quant-bot's channelsOf builds it
      channels: { acquired: [{ id: 'content', name: 'Your Content', n: 6, note: '7 posts and videos studied' }, { id: 'internet', name: 'Internet sources', n: 3, note: '8 sources read, 26 ideas waiting for the next study' }, { id: 'ideas', name: 'Your ideas', n: 2, note: 'from the Desk\'s idea box' }, { id: 'news', name: 'Web news', n: 60, note: 'facts the Researcher confirmed in two outlets' }],
        generated: [{ id: 'scouts', name: 'Scout research', n: 1989, note: '12 ideas backtested today' }, { id: 'handoffs', name: 'Desk hand-offs', n: 14, note: 'one desk\'s idea for another (last 60 days)' }, { id: 'regime', name: 'Market readings', n: 4, note: 'the Regime step\'s notes on each session' }],
        refined: [{ id: 'lessons', name: 'Lessons from its own trades', n: 5, note: '7 more from the Scouts\' research' }, { id: 'graveyard', name: 'Graveyard', n: 40, note: 'ideas that died and why, refused if tried again' }, { id: 'shadow', name: 'Shadow records', n: 118, note: 'every runnable idea forward-tested' }, { id: 'paper', name: 'Paper trials', n: 6, note: 'earned by their shadow record' }] } }, headers: { etag: '"desk-1"' } }); }
    if (p === '/issues') { s.issueReads = (s.issueReads || 0) + 1; return { json: { ok: true, healer: { fixing: null, inLine: 1 }, ...issues, byAgent: { 'scout-scalp': { open: 1, resolved: 0 }, critic: { open: 0, resolved: 1 } }, confirmHits: 2 } }; }
    if (p === '/brain') { const k = u.searchParams.get('kind'), q = u.searchParams.get('q') || ''; s.brainQ = (s.brainQ || []).concat(k + ':' + q);
      const items = k === 'fact' ? [{ id: 'f1', kind: 'fact', source: 'researcher', title: 'Oil prices dropped more than 2% after a surprise rise in U.S. crude stockpiles.', body: 'Kurdistan24: Oil Prices Fall (https://news.google.com/rss/articles/' + 'A'.repeat(180) + '?oc=5)\nABC News - Breaking News, Latest News and Videos: Oil slides after stockpile build (https://news.google.com/rss/articles/' + 'B'.repeat(180) + '?oc=5)\nTipRanks: Oil Prices Drop Over 2% (https://news.goog', count: 1, at: now - 3600000, firstAt: now - 3600000 }]
        : k === 'graveyard' ? [{ id: 'g1', kind: 'graveyard', title: 'RSI-2 reversal on QQQ', body: 'Critic: edge gone after costs', desk: 'day', source: 'critic', count: 1, at: now - 86400000, firstAt: now - 86400000 }, { id: 'g2', kind: 'graveyard', title: 'Gap Fade v2', body: 'Shadow: best case 38% won', desk: 'scalp', source: 'shadow', count: 2, at: now - 2 * 86400000, firstAt: now - 3 * 86400000 }]
        : [{ id: 'l1', kind: 'lesson', title: 'Semis ORB: stop too tight', body: 'on 14 of 22 trades', count: 1, at: now - 3600000, firstAt: now - 5 * 86400000 }, { id: 'l2', kind: 'lesson', title: 'VWAP: first hour', body: 'on 11 trades', count: 1, at: now - 7200000, firstAt: now - 2 * 86400000 }];
      return { json: { ok: true, items: items.filter((x) => !q || x.title.toLowerCase().includes(q.toLowerCase())) } }; }
    // Batch 11 E6: the lessons Tony's Content taught (bot_knowledge), each with the strategies it inspired.
    if (p === '/knowledge') { s.knowReads = (s.knowReads || 0) + 1; return { json: { ok: true, items: [
      { id: 3, title: 'Gap and hold drifts', lesson: 'Gaps that hold their first 15 minutes keep drifting', hypothesis: 'A 3%+ gap that holds the opening range drifts the gap\'s way into the close', status: 'active', created: now - 2 * 86400000, updated: now - 2 * 86400000,
        source: { url: 'https://example.com/post/gap', title: 'Gap and go, measured' }, strategies: [{ id: 'gap-hold', version: 2, stage: 'paper' }, { id: 'gap-hold-short', version: 1, stage: 'killed' }] },
      { id: 4, title: 'Quiet before the break', lesson: 'Volume dries up before a real breakout', hypothesis: null, status: 'archived', created: now - 5 * 86400000, source: null, strategies: [], ...(s.revived ? { stale: false, confirmed: now } : { stale: true, confirmed: now - 120 * 86400000 }) }, { id: 5, title: 'No setup, no trade', lesson: 'Most of trading is waiting for a strong opportunity.', hypothesis: 'A Scout may propose nothing.', tags: ['principle'], status: 'active', source: null, created: now - 1e6, updated: now - 1e6, confirmed: now - 1e6, stale: false, strategies: [] }] } }; }
    // Tony 2026-12-12: a stale lesson's Test again.
    if (p === '/knowledge/revive') { const b = JSON.parse(req.postData || '{}'); s.revived = (s.revived || []).concat(b.id); return { json: { ok: true, id: b.id, confirmed: now, idea: { id: 11, role: 'day', already: false } } }; }
    // Batch 11 E7: the internet sources the PC reads.
    // Batch 16 HR8: last night's check of the trade records against Alpaca (lib/books.js).
    if (p === '/books') { s.booksReads = (s.booksReads || 0) + 1; return { json: { ok: true, books: { at: Date.now() - 3600000, days: 7, from: '2026-11-23', fills: { broker: 12, stored: 12 }, complete: true, differs: [], unbalanced: [], unlisted: [], money: { account: 8, record: 8.4, other: -0.4 }, ok: true, words: null } } }; }
    // Batch 16 HR6: the daily outlook (lib/outlook.js): midday, then the morning's, one day graded.
    if (p === '/overlap') return { json: { ok: true, table: { day: new Date(Date.now() - 86400000).toISOString().slice(0, 10), days: 60, syms: ['AMD', 'NVDA'], beta: [2.1, 1.8], sd: [0.03, 0.025], corr: [78] } } };
    if (p === '/outlook') { const at = Date.now() - 1800000, mk = (o) => ({ day: '2026-11-30', slot: 'midday', at, price: 690, move: null, releases: [{ name: 'November ISM Manufacturing PMI', kind: 'ism', date: '2026-12-01', at: Date.now() + 20 * 3600000 }],
        inputs: [{ id: 'regime', vote: -1, text: 'a risk-off market, as of the last close', source: 'SPY daily bars', at: null }, { id: 'session', vote: 1, text: 'a rally (SPY +2.80% on the day, +1.00% since the open)', source: 'SPY 5-minute bars', at }, { id: 'rates', vote: 0, text: '4.40%, flat (+0.1%)', source: 'News, market strip', at }, { id: 'weekly', vote: 1, text: 'Cautiously bullish', source: 'Analysis, Next Week', at: at - 9 * 86400000, stale: true }],
        stocks: [{ symbol: 'NVDA', tone: 'good', impact: 90, n: 2, text: 'A large order for its newest chips was reported.', at: at - 3600000 }, { symbol: 'AMD', tone: 'bad', impact: 75, n: 1, text: 'A supplier cut its forecast.', at: at - 7200000, unconfirmed: true }], ...o });
      s.outlookReads = (s.outlookReads || 0) + 1;
      return { json: { ok: true, at, graded: 1, record: { midday: { session: { days: 1, n: 1, right: 1, plain: 1, edge: 0, t: 0, weight: 0 } } }, outlooks: [mk({}), mk({ slot: 'morning', at: at - 4 * 3600000 }), mk({ day: '2026-11-27', slot: 'close', move: 0.0042, at: at - 3 * 86400000 })] } }; }
    // Batch 16 HR5: the graded market forecasts (lib/forecasts.js): tested over 7 years with no edge, two days graded live.
    if (p === '/forecasts') { const t = (n, right, plain) => ({ days: n, n, right, plain, edge: 0.0001, t: 0.5, pass: false }), set = { 1: t(1754, 888, 953), 5: t(1750, 900, 1032), 20: t(1735, 920, 1149) };
      s.forecastReads = (s.forecastReads || 0) + 1;
      return { json: { ok: true, at: Date.now() - 3600000, day: '2026-11-27', replay: { years: 7, days: { sp100: set, ndx: set, semis: set }, streak: { up3: set, down5: set } },
        record: { days: { sp100: { 1: { days: 2, n: 2, right: 1, plain: 2, edge: -0.001, t: 0, weight: 0 } } }, streak: {} },
        newest: [{ kind: 'days', key: 'sp100', sym: 'SPY', bucket: 'sp100', past: 5, f1: 0.002, f5: 0.004, f20: 0.01, b1: 0.0005, b5: 0.003, b20: 0.011 }, { kind: 'streak', key: 'AMD', sym: 'AMD', bucket: 'up3', run: 3, past: 40, f1: 0.001, f5: 0.004, f20: 0.02, b1: 0.001, b5: 0.005, b20: 0.02 }], lean: null } }; }
    if (p === '/sources') { s.sourceReads = (s.sourceReads || 0) + 1; return { json: { ok: true, sources: [
      { id: 'quantocracy', name: 'Quantocracy', url: 'https://quantocracy.com/', terms: 'open', every: 1, lastFetch: now - 3 * 3600000, lastOk: now - 27 * 3600000, lastStatus: 304, lastNew: 0, queued: 4, studied: 6, lessons: 2, strategies: [{ id: 'earn-season', version: 1, stage: 'shadow' }], error: null,
        done: [{ title: 'Earnings Season Timing Rules for SPY', url: 'https://quantpedia.com/earnings-spy/', at: now - 26 * 3600000, why: 'Hold SPY in the earnings weeks.', lessons: ['k-earn'] }, { title: 'A newsletter', url: null, at: now - 50 * 3600000, why: 'A news roundup with no rule.', lessons: [] }] },
      { id: 'robotwealth', name: 'Robot Wealth', url: 'https://robotwealth.com/', terms: 'read-only', every: 14, lastFetch: now - 3600000, lastOk: null, lastStatus: 0, lastNew: 0, queued: 0, studied: 0, lessons: 0, strategies: [], error: 'timed out' },
      { id: 'pwb', name: 'awesome-systematic-trading', url: 'https://github.com/paperswithbacktest/awesome-systematic-trading', terms: 'open', every: 30, lastFetch: null, lastStatus: null, lastNew: 0, queued: 0, studied: 0, lessons: 0, strategies: [], error: null }] } }; }
    // Batch 16 HR3: Tony's ideas with their whole path (workers3/quant-bot/lib/tony-ideas.js getIdeas).
    if (p === '/desk/ideas') { s.ideaReads = (s.ideaReads || 0) + 1; const set = s.ideaSet || []; const did = (id, a) => set.some((x) => x.id === id && x.action === a); return { json: { ok: true, at: now, ideas: [
      ...(s.ideas || []).map((x, i) => ({ id: 100 + i, at: now, text: x.text, role: x.role || 'day', picked: x.role ? 'tony' : 'words', tries: 0, done: null, run: null, status: 'queued', next: now + 20 * 3600000, path: { words: 'From your words: "gap".', results: [] } })).reverse(),
      { id: 14, at: now - 600000, text: 'Fade the CPI spike in TLT', role: 'scalp', picked: 'words', tries: 1, done: did(14, 'withdraw') ? now : null, run: 'r9', status: did(14, 'withdraw') ? 'withdrawn' : 'queued', next: now + 2 * 3600000, path: { words: 'From your words: "fade", "first 30 minutes".', note: 'Strategist did not run: the PC slept', results: [] } },
      { id: 13, at: now - 26 * 3600000, text: 'Buy the dip in AMD and INTC when the chip fund is strong', role: 'swing', picked: 'open', tries: 0, done: did(13, 'again') ? null : now - 3600000, run: 'r8', status: did(13, 'again') ? 'queued' : 'passed', next: did(13, 'again') ? now + 3600000 : null,
        path: { words: 'Nothing in the words says how long to hold it, so the next Scout to run reads it and picks the desk.', from: 'day', read: 'Buy a pullback of two ATRs while SOXX stays above its 50-day average, hold up to ten days.', why: 'A dip needs days to recover.', verdict: 'The rebound pays after costs, mostly in the last two years; AMD alone has too few trades to trust.', run: 'r8',
          results: [{ id: 'chip-dip', version: 1, name: 'Chip dip in a strong sector', side: 'long', role: 'swing', pass: true, reason: null, trades: 212, pf: 1.42, winRate: 0.56, stored: true, own: { symbols: ['AMD', 'INTC'], trades: 18, pf: 1.1, winRate: 0.5 }, now: { stage: 'shadow', why: 'x', shadow: { trades: 4, pnl: 6.5, days: 3 } } },
            { id: 'chip-dip-tight', version: 1, name: 'Chip dip, tight stop', side: 'long', role: 'swing', pass: false, reason: 'profit factor 0.91 is under 1.15', trades: 230, pf: 0.91, winRate: 0.41, stored: true, now: { stage: 'killed', why: 'Shadow lost money', shadow: null } }] } },
      { id: 12, at: now - 50 * 3600000, text: 'Trade on unusual options flow', role: 'day', picked: 'tony', tries: 0, done: now - 48 * 3600000, run: 'r7', status: 'untestable', next: null, path: { untestable: 'Helios has no options flow data.', results: [] } }] } }; }
    if (p === '/desk/idea/set') { const b = JSON.parse(req.postData || '{}'); s.ideaSet = (s.ideaSet || []).concat(b); return { json: { ok: true, ...b, role: 'scalp', next: now + 3600000 } }; }
    if (p === '/desk/idea') { s.ideas = (s.ideas || []).concat(JSON.parse(req.postData || '{}')); const b = JSON.parse(req.postData || '{}'); return { json: { ok: true, id: 9, role: b.role || 'day' } }; }
    if (p === '/lab/runs') return { json: { ok: true, runs: [{ id: 'run-1', session: 'premarket', model: 'claude_code/opus', started: now - 7200000, outcome: 'ok', trials: 3, summary: 'Semis lead; one breakout proposed.', results: [{ id: 'semis-orb', name: 'Semis ORB', pass: true, version: 1, published: true, edits: [{ field: 'exit.stop', why: 'added a 1.5 ATR stop' }] }, { id: 'gap-fade', name: 'Gap fade', pass: false, reasons: ['under the 30 trades the gate needs'], edits: [] }] }] } };
    if (p.startsWith('/brief/')) return { json: { ok: true, brief: null } };
    // D9 Overview: the equity line walks back from today's equity by each session's P&L (5084.20 now, 84.20 today, no brief yet).
    if (p === '/briefs') return { json: { ok: true, briefs: [{ day: '2026-11-11', pnl: 12.5, headline: 'Up', ready: true }, { day: '2026-11-10', pnl: -8, headline: 'Down', ready: true }, { day: '2026-11-09', pnl: 20, headline: 'Up', ready: true }] } };   // the page's clock is 2026-11-12
    if (p === '/strategies') return { json: { ok: true, strategies: [{ id: 'semis-orb', version: 1, spec: { v: 2, id: 'semis-orb', version: 1, name: 'Semis ORB', horizon: 'day', side: 'long', timeframe: '5m', universe: { symbols: ['AMD'] }, entry: { all: [{ setup: 'orb' }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1 } } }] } };
    if (p === '/trades' && u.searchParams.get('journal')) return { json: { ok: true, trades: [{ id: 'a', strategy: 'semis-orb', version: 1, symbol: 'AMD', side: 'long', opened: now - 3600000, closed: now - 600000, pnl: 31.8, r: 2, status: 'closed', stop: 160, stopNow: 166, target: 170, entry: 162.1, why: 'Broke the opening range high 162.10', exitWhy: 'Trailing stop hit', stopMoves: [{ at: now - 1800000, why: 'Trailed under the 5-minute low' }],
      fills: [{ id: 'f1', side: 'buy', at: now - 3600000, qty: 6, price: 162.4 }, { id: 'f2', side: 'sell', at: now - 600000, qty: 6, price: 167.7 }] }] } };
    if (p === '/shadow/trades') { s.shadowPages = (s.shadowPages || []).concat(u.searchParams.get('before') || 'first');
      const t = (sym, side, h, pnl) => ({ symbol: sym, side, shares: 3, entry: 100, exit: 100 + pnl / 3, entryT: CLOCK - h * 3600000, exitT: CLOCK - h * 3600000 + 1800000, pnl, ret: pnl / 300, reason: 'session', stop: 98, target: 104, strategy: 'gap-fade', version: 2, name: 'Gap Fade', day: '2026-11-12' });
      return { json: u.searchParams.get('before') ? { ok: true, trades: [t('MSFT', 'long', 30, -1.5)], open: [], next: null }
        : { ok: true, trades: [t('TSM', 'short', 3, 2.4), t('AMD', 'long', 4, 1.2)], open: [{ symbol: 'WMT', side: 'long', shares: 7, entry: 125.73, entryT: now - 7200000, mark: 125.87, markT: now - 60000, pnl: 0.96, ret: 0.001, stop: 113.16, target: null, strategy: 'gap-fade', version: 2, name: 'Gap Fade', asOf: now }], next: '2026-11-12' } }; }
    if (p === '/trades') return { json: { ok: true, trades: [{ id: 'a', strategy: 'semis-orb', symbol: 'AMD', side: 'long', opened: now - 3600000, closed: now - 600000, pnl: 31.8, r: 2 }] } };
    if (p === '/strategies/sessions') { s.sessions = (s.sessions || []).concat(JSON.parse(req.postData || '{}')); return { json: { ok: true } }; }
    // Batch 13: Helios Live (workers3/quant-bot lib/live-routes.js): a set-up book with one strategy on it, one Ready.
    if (p.startsWith('/live')) {
      const L = s.live || (s.live = { halted: null, enrolled: [{ strategy: 'trend-ma-pullback', version: 1, status: 'live', step: 0.5, enrolled: now - 9 * 86400000, stepped: now - 2 * 86400000, why: 'Live: trend-ma-pullback v1 kept up with its paper twin over 3 trades (+0.02 R a trade), so it trades 50% of its size now (from 25%)', updated: now }],
        ready: [{ id: 'rs-momentum-swing', version: 1, name: 'RS momentum swing', style: 'swing', score: 100 }], posts: [] });
      if (req.method === 'POST') { const b = JSON.parse(req.postData || '{}'); L.posts.push([p, b]);
        if (p === '/live/enroll') { const r = L.ready.find((x) => x.id === b.strategy); L.ready = L.ready.filter((x) => x !== r); L.enrolled.unshift({ strategy: b.strategy, version: b.version, status: 'live', step: 0.25, enrolled: now, stepped: now, why: 'Tony sent ' + (r ? r.name : b.strategy) + ' v1 to Live at a quarter of its size', updated: now }); return { json: { ok: true, step: 0.25, said: 'Tony sent ' + (r ? r.name : b.strategy) + ' v1 to Live at a quarter of its size' } }; }
        if (p === '/live/demote') { const r = L.enrolled.find((x) => x.strategy === b.strategy); if (r) { r.status = 'demoted'; r.why = 'Tony sent it back to paper'; } return { json: { ok: true, said: 'back to paper' } }; }
        // Audit 2026-12-22 (finding 4): s.killLeaves = a kill that leaves AMD open (502, kill_pending) until a recheck finds it flat.
        if (p === '/live/kill') { L.halted = 'Tony pressed the kill switch';
          if (s.killLeaves) { L.killPending = true; return { status: 502, json: { ok: false, halted: true, positions: [{ symbol: 'AMD', qty: '3', side: 'long' }], orders: null, problems: ['Read remaining orders: 500'], checkedAt: now } }; }
          return { json: { ok: true, halted: true, positions: [], orders: [], problems: [] } }; }
        if (p === '/live/recheck') { L.killPending = false; return { json: { ok: true, halted: true, pending: false, positions: [], orders: [], problems: [], checkedAt: now } }; }
        if (p === '/live/resume') { L.halted = null; return { json: { ok: true } }; }
      }
      if (p === '/live/trades') { s.liveTradeReads = (s.liveTradeReads || 0) + 1; return { json: { ok: true, configured: true, status: { lastCheck: now - 60000, positions: [{ sym: 'NVDA', order: 'l2', qty: 2, price: 181 }] }, trades: [
        { id: 'l1', strategy: 'trend-ma-pullback', version: 1, symbol: 'MSFT', side: 'long', opened: now - 7200000, closed: now - 1200000, pnl: 9.4, r: 1.2, status: 'closed', stop: 420, stopNow: 420, target: 440, entry: 425, why: 'Pullback to the 20-day', exitWhy: 'Target hit', stopMoves: [], fills: [{ id: 'l1a', side: 'buy', at: now - 7200000, qty: 1, price: 425 }, { id: 'l1b', side: 'sell', at: now - 1200000, qty: 1, price: 434.4 }] },
        { id: 'l2', strategy: 'trend-ma-pullback', version: 1, symbol: 'NVDA', side: 'long', opened: now - 3600000, closed: now - 3600000, pnl: -360, r: null, status: 'held', stop: 175, stopNow: 176, target: 195, entry: 180, why: 'Pullback to the 20-day', exitWhy: null, stopMoves: [], fills: [{ id: 'l2a', side: 'buy', at: now - 3600000, qty: 2, price: 180 }] }] } }; }
      if (p === '/live/today') return { json: { ok: true, events: [{ id: 91, ts: now - 3600000, kind: 'entry', sym: 'NVDA', side: 'long', qty: 2, price: 180, strategy: 'trend-ma-pullback', version: 1, why: 'Pullback to the 20-day' }] } };
      if (p === '/live') { s.liveReads = (s.liveReads || 0) + 1; const caps = { book: 5000, maxDeployed: 2500, maxPosition: 1000, maxPositions: 4, riskMinPct: 0.25, riskMaxPct: 0.5, dailyLossPct: 2, drawdownPct: 8, shortsAllowed: true, maxShortExposure: 1250, stopRequired: true };
        return { json: { ok: true, label: 'Live', configured: s.liveConfigured !== false, caps, limits: caps, weeklyLossPct: 4, styles: ['day', 'swing', 'invest', 'scalp'], firstStep: 0.25, host: 'paper', mode: 'paper',
          state: s.liveConfigured === false ? null : { equity: 5031.4, dayPnl: 12.6, deployed: 640, positions: [{ sym: 'AMD', side: 'long', qty: 3, price: 164, style: 'swing' }], lastCheck: now - 60000, halted: L.halted, killPending: !!L.killPending },
          week: { week: '2026-11-30', equity: 5010.1, hit: null }, enrolled: s.liveConfigured === false ? [] : L.enrolled, ready: L.ready,
          review: { day: '2026-11-27', at: now - 3 * 86400000, strategies: [{ strategy: 'trend-ma-pullback', version: 1, pairs: 3, drift: 0.02, missed: 0, paper: 3, live: 3, decision: 'step' }] },
          events: [{ ts: now - 3600000, kind: 'entry', symbol: 'AMD', side: 'long', qty: 3, price: 162.4, strategy: 'trend-ma-pullback', version: 1, why: 'Pullback to the 20-day in an uptrend; stop $158.10, target $171.00.' },
            { ts: now - 2 * 86400000, kind: 'stage', strategy: 'trend-ma-pullback', version: 1, why: 'Live: trend-ma-pullback v1 kept up with its paper twin, so it trades 50% of its size now (from 25%)' }] } }; }
    }
    if (p === '/strategies/stage') { const b = JSON.parse(req.postData || '{}'); s.stages = (s.stages || []).concat(b); return { json: { ok: true, stage: b.stage === 'reactivate' ? 'gated' : 'paused' } }; }
    return { status: 404, json: { ok: false, error: 'no route ' + p } };
  };
  return s;
}

module.exports = { BOT, fakeBot };

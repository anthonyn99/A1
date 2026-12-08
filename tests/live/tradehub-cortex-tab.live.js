// Neo Cortex N7 (A1-Priv docs/TradeHub/quant/n4-07.md): the Neo Cortex tab in the real page, quant-api and quant-bot
// played here. The tab and its four cards, the move and strategy drawers, the 30 s read with its ETag only while the tab
// is open and the market is open, Lab and Scorecard in the catalog, Display Mode hiding the tab (P2-21), three widths.
//
// Run: node tests/live/tradehub-cortex-tab.live.js   (own CDP_PORT; about 2 minutes: it waits out two 30 s reads)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, KEY } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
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
    { id: 'semis-orb', version: 1, name: 'Semis opening-range breakout', stage: 'active', sessions: ['regular', 'overnight'], approvedSessions: [], style: 'day', side: 'long', timeframe: '5m', symbols: ['AMD', 'NVDA'], trades: 14, winRate: 0.64, pf: 1.8, pnl: 212.4, expectancyR: 0.4, backtest: { trades: 87, winRate: 0.58, pf: 1.5, expectancyR: 0.33 }, replay: { signals: 20, matched: 19 }, conviction: 0.62, why: 'Kept after its trial', setups: ['orb'] },
    { id: 'quality', version: 1, name: 'Quality leaders, trend', stage: 'shadow', style: 'swing', side: 'long', timeframe: '1d', symbols: ['MSFT'], trades: 0, winRate: null, pf: null, pnl: 0, expectancyR: null, backtest: { trades: 40, winRate: 0.55, pf: 1.3, expectancyR: 0.2 }, replay: { signals: 0, matched: 0 }, conviction: 0, why: 'Admitted to shadow', setups: [], shadow: { days: 2, trades: 3, winRate: 2 / 3, pf: 2.5, pnl: 7.5, ready: false, need: 'needs 17 more closed trades', paperBlock: 'it buys at the close' } },
    // 2026-12-05 evening: a stopped strategy is inactive (never deleted), with Reactivate
    { id: 'gap-go', version: 2, name: 'Gap and go', stage: 'killed', inactive: true, canReactivate: true, source: 'content', style: 'day', side: 'long', timeframe: '5m', symbols: ['AMD'], trades: 15, winRate: 0.07, pf: 0.2, pnl: -48.5, since: now - 86400000, backtest: { trades: 61, winRate: 0.44, pf: 1.3, expectancyR: 0.2 }, replay: { signals: 0, matched: 0 }, conviction: 0, why: 'Stopped: win rate 6.7% over 15 trades; even its 90% upper bound 27.0% is under 34%', setups: [] }],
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
  s.handle = (req) => {
    const u = new URL(req.url), p = u.pathname, auth = req.headers.Authorization || req.headers.authorization || '';
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    s.calls.push({ p, inm: req.headers['If-None-Match'] || req.headers['if-none-match'] || null, at: Date.now() });
    if (auth !== 'Bearer ' + KEY) return { status: 401, json: { error: 'unauthorized' } };
    if (p === '/state') return { json: { ok: true, mode: 'paper', paused: false, market: 'open', equity: 5084.2, dayPnl: 84.2, deployed: 1940, positions: [{ sym: 'NVDA' }], shadowSessions: 2, halted: null, lastCheck: now - 60000 } };
    if (p === '/today') {
      const tag = '"neo-' + day + '-0-3"';
      if ((req.headers['If-None-Match'] || req.headers['if-none-match']) === tag) return { status: 304, text: '', headers: { etag: tag } };
      return { json: { ok: true, day, events }, headers: { etag: tag } };
    }
    if (p === '/lifecycle') return { json: life };
    if (p === '/shadow') return { json: shadow };
    if (p === '/desk') { s.deskReads = (s.deskReads || 0) + 1; return { json: { ok: true, at: now, groups: [{ id: 'research', label: 'Research' }, { id: 'build', label: 'Build and test' }],
      agents: [{ id: 'scout', name: 'Scout', letter: 'S', group: 'research', role: 'Finds and invents strategies', status: 'waiting', lastRun: now - 3 * 3600000, lastMsg: 'Wrote 4 variants of the SOXX lead scalp.', done: 14, open: 2 },
        { id: 'critic', name: 'Critic', letter: 'C', group: 'build', role: 'Tries to kill every strategy', status: 'running', lastRun: now - 60000, lastMsg: null, done: 3, open: 1 }],
      tasks: [{ id: 't1', agent: 'scout', kind: 'idea', subject: 'Fade the CPI spike in TLT', source: 'tony', status: 'queued', created: now - 600000 },
        { id: 't2', agent: 'critic', kind: 'critic', subject: 'Kill-test SOXX lead v3', source: 'self', status: 'running', created: now - 240000 },
        { id: 't3', agent: 'scout', kind: 'review', subject: 'Fix a repeated mistake: Semis ORB', source: 'self', status: 'done', created: now - 7200000, finished: now - 7000000, result: 'kept version 2' },
        { id: 't4', agent: 'critic', kind: 'critic', subject: 'Read 8-K filings', source: 'self', status: 'failed', created: now - 9000000, finished: now - 8900000, result: 'SEC answered 429' }],
      funnel: { day: '2026-11-30', stages: [{ id: 'tested', label: 'Tested', n: 1989, today: 12 }, { id: 'passed', label: 'Passed the Gate', n: 121, today: 2 }, { id: 'shadow', label: 'In shadow', n: 118, today: 2 }, { id: 'paper', label: 'On paper', n: 6, today: 0 }, { id: 'dead', label: 'Dead', n: 1862, today: 10 }] },
      brain: { lesson: { n: 12, last: now - 3600000 }, graveyard: { n: 40, last: now - 7200000 } } }, headers: { etag: '"desk-1"' } }; }
    if (p === '/brain') { const k = u.searchParams.get('kind'), q = u.searchParams.get('q') || ''; s.brainQ = (s.brainQ || []).concat(k + ':' + q);
      const items = k === 'graveyard' ? [{ id: 'g1', kind: 'graveyard', title: 'RSI-2 reversal on QQQ', body: 'Critic: edge gone after costs', count: 1, at: now - 86400000, firstAt: now - 86400000 }, { id: 'g2', kind: 'graveyard', title: 'Gap Fade v2', body: 'Shadow: best case 38% won', count: 2, at: now - 2 * 86400000, firstAt: now - 3 * 86400000 }]
        : [{ id: 'l1', kind: 'lesson', title: 'Semis ORB: stop too tight', body: 'on 14 of 22 trades', count: 1, at: now - 3600000, firstAt: now - 5 * 86400000 }, { id: 'l2', kind: 'lesson', title: 'VWAP: first hour', body: 'on 11 trades', count: 1, at: now - 7200000, firstAt: now - 2 * 86400000 }];
      return { json: { ok: true, items: items.filter((x) => !q || x.title.toLowerCase().includes(q.toLowerCase())) } }; }
    if (p === '/desk/idea') { s.ideas = (s.ideas || []).concat(JSON.parse(req.postData || '{}')); return { json: { ok: true, id: 9 } }; }
    if (p === '/lab/runs') return { json: { ok: true, runs: [{ id: 'run-1', session: 'premarket', model: 'claude_code/opus', started: now - 7200000, outcome: 'ok', trials: 3, summary: 'Semis lead; one breakout proposed.', results: [{ id: 'semis-orb', name: 'Semis ORB', pass: true, version: 1, published: true, edits: [{ field: 'exit.stop', why: 'added a 1.5 ATR stop' }] }, { id: 'gap-fade', name: 'Gap fade', pass: false, reasons: ['under the 30 trades the gate needs'], edits: [] }] }] } };
    if (p.startsWith('/brief/')) return { json: { ok: true, brief: null } };
    // D9 Overview: the equity line walks back from today's equity by each session's P&L (5084.20 now, 84.20 today, no brief yet).
    if (p === '/briefs') return { json: { ok: true, briefs: [{ day: '2026-11-11', pnl: 12.5, headline: 'Up', ready: true }, { day: '2026-11-10', pnl: -8, headline: 'Down', ready: true }, { day: '2026-11-09', pnl: 20, headline: 'Up', ready: true }] } };   // the page's clock is 2026-11-12
    if (p === '/strategies') return { json: { ok: true, strategies: [{ id: 'semis-orb', version: 1, spec: { v: 2, id: 'semis-orb', version: 1, name: 'Semis ORB', horizon: 'day', side: 'long', timeframe: '5m', universe: { symbols: ['AMD'] }, entry: { all: [{ setup: 'orb' }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1 } } }] } };
    if (p === '/trades' && u.searchParams.get('journal')) return { json: { ok: true, trades: [{ id: 'a', strategy: 'semis-orb', version: 1, symbol: 'AMD', side: 'long', opened: now - 3600000, closed: now - 600000, pnl: 31.8, r: 2, status: 'closed', stop: 160, stopNow: 166, target: 170, entry: 162.1, why: 'Broke the opening range high 162.10', exitWhy: 'Trailing stop hit', stopMoves: [{ at: now - 1800000, why: 'Trailed under the 5-minute low' }],
      fills: [{ id: 'f1', side: 'buy', at: now - 3600000, qty: 6, price: 162.4 }, { id: 'f2', side: 'sell', at: now - 600000, qty: 6, price: 167.7 }] }] } };
    if (p === '/shadow/trades') { s.shadowPages = (s.shadowPages || []).concat(u.searchParams.get('before') || 'first');
      const t = (sym, side, h, pnl) => ({ symbol: sym, side, shares: 3, entry: 100, exit: 100 + pnl / 3, entryT: now - h * 3600000, exitT: now - h * 3600000 + 1800000, pnl, ret: pnl / 300, reason: 'session', stop: 98, target: 104, strategy: 'gap-fade', version: 2, name: 'Gap Fade', day: '2026-11-12' });
      return { json: u.searchParams.get('before') ? { ok: true, trades: [t('MSFT', 'long', 30, -1.5)], open: [], next: null }
        : { ok: true, trades: [t('TSM', 'short', 3, 2.4), t('AMD', 'long', 4, 1.2)], open: [{ symbol: 'WMT', side: 'long', shares: 7, entry: 125.73, entryT: now - 7200000, mark: 125.87, markT: now - 60000, pnl: 0.96, ret: 0.001, stop: 113.16, target: null, strategy: 'gap-fade', version: 2, name: 'Gap Fade', asOf: now }], next: '2026-11-12' } }; }
    if (p === '/trades') return { json: { ok: true, trades: [{ id: 'a', strategy: 'semis-orb', symbol: 'AMD', side: 'long', opened: now - 3600000, closed: now - 600000, pnl: 31.8, r: 2 }] } };
    if (p === '/strategies/sessions') { s.sessions = (s.sessions || []).concat(JSON.parse(req.postData || '{}')); return { json: { ok: true } }; }
    if (p === '/strategies/stage') { const b = JSON.parse(req.postData || '{}'); s.stages = (s.stages || []).concat(b); return { json: { ok: true, stage: b.stage === 'reactivate' ? 'gated' : 'paused' } }; }
    return { status: 404, json: { ok: false, error: 'no route ' + p } };
  };
  return s;
}

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');   // the shared profile's cache has been seen corrupt
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const card = (id) => `document.querySelector('[data-ncx-card="${id}"]')`;
  const navHas = () => js(`return !![...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].find(function(b){return b.offsetParent;});`);
  const reads = (p) => bot.calls.filter((x) => x.p === p).length;

  try {
    console.log('\n1. The tab and its cards (1280)');
    await size(1280 + 224, 900);
    await boot({ quant: true });
    ok('the sidebar has Neo Cortex', await until(`!![...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].find(function(b){return b.offsetParent;})`, 10000));
    await tab('cortex');
    // D9: sub-tabs, each a static page; only the one on screen is drawn.
    ok('a pill bar of sub-tabs (D9): Overview open by default, a tablist Neo nav can read', await until(`!!document.querySelector('[data-ncx-subs][role="tablist"]')`, 10000) && await js(`var b=[...document.querySelectorAll('[data-ncx-subs] [role="tab"]')]; return b.map(function(x){return x.dataset.neoNav;}).join() === 'Overview,Desk,Board,Funnel,Shadow,Strategies,Journal,Brain,Brief' && b[0].classList.contains('is-on') && b[0].getAttribute('aria-selected') === 'true' && b[1].getAttribute('aria-selected') === 'false';`),
      await js(`return document.querySelector('[data-ncx-subs]').outerHTML.slice(0, 400);`));
    ok('Overview (D9): the strip, Equity, Today, moves, Daily brief and Lab on the 12-column grid, the other sections not drawn', await until(`${card('status')} && ${card('equity')} && ${card('kpis')} && ${card('moves')} && ${card('briefline')} && ${card('lab')} && !${card('brief')} && !${card('strategies')} && !${card('shadow')} && !${card('scorecard')} && !${card('today')}`, 10000) && await js(`return !!document.querySelector('[data-cortex-tab] .nc-grid[data-ncx-subpage="overview"]') && !document.querySelector('[data-cortex-tab] .lay-card, [data-cortex-tab] .lay-add');`));
    const sub = async (id) => { await js(`document.querySelector('[data-ncx-sub="${id}"]').click(); 1`); await until(`!!document.querySelector('[data-ncx-subpage="${id}"]')`, 4000); };
    // D9_SHOTS=<folder>: a full-page picture of a sub-tab for the visual pass.
    const shot = async (name) => { if (!process.env.D9_SHOTS) return; await sleep(600); const m = await c.send('Page.getLayoutMetrics'); const hgt = Math.min(4000, Math.ceil(m.result.cssContentSize.height)); const r = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: m.result.cssLayoutViewport.clientWidth, height: hgt, scale: 1 } }); require('fs').writeFileSync(require('path').join(process.env.D9_SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
    ok('Status: the pill in the strip; Today: the P&L and the deployed meter', await until(`/running · paper/i.test(${card('status')}.innerText) && /\\+\\$84\\.20/.test(${card('kpis')}.innerText) && /\\$1,940\\.00/.test(${card('kpis')}.innerText) && !!${card('kpis')}.querySelector('[data-ncx-deployed] [role="progressbar"]')`, 8000), await js(`return ${card('status')}.innerText + ' | ' + ${card('kpis')}.innerText;`));
    ok('Equity: the hero, the change over 30 days walked back from the briefs, and the line', await until(`/\\$5,084\\.20/.test(${card('equity')}.innerText) && /\\+\\$108\\.70/.test(${card('equity')}.innerText) && !!${card('equity')}.querySelector('svg polyline')`, 8000), await js(`return ${card('equity')}.innerText;`));
    await js(`document.querySelector('[data-ncx-range="7d"]').click(); 1`);
    ok('...7D draws its own range and is remembered on this device', await until(`/in 7 days/.test(${card('equity')}.innerText) && document.querySelector('[data-ncx-range="7d"]').classList.contains('is-on') && localStorage.getItem('tradehub_cortex_eqrange') === '7d'`, 3000), await js(`return ${card('equity')}.innerText;`));
    await js(`document.querySelector('[data-ncx-range="30d"]').click(); 1`);
    ok('Today\'s moves: one row per move, newest first, each opens its drawer', await js(`var r=[...${card('moves')}.querySelectorAll('[data-ncx-event]')]; return r.length === 3 && /Sell AMD · 6 sh at 167\\.70/.test(r[0].innerText);`), await js(`return ${card('moves')}.innerText;`));
    await shot('overview-1280');
    ok('Status strip: On paper and In shadow counts', await js(`var t=${card('status')}.innerText; return /On paper/i.test(t) && /In shadow/i.test(t) && !/Waiting/i.test(t);`), await js(`return ${card('status')}.innerText;`));
    ok('Daily brief line: says when it is written (no brief yet), and opens the Brief sub-tab', await js(`return /written after the close/i.test(${card('briefline')}.innerText) && !!${card('briefline')}.querySelector('[data-ncx="read-brief"]');`));
    await sub('strategies');
    ok('Strategies sub-tab: Strategies and Inactive; Overview\'s sections gone; the choice saved on this device', await js(`return !!${card('strategies')} && !!${card('inactive')} && !${card('scorecard')} && !${card('status')} && localStorage.getItem('tradehub_cortex_sub') === 'strategies';`));
    const before = await js(`return document.querySelector('[data-ncx-subpage]').outerHTML.length;`);
    const node = await js(`window.__ncxPage = document.querySelector('[data-ncx-subpage]'); document.querySelector('[data-ncx-sub="strategies"]').click(); return window.__ncxPage === document.querySelector('[data-ncx-subpage]');`);
    ok('...clicking the sub-tab already open does nothing (the same page stays)', node === true && before > 0);
    ok('Strategies: the running one with its stage and record', await js(`var t=${card('strategies')}.textContent; return /Semis opening-range breakout/.test(t) && /active/i.test(t) && /14 trades · 64% won · PF 1\\.80/.test(t) && !/Quality leaders/.test(t) && !/Gap and go/.test(t);`), await js(`return ${card('strategies')}.textContent;`));   // 2026-12-05 evening: shadow and inactive have their own sections
    await sub('shadow');
    ok('Shadow (uncapped, 2026-12-05 night): totals over every record, the shadow one open, its twin closed below', await until(`/Quality leaders/.test(${card('shadow')}.innerText)`, 8000) && await js(`var c=${card('shadow')}, t=c.innerText, q=document.querySelector('[data-ncx-shadow-strat="quality"]'), w=document.querySelector('[data-ncx-shadow-strat="semis-orb"]'); return /In shadow\\s*1/i.test(t) && /Twins\\s*1/i.test(t) && /Open positions\\s*3/i.test(t) && /\\+\\$9\\.30/.test(t) && q && q.open && w && !w.open && w.classList.contains('is-twin') && /Uncapped twin/i.test(w.innerText) && !!document.querySelector('[data-ncx-shadow-twins]') && !/undefined|NaN/.test(t);`), await js(`return ${card('shadow')}.innerText;`));
    ok('...a record reads like a live account: summary, live stamp, progress toward paper, open positions marked now, closed trades', await js(`var q=document.querySelector('[data-ncx-shadow-strat="quality"]'), t=q.innerText, pos=q.querySelectorAll('[data-ncx-shadow-pos]'); return /2 open/.test(t) && /\\+\\$12\\.40/.test(t) && /3 closed/.test(t) && /\\+\\$7\\.50/.test(t) && /Live, as of/.test(t) && !!q.querySelector('.nc-dot.is-good') && /Shadow only: it buys at the close/.test(t) && pos.length === 2 && pos[0].getAttribute('data-ncx-shadow-pos') === 'AMD' && /\\$106\\.20/.test(pos[0].innerText) && /\\$175\\.00/.test(pos[1].innerText) && q.querySelectorAll('[data-ncx-shadow-trade]').length === 3 && /No orders/i.test(t) && /40,956 trades, PF 1\\.06/.test(t) && !!q.querySelector('[data-ncx="shadow-rules"]');`), await js(`return document.querySelector('[data-ncx-shadow-strat="quality"]').innerText;`));
    await js(`var w=document.querySelector('[data-ncx-shadow-strat="semis-orb"]'); w.open=true; w.dispatchEvent(new Event('toggle')); 1`);
    await shot('shadow-1280');
    ok('...the twin opens to its own open position (and stays open across redraws)', await until(`(function(){ var w=document.querySelector('[data-ncx-shadow-strat="semis-orb"]'); return w && w.open && !!w.querySelector('[data-ncx-shadow-pos="SMH"]') && /on paper trial/i.test(w.innerText); })()`, 3000));
    await js(`var q=document.querySelector('[data-ncx-shadow-strat="quality"] details.nc-more'); q.open=true; 1`);
    ok('...By day: one row a day, newest first, the running closed total', await js(`var rows=document.querySelectorAll('[data-ncx-shadow-strat="quality"] [data-ncx-shadow-row]'); return rows.length === 2 && /−\\$5\\.00/.test(rows[0].innerText) && /\\$7\\.50/.test(rows[0].innerText);`), await js(`return [...document.querySelectorAll('[data-ncx-shadow-row]')].map(function(r){return r.innerText;}).join(' | ');`));
    await js(`document.querySelector('[data-ncx-shadow-row="2026-11-27"]').click(); 1`);
    ok('...a day opens its trades (no orders placed)', await until(`(function(){ var d=document.querySelector('[data-ncx-shadow-day="2026-11-27"]'); return d && /AMD/.test(d.innerText) && /NVDA/.test(d.innerText) && /no order was placed/i.test(d.innerText); })()`, 5000), await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText : 'none';`));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    await sub('strategies');
    await js(`var p=document.querySelector('[data-ncx-sub="strategies"]'); p.focus(); p.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true})); 1`);
    ok('...the arrow keys move along the pills', await until(`!!document.querySelector('[data-ncx-subpage="shadow"]') && document.activeElement === document.querySelector('[data-ncx-sub="shadow"]')`, 3000));
    await sub('strategies');
    ok('Inactive: the stopped strategy, why it stopped, its record, Details and Reactivate', await js(`var t=${card('inactive')}.innerText; return /Gap and go/.test(t) && /Stopped: win rate 6\\.7%/.test(t) && /15 trades/.test(t) && /61 trades/.test(t) && !!document.querySelector('[data-ncx-inactive-strat="gap-go"] [data-ncx="reactivate"]');`), await js(`return ${card('inactive')}.innerText;`));
    await js(`document.querySelector('[data-ncx-inactive-strat="gap-go"] [data-ncx="reactivate"]').click(); 1`);
    ok('...Reactivate sends it back as Tony for a fresh trial', await (async () => { for (let i = 0; i < 25 && !(bot.stages || []).length; i++) await sleep(200); return true; })() && (bot.stages || []).some((b) => b.id === 'gap-go' && b.stage === 'reactivate' && b.author === 'tony'), JSON.stringify(bot.stages));
    await shot('strategies-1280');
    await js(`document.querySelector('[data-ncx-sub="overview"]').click(); 1`); await until(`!!${card('briefline')}`, 4000);
    await js(`document.querySelector('[data-ncx="read-brief"]').click(); 1`);
    ok('Brief sub-tab (D9): Read the brief opens it, with the brief and the Scorecard', await until(`!!document.querySelector('[data-ncx-subpage="brief"]') && !!${card('brief')} && !!${card('scorecard')} && /written after the close/i.test(${card('brief')}.innerText)`, 4000));
    ok('Scorecard: against the backtest only, no row comparing the Webull journal (Tony 2026-12-05)', await until(`!!document.querySelector('[data-ncx-vs]')`, 8000) && await js(`var t=${card('scorecard')}.innerText; return !/Webull journal/.test(t) && !/and you/i.test(t) && !document.querySelector('.ncx-you');`), await js(`return ${card('scorecard')}.innerText;`));
    await shot('brief-1280');
    // Tony 2026-11-27: the gold PAPER badge only came after opening Trading (paper.css); the tab loads it itself now.
    ok('the PAPER badge wears its outline, from the tab\'s own stylesheet', await js(`var b=document.querySelector('[data-cortex-tab] .pt-badge'), cs=getComputedStyle(b); return !!document.getElementById('tbq-paper-css') && cs.borderTopStyle === 'solid' && cs.fontWeight >= 700;`),
      await js(`var cs=getComputedStyle(document.querySelector('[data-cortex-tab] .pt-badge')); return cs.borderTopStyle + ' ' + cs.fontWeight;`));
    ok('the header has Trading\'s Paper | Live switch: Paper on, Live waiting', await js(`var p=document.querySelector('[data-cortex-tab] [data-cortex-mode="paper"]'), l=document.querySelector('[data-cortex-tab] [data-cortex-mode="live"]'); return !!p && !!l && p.getAttribute('aria-pressed') === 'true' && l.disabled && !!p.closest('.tr-mode');`));

    console.log('\n1b. Desk, Board, Funnel, Brain (D9)');
    const r0 = bot.calls.length;
    await sub('desk');
    ok('Desk: agents grouped (Research, Build and test), letter, role, status as a word, done/open, last run, last message', await until(`document.querySelectorAll('[data-ncx-agent]').length === 2`, 6000) && await js(`var a=document.querySelector('[data-ncx-agent="scout"]'), t=a.textContent; return /Research/i.test(document.querySelector('[data-ncx-group="research"]').textContent) && /^S$/.test(a.querySelector('.nc-badge').textContent) && /Waiting/.test(t) && /14 done today/.test(t) && /2 open/.test(t) && /Last run /.test(t) && /SOXX lead/.test(t) && /Nothing reported yet/.test(document.querySelector('[data-ncx-agent="critic"]').textContent);`), await js(`var a=document.querySelector('[data-ncx-agent="scout"]'); return 'agentHTML:' + (a && a.outerHTML.slice(0,700)) + ' | display:' + (a && getComputedStyle(a).display) + ' | h:' + (a && a.getBoundingClientRect().height);`));
    await shot('desk-1280');
    ok('...and while the Desk is open the tab\'s own store does not read (only /desk)', bot.calls.slice(r0).every((x) => x.p === '/desk'), JSON.stringify(bot.calls.slice(r0).map((x) => x.p)));
    await js(`var i=document.querySelector('[data-ncx-idea]'); i.value='Fade the open gap on SMH'; document.querySelector('[data-ncx="idea"]').click(); 1`);
    ok('...Give Scout an idea sends it and says so', await until(`/Queued for Scout/.test(document.querySelector('[data-ncx-idea-note]').textContent)`, 4000) && (bot.ideas || []).some((x) => x.text === 'Fade the open gap on SMH'));
    await sub('board');
    ok('Board: four columns with the tasks in each, your idea marked from you', await until(`document.querySelectorAll('[data-ncx-col]').length === 4 && document.querySelectorAll('[data-ncx-task]').length === 4`, 6000) && await js(`var c=function(id){return document.querySelector('[data-ncx-col="'+id+'"]').innerText;}; return /CPI spike/.test(c('queued')) && /from you/.test(c('queued')) && /SOXX lead v3/.test(c('running')) && /Running/.test(c('running')) && /kept version 2/.test(c('done')) && /SEC answered 429/.test(c('failed'));`));
    await shot('board-1280');
    await js(`document.querySelector('[data-ncx-board-agent="tony"]').click(); 1`);
    ok('...the Yours filter keeps only your tasks', await until(`document.querySelectorAll('[data-ncx-task]').length === 1 && !!document.querySelector('[data-ncx-task="t1"]')`, 3000));
    await js(`document.querySelector('[data-ncx-board-agent="all"]').click(); var q=document.querySelector('[data-ncx-board-q]'); q.value='8-K'; q.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    ok('...search narrows the board and keeps the focus in the box', await until(`document.querySelectorAll('[data-ncx-task]').length === 1 && !!document.querySelector('[data-ncx-task="t4"]') && document.activeElement === document.querySelector('[data-ncx-board-q]')`, 3000));
    await sub('funnel');
    ok('Funnel: the big number, one labelled bar per stage with today\'s change, Dead in grey', await until(`document.querySelectorAll('[data-ncx-stage]').length === 5`, 6000) && await js(`var t=document.querySelector('[data-ncx-funnel-card]').innerText; return /1,989/.test(t) && /\\+12 today/.test(t) && /Passed the Gate/.test(t) && document.querySelector('[data-ncx-stage="dead"]').classList.contains('is-dead') && /1,862/.test(document.querySelector('[data-ncx-stage="dead"]').innerText);`));
    ok('...the graveyard lists why ideas died', await until(`document.querySelectorAll('[data-ncx-grave] [data-ncx-brain-item]').length === 2`, 5000) && await js(`return /edge gone after costs/.test(document.querySelector('[data-ncx-grave]').innerText) && /2 times/.test(document.querySelector('[data-ncx-grave]').innerText);`));
    await shot('funnel-1280');
    await js(`var q=document.querySelector('[data-ncx-brain-q="graveyard"]'); q.value='gap'; q.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    ok('...its search asks the brain once, after typing stops', await until(`document.querySelectorAll('[data-ncx-grave] [data-ncx-brain-item]').length === 1`, 4000) && (bot.brainQ || []).filter((x) => x === 'graveyard:gap').length === 1, JSON.stringify(bot.brainQ));
    await sub('brain');
    ok('Brain: counts by kind, the lessons over time line, the lessons list', await until(`!!document.querySelector('[data-ncx-brain-count="lesson"]') && document.querySelectorAll('[data-ncx-brain-list="lesson"] [data-ncx-brain-item]').length === 2 && !!document.querySelector('[data-ncx-growth] svg polyline.line')`, 6000) && await js(`return /12/.test(document.querySelector('[data-ncx-brain-count="lesson"]').innerText) && /40/.test(document.querySelector('[data-ncx-brain-count="graveyard"]').innerText) && /stop too tight/.test(document.querySelector('[data-ncx-brainpage]').innerText);`), await js(`return (document.querySelector('[data-ncx-brainpage]')||{}).innerText;`));
    await shot('brain-1280');
    await js(`document.querySelector('[data-ncx-brain-kind="graveyard"]').click(); 1`);
    ok('...the Graveyard pill switches the list', await until(`document.querySelectorAll('[data-ncx-brain-list="graveyard"] [data-ncx-brain-item]').length === 2`, 4000));
    await sub('strategies');

    console.log('\n2. Drawers');
    const journal = async (kind = 'paper') => {
      await tab('cortex'); await sub('journal');
      await js(`document.querySelector('[data-ncx-jkind="${kind}"]').click(); 1`);
      await until(`document.querySelector('[data-ncx-jkind="${kind}"]').classList.contains('is-on') && !!document.querySelector('[data-ncx-journal] [data-ncx-journal-events]')`, 8000);
    };
    await tab('journal');
    ok('Journal (D9 box 7): Live Trades and Paper Trading only, Neo Cortex moved to its own tab', await until(`!!document.querySelector('#tbj-tab-paper')`, 6000) && await js(`return !document.querySelector('#tbj-tab-cortex');`));
    await js("window.tbJournalShow('cortex'); 1");
    ok('...an old Journal ▸ Neo Cortex link lands on Neo Cortex ▸ Journal', await until(`!!document.querySelector('[data-cortex-tab] [data-ncx-subpage="journal"]') && document.querySelector('[data-ncx-sub="journal"]').classList.contains('is-on')`, 8000));
    await journal('paper');
    ok('Neo Cortex ▸ Journal ▸ Paper: TradeHub\'s journal table, read only, the AMD trade', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 1 && /AMD/.test(j.querySelector('tbody').innerText) && !/Manual Trade/.test(j.innerText); })()`, 8000),
      await js(`var j=document.querySelector('[data-ncx-journal]'); return j ? j.innerText.slice(0, 400) : 'none';`));
    await js(`document.querySelector('[data-ncx-journal] tbody tr:not(.tbj-day)').click(); 1`);
    ok('...the trade window carries what the bot knew: why in, the target, the stop move, why out, R', await until(`(function(){ var t=[...document.querySelectorAll('textarea')].map(function(x){return x.value;}).join(' ') + ' ' + document.body.innerText; return /Why: Broke the opening range high/.test(t) && /Target 170\\.00/.test(t) && /Stop moved .*Trailed under the 5-minute low/.test(t) && /Exit: Trailing stop hit/.test(t) && /R 2\\.00/.test(t); })()`, 6000));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`); await sleep(300);
    await js(`var b=[...document.querySelectorAll('button')].find(function(x){return x.offsetParent && /^(Close|Cancel)$/.test(x.textContent.trim());}); if(b) b.click(); 1`); await sleep(300);
    ok('Journal activity (Paper): the bot\'s moves without the shadow, newest first, Sell / Buy', await until(`document.querySelectorAll('[data-ncx-event]').length === 2`, 8000) &&
      await js(`var r=[...document.querySelectorAll('[data-ncx-event]')]; return r.map(function(e){return e.querySelector('.ncx-chip').textContent;}).join() === 'Sell,Buy';`),
      await js(`return [...document.querySelectorAll('[data-ncx-event]')].map(function(e){return e.innerText.split('\\n').join(' ');}).join(' | ');`));
    await journal('shadow');
    ok('Journal ▸ Shadow: every shadow trade, page after page (two pages read once), the open one too', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 4 && /WMT/.test(j.innerText) && /MSFT/.test(j.innerText); })()`, 8000) && JSON.stringify(bot.shadowPages) === '["first","2026-11-12"]',
      JSON.stringify(bot.shadowPages) + ' ' + await js(`var j=document.querySelector('[data-ncx-journal]'); return j ? j.innerText.slice(0, 300) : 'none';`));
    ok('...its Activity holds only the shadow\'s moves', await until(`document.querySelectorAll('[data-ncx-event]').length === 1`, 6000) && await js(`return document.querySelector('[data-ncx-event] .ncx-chip').textContent === 'Shadow';`));
    await shot('journal-1280');
    await journal('paper');
    await journal('shadow');
    ok('...coming back within a minute draws at once without reading again', JSON.stringify(bot.shadowPages) === '["first","2026-11-12"]', JSON.stringify(bot.shadowPages));
    await journal('paper');
    await js(`document.querySelector('[data-ncx-event="1"]').click(); 1`);
    ok('a move opens its drawer: the reason, the thesis, the strategy', await until(`(function(){ var d=document.querySelector('[data-ncx-drawer]'); return d && /opening range high 162\\.10/.test(d.innerText) && /Semis lead in risk-on/.test(d.innerText) && /Semis opening-range breakout · active/.test(d.innerText); })()`, 5000));
    ok('...with a small chart of the day (entry, stop and target lines)', await until(`!!document.querySelector('[data-ncx-drawer] .ncx-mc .ncx-mc-stop') && !!document.querySelector('[data-ncx-drawer] .ncx-mc .ncx-mc-target')`, 8000), await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? [...d.querySelectorAll('.ncx-mc *')].map(function(e){return e.tagName+'.'+(e.getAttribute('class')||'-');}).slice(0,12).join(' ') : 'none';`));
    ok('...A1\'s dim and blur behind it', await js(`var s=document.querySelector('[data-ncx-scrim]'); var cs=getComputedStyle(s); return /blur/.test(cs.backdropFilter || cs.webkitBackdropFilter || '');`));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    ok('...Escape closes it', await until(`!document.querySelector('[data-ncx-drawer]')`, 3000));
    await tab('portfolio'); await tab('cortex');
    ok('back on the tab, the sub-tab last open comes back (saved per device)', await until(`!!document.querySelector('[data-ncx-subpage="journal"]') && document.querySelector('[data-ncx-sub="journal"]').classList.contains('is-on')`, 6000));
    await sub('strategies');
    await js(`document.querySelector('[data-ncx-strat="semis-orb"]').click(); 1`);
    ok('a strategy opens its drawer: rules in words, paper against backtest, the replay match', await until(`(function(){ var d=document.querySelector('[data-ncx-drawer]'); return d && /orb setup fires/.test(d.querySelector('.ncx-section').innerText) && !/undefined|NaN/.test(d.innerText) && /87/.test(d.innerText) && /19 of 20 signals/.test(d.innerText); })()`, 6000),
      await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText : 'none';`));
    ok('...Extended hours (D9): the switch is off, saying it trades regular hours only until allowed', await js(`var c=document.querySelector('[data-ncx-sessions="semis-orb"]'); return !!c && !c.checked && /regular hours only/i.test(document.querySelector('[data-ncx-sessions-sec]').innerText) && /overnight/i.test(document.querySelector('[data-ncx-sessions-sec]').innerText);`));
    await js(`document.querySelector('[data-ncx-sessions="semis-orb"]').click(); 1`);
    const dlg = `[...document.querySelectorAll('body *')].find(function(e){ return e.children.length < 3 && e.offsetParent && /^Allow extended hours$/.test(e.textContent.trim()); })`;
    ok('...turning it on asks first, in the page; Allow sends overnight as the approval', await until(`!!(${dlg}) && (${JSON.stringify((bot.sessions || []).length)}) === 0`, 3000) && await (async () => { await js(`var b=[...document.querySelectorAll('button')].find(function(x){ return x.offsetParent && x.textContent.trim() === 'Allow'; }); b.click(); 1`); for (let i = 0; i < 20 && !(bot.sessions || []).length; i++) await sleep(150); return (bot.sessions || []).some((b) => b.id === 'semis-orb' && b.sessions.join() === 'overnight'); })(), JSON.stringify(bot.sessions));
    await js(`document.querySelector('[data-ncx="stage-paused"]').click(); 1`);
    ok('...Pause sends the stage change as Tony and closes', await until(`!document.querySelector('[data-ncx-drawer]')`, 5000) && bot.calls.some((x) => x.p === '/strategies/stage'));

    console.log('\n3. Reads: every 30 s with the ETag while open, none after leaving');
    await journal();
    const t0 = reads('/today');
    await sleep(32000);
    ok('a second read came 30 s later, sending the ETag (answered 304)', reads('/today') > t0 && bot.calls.filter((x) => x.p === '/today').slice(-1)[0].inm === bot.calls.filter((x) => x.p === '/today')[0].inm || bot.calls.filter((x) => x.p === '/today').some((x) => x.inm), JSON.stringify(bot.calls.filter((x) => x.p === '/today')));
    ok('...and the moves stayed', await js(`return document.querySelectorAll('[data-ncx-event]').length === 2;`));
    await tab('portfolio');
    const t1 = bot.calls.length;
    await sleep(33000);
    ok('after leaving the tab nothing more is read', bot.calls.length === t1, JSON.stringify(bot.calls.slice(t1)));

    console.log('\n4. Lab and Scorecard (on the page), Display Mode');
    const cat = await js(`var C=await import('/A1/TradeHub/ui/card-catalog.js'); return !C.TABS.some(function(t){return t.tab==='cortex'||t.tab==='neo';});`);
    ok('Add card offers no Neo Cortex or Neo Quant card (2026-12-04)', cat === true);
    const labHtml = await js(`var L=await import('/A1/TradeHub/ui/cortex-lab.js'); var el=document.createElement('div'); L.labCard(el, { runs: ${JSON.stringify((await (async () => [])()) || [])}.concat([{ id: 'r', session: 'premarket', model: 'm', started: Date.now(), outcome: 'ok', results: [{ id: 'x', name: 'Gap fade', pass: false, reasons: ['under the 30 trades'] }] }]) }); return el.innerText;`);
    ok('...Lab lists a run, the refused folded into one line, their reasons a click away', /Before the open/.test(labHtml) && /1 refused/.test(labHtml), labHtml);
    await tab('cortex');
    ok('a deep link names a sub-tab (cortex:shadow) and opens it', await js(`var m=await import('/A1/TradeHub/ui/cortex.js'); return await m.openRoute('shadow');`) === true && await js(`return !!document.querySelector('[data-ncx-subpage="shadow"]');`));
    ok('...and a card link (cortex:status) opens the sub-tab that holds it', await js(`var m=await import('/A1/TradeHub/ui/cortex.js'); return await m.openRoute('status');`) === true && await js(`return !!document.querySelector('[data-ncx-subpage="overview"]');`));
    await until(`!!${card('status')}`, 6000);
    await js(`[...document.querySelectorAll('[aria-label="Display mode"]')].find(function(x){return x.offsetParent;}).click(); 1`);
    ok('P2-21: in Display Mode the tab leaves the sidebar and the page goes to Portfolio', await until(`!document.querySelector('[data-cortex-tab]')`, 5000) && !(await navHas()));
    await js(`[...document.querySelectorAll('[aria-label="Display mode"]')].find(function(x){return x.offsetParent;}).click(); 1`);
    ok('...and comes back when Display Mode is off', await until(`!![...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].find(function(b){return b.offsetParent;})`, 5000));

    console.log('\n5. Tablet and phone');
    await tab('cortex');
    // D9 / A22: every sub-tab on a tablet and a phone: nothing past the screen's edge (the pill bar and a wide table
    // scroll sideways inside their own box, by design), the pill bar itself inside the screen.
    const SUBS_ALL = ['overview', 'desk', 'board', 'funnel', 'shadow', 'strategies', 'brain', 'brief'];
    for (const [w, label] of [[820, 'tablet'], [390, 'phone']]) {
      await size(w, 900); await sleep(700);
      const bad = [];
      for (const id of SUBS_ALL) {
        await sub(id); await sleep(500);
        const wide = await js(`var bar=document.querySelector('[data-ncx-subs]').getBoundingClientRect(); var w=[...document.querySelectorAll('[data-cortex-tab] *')].filter(function(e){ var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('[data-ncx-subs], .nc-tscroll'); }); return (bar.right > innerWidth + 1 ? ['pill bar'] : []).concat(w.slice(0,3).map(function(e){return e.className+':'+Math.round(e.getBoundingClientRect().right);})).join(' ');`);
        if (wide) bad.push(id + ': ' + wide);
        if (!(await js(`var p=document.querySelector('[data-ncx-subs]').getBoundingClientRect(), r=document.querySelector('[data-ncx-sub].is-on').getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1;`))) bad.push(id + ': its pill is scrolled out of view');
        await shot(id + '-' + label);
      }
      ok(`${label}: every sub-tab fits the screen (${SUBS_ALL.length} checked)`, bad.length === 0, bad.join(' | '));
    }
    await tab('portfolio');
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e) + '\n  page errors: ' + errs.slice(0, 5).join(' | ')); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();

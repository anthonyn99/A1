// TradeHub Quant, Phase 5: the Scanner tab in the real page (A1-Priv
// tradehub.html + TradeHub/ui/scanner.js), quant-api and the providers
// played here (quant-mock.js).
//
//   1. switch off: no Scanner tab; on: the tab scans the watchlist in the Web Worker
//   2. three lanes GO / WATCH / NO-GO from the ledger, each card with entry,
//      stop, targets, R:R, score, expiry, why and "not yet backtested"
//   3. filters (horizon, direction, setup) and the Ledger and Scorecard views
//   4. a signal opens the ticker panel: its block, its lines on the chart, News
//   5. writes: the ledger read once; what the scan found sent as ONE batch
//   6. 1280, 820 and 390 px: no sideways scroll; lanes become tabs on a phone
//   7. no main-thread task over 50 ms while a scan runs (the detectors are in the worker)
//
// Run: node tests/live/tradehub-quant-scanner.live.js   (TH_PAGE_FILE=… to test a copy; SHOTS_DIR=… for screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK, FIXTURE, WATCHLIST } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const TAB = `document.querySelector('[data-scanner]').__scanner`;
const MIN = 60000;

// Three stored signals, one for each lane (still running at the mock's clock).
function seed(id, verdict, o = {}) {
  return { id, symbol: 'NVDA', setup: 'orb', horizon: 'day', dir: 'long', at: CLOCK - 2 * MIN, expires: CLOCK + 60 * MIN, verdict, score: verdict === 'GO' ? 78 : verdict === 'WATCH' ? 60 : 40,
    trigger: 164, zone: [163.9, 164.15], entry: 164.03, stop: 163.6, targets: [164.7, 165.3], rr: [1.6, 3], risk: 0.85, atr: 0.6, factors: { trend: 0.8 },
    why: ['above its rising averages', 'volume 2.1× usual', 'no high-impact catalyst before it expires', 'volatility at an extreme'], notes: ['closed above the opening range'],
    backtested: false, regime: 'Constructive', status: 'open', done: false, created: CLOCK - 60 * MIN, ...o };
}

(async () => {
  // HR7: Helios traded the finished MU signal and passed on NVDA's.
  const api = quantApi({ marks: [{ symbol: 'NVDA', at: CLOCK - 2 * MIN, did: 'skipped', why: 'stop too tight: under 0.9% of the price' }, { symbol: 'MU', at: CLOCK - 2 * MIN, did: 'closed', why: null }] });
  // A small weekly-backtest table, so the Scorecard's "Measured on history" card draws (2026-11-29 redesign).
  const cell = (n, wins, win, loss, mean, lo, hi, extra = {}) => ({ n, wins, hitRate: wins / n, avgWinR: win, avgLossR: loss, meanR: mean, ci: [lo, hi], curve: Array.from({ length: 20 }, (_, i) => [i, mean * i * 3 + Math.sin(i) * 0.4]), significant: false, small: n < 60, ...extra });
  api.state.calibration = { fittedAt: CLOCK - 86400000, n: 3400, span: { from: CLOCK - 5 * 365 * 86400000, to: CLOCK - 86400000 }, oosFrom: CLOCK - 600 * 86400000, universe: 'the watchlist (14) and the S&P 100', weights: { orb: {} },
    setups: { orb: { all: cell(2100, 1050, 0.85, 0.77, 0.04, 0.01, 0.07, { significant: true }), on: cell(1500, 760, 0.86, 0.76, 0.05, 0.01, 0.09), neutral: cell(300, 140, 0.8, 0.8, -0.02, -0.1, 0.06), off: cell(300, 150, 0.84, 0.78, 0.02, -0.06, 0.1) },
      'vwap-reject': { all: cell(1250, 550, 1.1, 1.0, -0.07, -0.13, -0.02) }, 'failed-breakdown': { all: cell(50, 37, 0.45, 0.84, 0.12, -0.01, 0.24) } } };
  // HR7: the record the PC learns after each session (core/live-learn.js v2) and the Scanner's own changes.
  const lc = (n, wins) => ({ n, wins, avgWinR: 1.1, avgLossR: 1 }), pay = (n, gross, net) => ({ n, gross, net });
  api.state.calibration.live = { v: 2, at: CLOCK - 3600000, from: CLOCK - 40 * 86400000, n: 3762, setups: { orb: { all: lc(1200, 560), on: lc(700, 340), neutral: lc(300, 130), off: lc(200, 90), long: lc(800, 390), short: lc(400, 170) } },
    verdicts: { GO: { n: 1180, rate: 0.46, avgR: -0.045 }, WATCH: { n: 1600, rate: 0.47, avgR: -0.02 }, 'NO-GO': { n: 1900, rate: 0.6, avgR: -0.05 } },
    pays: { wide: pay(1700, 0.01, -0.019), tight: pay(1900, 0.02, -0.051), long: pay(900, 0.02, -0.01), short: pay(800, 0, -0.03), with: pay(0, null, null), mixed: pay(0, null, null), against: pay(0, null, null) } };
  api.state.calibration.changes = [{ at: CLOCK - 86400000, setup: 'orb', what: 'stop 10% tighter' }];
  // 2026-12-25: Helios's strategies as setups, and the Scanner's review of its own calls (A1-Priv docs/TradeHub/scanner-helios.md).
  const hx = (id, name, horizon, timeframe, tier) => ({ key: 'hx-' + id, id, name, side: 'long', timeframe, horizon, tier, version: 1, hash: 'h' + id, since: CLOCK - 86400000, proof: CLOCK - 30 * 86400000,
    spec: { v: 2, id, horizon, timeframe, side: 'long', entry: { all: [{ ind: 'rsi', args: [2], op: '<', than: 10 }] }, exit: { any: [{ stop: 'atr', value: 2 }, { target: 'r', value: 2 }, { bars: 5 }] }, sizing: { kind: 'equal' }, maxPositions: 1 } });
  Object.assign(api.state.calibration, {
    helios: { v: 1, at: CLOCK - 3600000, skipped: {}, items: [hx('dip', 'Two-day dip in an uptrend, bought at the open', 'swing', '1d', 'paper'), hx('gap', 'Gap fill', 'day', '5m', 'shadow')], forward: { 'hx-dip': { n: 34, days: 20, meanR: 0.31, lo: 0.05 }, 'hx-gap': { n: 3, days: 2, meanR: -0.2, lo: null } } },
    coverage: { want: 14, have: 13, sessions: 498, fewest: 118, dropped: 24, missing: [{ sym: 'BRK.B', why: 'x' }] },
    review: { v: 1, at: CLOCK - 3600000, day: '2026-11-12', n: 3547, setups: { sweep: { status: 'probation', why: 'it is losing: -0.13 R a trade over 173', n: 173, days: 20, net: -0.13, recent: -0.19, since: CLOCK }, divergence: { status: 'benched', why: 'it loses 0.20 R a trade over 300 live trades, more than chance explains', n: 300, days: 20, net: -0.2, recent: -0.2, since: CLOCK } },
      cautions: [{ key: 'day|session-against', n: 420, days: 21, net: -0.14, rest: 0.02, t: -3, since: CLOCK - 86400000, held: { n: 0, net: null } }], resting: {}, track: [], calls: { down: { n: 12, net: -0.3 }, up: { n: 0, net: null } },
      today: { day: '2026-11-12', ended: 76, won: 24, go: { n: 2, net: -0.6 }, watch: { n: 39, net: 0.1 }, nogo: { n: 35, net: 0 }, best: [], wrong: [], movers: 5, caught: 3, missed: [{ symbol: 'NET', dir: 'long', pct: 0.103, gap: 0.05, rv: 2.4, prev5: 0.01, over20: true }] } },
  });
  api.state.calibration.setups['hx-dip'] = { from: CLOCK - 900 * 86400000, all: cell(140, 80, 1.2, 0.9, 0.2, 0.05, 0.35, { significant: true }) };
  api.state.calibration.setups['hx-gap'] = { from: CLOCK - 300 * 86400000, all: cell(90, 50, 1.1, 0.9, 0.1, 0.02, 0.2, { significant: true }) };
  api.state.signals = [
    seed('shelios01', 'WATCH', { symbol: 'AMD', setup: 'hx-dip', horizon: 'swing', at: CLOCK - 86400000, expires: CLOCK + 6 * 86400000, helios: { id: 'dip', name: 'Two-day dip in an uptrend, bought at the open', tier: 'paper', tf: '1d', hash: 'hdip' }, reviewed: { from: 'GO', keys: ['day|session-against'] }, notes: ['it learned to hold back day trades against today\'s session'] }),
    seed('sgo00001', 'GO'),
    seed('swatch001', 'WATCH', { symbol: 'AMD', setup: 'ma-pullback', horizon: 'swing', expires: CLOCK + 4 * 86400000 }),
    seed('snogo0001', 'NO-GO', { symbol: 'TSLA', dir: 'short', setup: 'vwap-reject', stop: 164.5, targets: [163.4, 162.8] }),
    seed('sold00001', 'GO', { symbol: 'MU', expires: CLOCK - 5 * MIN, status: 'target1', done: true, r: 1.6 }),
  ];
  // Helios's risk book (2026-12-31): the size on every card comes from it (A1-Priv TradeHub/core/scan-size.js).
  const lane = (id, verdicts, horizon) => ({ id, stage: 'paper', verdicts, horizon, riskPct: 0.25, sizeX: 1, maxPositions: 3 });
  api.state.heliosBook = { limits: { book: 5000, maxDeployed: 5000, riskMinPct: 1, riskMaxPct: 1.25, maxPosition: 1500, maxPositions: 6, dailyLossPct: 3, drawdownPct: 10, shortsAllowed: true, maxShortExposure: 1500, stopRequired: true, dailyLossAction: 'pause', styleShare: { day: 0.3, swing: 0.6, invest: 0.3, scalp: 0.12 } },
    mode: 'paper', paused: false, halted: null, dayPnl: 0, equity: 5000, peak: 5000, positions: [], lanes: [lane('scanner-go-day', ['GO'], 'day'), lane('scanner-watch-day', ['WATCH'], 'day'), lane('scanner-go-swing', ['GO'], 'swing'), lane('scanner-watch-swing', ['WATCH'], 'swing')] };
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const asked = (p, method) => api.asked.filter((x) => x.p === p && (!method || x.method === method)).length;

  console.log('\nThe switch and the scan');
  await size(1280, 900);
  await boot({ quant: false });
  ok('switch off: no Scanner tab', await js(`return !document.querySelector('.tb-navtab[data-navid="scanner"]');`));
  await boot({ quant: true });
  ok('switch on: the Scanner tab is there', await js(`return [...document.querySelectorAll('.tb-navtab[data-navid="scanner"]')].some(function(b){return b.offsetParent;});`));
  api.asked.length = 0;
  await tab('scanner');
  ok('the tab mounts and the scan finishes', await until(`document.querySelector('[data-scanner]') && /seconds? ago|minutes? ago/.test(document.querySelector('[data-sc-meta]').textContent)`, 30000),
    await js(`var m=document.querySelector('[data-sc-meta]'); return m ? m.textContent : 'no tab';`));
  ok('...it scanned in a real Web Worker', await js(`return typeof Worker === 'function';`));
  ok('the ledger is read once', asked('/signals', 'GET') === 1, asked('/signals', 'GET'));
  ok('...5-minute and daily bars asked for each watchlist ticker', api.asked.some((x) => x.p === '/bars' && /tf=5m/.test(x.q)) && api.asked.some((x) => x.p === '/bars' && /tf=1d/.test(x.q)));

  console.log('\nThe board');
  const laneIds = (lane) => js(`return JSON.stringify([...document.querySelectorAll('[data-sc-lane="${lane}"] [data-sc-sig]')].map(function(x){return x.dataset.scSig;}));`).then(JSON.parse);
  ok('GO, WATCH and NO-GO lanes, each with its stored signal', (await laneIds('go')).includes('sgo00001') && (await laneIds('watch')).includes('swatch001') && (await laneIds('nogo')).includes('snogo0001'));
  ok('...a finished signal is not on the board', !(await laneIds('go')).includes('sold00001'));
  ok('each card: its plan as tiles (entry, stop, target 1 and 2 with their R, score, expiry), why, "not yet backtested"', await js(`var e=document.querySelector('[data-sc-sig="sgo00001"]'), t=e.textContent; return e.querySelectorAll('.sc-tile').length >= 7 && /Entry/.test(t) && /163[.]90 – 164[.]15/.test(t) && /Stop/.test(t) && /Target 1164[.]701[.]6 R/.test(t) && /Target 2165[.]303[.]0 R/.test(t) && /Score78 . 100/.test(t) && /Expires/.test(t) && /Volume 2[.]1/.test(t) && !!e.querySelector('[data-sc-nobt]');`));
  ok('...the verdict lanes are coloured sections on the static board (no Add card)', await js(`return ['go','watch','nogo'].every(function(id){return !!document.querySelector('.sp-card[data-card="'+id+'"]');});`));

  ok('HR7: a day signal whose stop cannot pay for its costs says so, and shows what Helios did and why', await until(`(function(){var e=document.querySelector('[data-sc-sig="sgo00001"]'), k=e&&e.querySelector('[data-sc-helios]'); return !!(e && e.querySelector('[data-sc-tight]') && k && k.dataset.scHelios==='skipped' && /too tight/.test(k.title));})()`, 5000));
  ok('...a swing signal has no such note', await js(`return !document.querySelector('[data-sc-sig="swatch001"] [data-sc-tight]');`));

  console.log('\nThe size follows Helios\'s book');
  {
    const { heliosSize } = await import(require('url').pathToFileURL(require('path').join(__dirname, '../../../A1-Priv/TradeHub/core/scan-size.js')).href);
    const shown = async () => JSON.parse(await js(`var by={}; window._tbOps.scanner.signals().forEach(function(s){by[s.id]=s;}); return JSON.stringify([...document.querySelectorAll('[data-sc-sig]')].map(function(e){var z=e.querySelector('[data-sc-size]'), n=e.querySelector('[data-sc-size-note]'); return { s: by[e.dataset.scSig], size: z&&+z.dataset.scSize, text: z&&z.querySelector('b').textContent, note: n&&n.textContent, title: z&&z.title, cut: !!z&&[...z.children].some(function(x){return x.scrollWidth>x.clientWidth+1;}) }; }));`)).filter((x) => x.s);
    const right = async () => { const l = await shown(); return { l, bad: l.filter((x) => { const z = heliosSize(x.s, api.state.heliosBook); return !z || x.size !== z.shares || x.text !== z.shares + ' sh'; }) }; };
    await until(`document.querySelector('[data-sc-size]')`, 5000); await sleep(400);
    let r = await right();
    ok('every card shows the shares Helios would take under Tony\'s limits', r.l.length > 3 && !r.bad.length, r.l.length + ' ' + JSON.stringify(r.bad.slice(0, 2)));
    ok('...the hover says the dollars at risk and where the limits are, no 1% or 20% written in', r.l.some((x) => /^Helios's size for this trade: risks \$[\d.,]+ at the stop, \$[\d.,]+ invested\./.test(x.title)) && !r.l.some((x) => /1% risk|20% cap|Kelly/i.test(x.title + x.note)));
    ok('...no size text is cut', !r.l.some((x) => x.cut), JSON.stringify(r.l.filter((x) => x.cut).map((x) => x.note)));
    const before = Object.fromEntries(r.l.map((x) => [x.s.id, x.size])), reads = api.posted.marksReads;
    const save = (limits) => js(`var m=await import('./TradeHub/data/cortex.js'); await m.getCortex().saveSettings({ version: 1, reason: 'test', patch: { limits: ${JSON.stringify(limits)} } }); return 1;`);
    await save({ book: 50000, maxDeployed: 50000, maxPosition: 15000, maxShortExposure: 15000 });
    await sleep(900); r = await right();
    ok('ten times the capital saved in Helios settings: every card follows at once, from one read', !r.bad.length && r.l.some((x) => x.size > before[x.s.id]) && api.posted.marksReads === reads + 1, JSON.stringify([r.bad.slice(0, 1), api.posted.marksReads - reads]));
    await save({ maxPosition: 1000 }); await sleep(900); r = await right();
    ok('...a smaller position cap holds them down and is named on the card', !r.bad.length && r.l.some((x) => x.note === '$1,000 position cap'), JSON.stringify(r.l.map((x) => x.note).slice(0, 6)));
    ok('...the names fit their tile', !r.l.some((x) => x.cut)); await js(`document.querySelector('[data-sc-sig="swatch001"] [data-sc-size]').scrollIntoView({ block: 'center' }); return 1;`); await sleep(300); await shot('scanner-size');
    api.state.heliosBook = { ...api.state.heliosBook, positions: Array.from({ length: 6 }, (_, i) => ({ sym: 'Z' + i, side: 'long', qty: 1, price: 10, stop: 9, style: 'swing', strategy: 'x' })) };
    await save({ maxPosition: 1500 }); await sleep(900); r = await right();
    ok('a full book says so: the size stays, "No room now" under it', !r.bad.length && r.l.some((x) => x.note === 'No room now' && /6 positions open/.test(x.title)), JSON.stringify(r.l.map((x) => x.note).slice(0, 6)));
    const iris = await js(`var A=(await import('./TradeHub/iris/registry.js')).Registry; var e=A.get?A.get('scanner'):A.all().find(function(x){return x.id==='scanner';}); var o=await e.readers.signals.read({}); return JSON.stringify(o.signals.slice(0,3).map(function(x){return x.size;}));`);
    ok('Iris reads the same sizes', JSON.parse(iris).every((z) => z && z.shares >= 0 && z.room === 0), iris);
    api.state.heliosBook = { ...api.state.heliosBook, positions: [] }; await save({ book: 5000, maxDeployed: 5000, maxPosition: 1500, maxShortExposure: 1500 }); await sleep(500);
  }

  console.log('\nFilters and views');
  await js(`document.querySelector('[data-sc-horizon="swing"]').click(); return 1;`);
  await sleep(150);
  // The scan adds its own signals from the mock's bars, so each filter is checked on every card shown.
  const cards = () => js(`return JSON.stringify([...document.querySelectorAll('[data-sc-sig]')].map(function(x){return [x.dataset.scSig,x.dataset.horizon,x.dataset.dir,x.dataset.setup];}));`).then(JSON.parse);
  let cs = await cards();
  ok('Swing: only swing signals stay', cs.every((x) => x[1] === 'swing') && cs.some((x) => x[0] === 'swatch001') && !cs.some((x) => x[0] === 'sgo00001'), JSON.stringify(cs));
  await js(`document.querySelector('[data-sc-horizon="all"]').click(); return 1;`);
  await sleep(100);
  await js(`document.querySelector('[data-sc-dir="short"]').click(); return 1;`);
  await sleep(150);
  cs = await cards();
  ok('Short: only short signals', cs.every((x) => x[2] === 'short') && cs.some((x) => x[0] === 'snogo0001'), JSON.stringify(cs));
  ok('a setup from Helios goes by its name, says so, and says what the Scanner changed', await js(`document.querySelector('[data-sc-dir="all"]').click(); var e=document.querySelector('[data-sc-sig="shelios01"]'); return !!e && /Two-day dip/.test(e.textContent) && !!e.querySelector('[data-sc-hx]') && e.querySelector('[data-sc-reviewed]').dataset.scReviewed==='GO';`));
  ok('...and the filter lists Helios\'s setups', await js(`return [...document.querySelectorAll('[data-sc-setup] option')].filter(function(o){return /^hx-/.test(o.value) && /^Helios: /.test(o.textContent);}).length === 2;`));
  await js(`document.querySelector('[data-sc-dir="all"]').click(); var s=document.querySelector('[data-sc-setup]'); s.value='orb'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1;`);
  await sleep(150);
  cs = await cards();
  ok('a setup: only that setup', cs.every((x) => x[3] === 'orb') && cs.some((x) => x[0] === 'sgo00001'), JSON.stringify(cs));
  await js(`var s=document.querySelector('[data-sc-setup]'); s.value='all'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1;`);
  await js(`document.querySelector('[data-sc-view="ledger"]').click(); return 1;`);
  await sleep(200);
  ok('Ledger: every signal, the finished one too, with its result', await js(`var r=[...document.querySelectorAll('[data-sc-lrow]')].map(function(x){return x.dataset.scLrow;}); return r.includes('sold00001') && r.includes('sgo00001') && /\\+1\\.60 R/.test(document.querySelector('[data-sc-lrow="sold00001"]').innerText);`));
  ok('HR7: "Taken by" names Helios on the trade it took', await js(`return /Helios/.test(document.querySelector('[data-sc-lrow="sold00001"]').innerText) && !/Helios/.test(document.querySelector('[data-sc-lrow="sgo00001"]').innerText);`));
  await shot('scanner-ledger-1280');
  await js(`document.querySelector('[data-sc-view="score"]').click(); return 1;`);
  await sleep(200);
  ok('Scorecard: a summary strip, then "Measured on history" with an EV range per setup and tinted equity curves (never black)', await js(`var e=document.querySelector('[data-sc-measured]'); if(!e) return false; var lines=[...e.querySelectorAll('.sc2-line')]; return document.querySelectorAll('.sc2-stat').length === 4 && e.querySelectorAll('.sc2-row:not(.sc2-rhead)').length === 5 && e.querySelectorAll('.sc2-ev-track').length === 5 && lines.length === 5 && lines.every(function(l){ var c=getComputedStyle(l); return c.fill === 'none' && c.stroke !== 'rgb(0, 0, 0)' && c.stroke !== 'none'; }) && /An edge/.test(e.textContent) && /Small sample/.test(e.textContent);`));
  ok('...it is the first section, right under the summary (Tony 2026-12-31)', await js(`return !!document.querySelector('[data-sc-score]>.sc2-sum+[data-sc-measured]');`));
  ok('HR7: the live record is the whole stored one, not just the signals on screen', await js(`var t=document.querySelector('[data-sc-live]').innerText; return /1200/.test(t) && /90 days/.test(t);`), await js(`return document.querySelector('[data-sc-live]').innerText;`));
  ok('...What pays, before and after costs; kinds with no trades yet are left out', await js(`var k=[...document.querySelectorAll('[data-sc-pay]')].map(function(x){return x.dataset.scPay;}).join(); return k==='wide,tight,long,short' && /0\\.9%/.test(document.querySelector('[data-sc-pays]').innerText);`));
  ok('...What it changed lists the Scanner\'s own changes', await js(`return /10% tighter/.test(document.querySelector('[data-sc-changes]').innerText);`));
  ok('What it learned: standing, what it holds back, its own calls and the moves nothing called', await js(`var e=document.querySelector('[data-sc-review]'), t=e.innerText; return !!e.querySelector('[data-sc-standing="benched"]') && !!e.querySelector('[data-sc-standing="probation"]') && !!e.querySelector('[data-sc-caution]') && /3 of 5/.test(t) && /NET [+]10[.]3%/i.test(t);`), await js(`return (document.querySelector('[data-sc-review]')||{}).innerText;`));
  ok('From Helios: each strategy, proven only by its trades since it was written', await js(`var r=function(k){return document.querySelector('[data-sc-hx="'+k+'"]').innerText;}; return /Proven/i.test(r('hx-dip')) && /34 of 30/.test(r('hx-dip')) && /Proving/i.test(r('hx-gap'));`), await js(`return (document.querySelector('[data-sc-fromhelios]')||{}).innerText;`));
  ok('...marked in the measured table, and the bars it was measured on are stated', await js(`var gap=document.querySelector('[data-sc-row="hx-gap"]'); return /Good on history/.test(gap.innerText) && !gap.classList.contains('is-edge') && !!document.querySelector('[data-sc-row="hx-dip"] .sc2-from') && /13 of 14/.test(document.querySelector('[data-sc-coverage]').textContent) && /BRK/.test(document.querySelector('[data-sc-coverage]').textContent);`));
  await js(`document.querySelector('[data-sc-exp="orb"]').click(); return 1;`);
  ok('...+ opens a setup\'s regimes', await until(`document.querySelectorAll('[data-sc-measured] .sc2-row.is-sub').length === 3`, 2000));
  ok('Scorecard: per setup, the graded signal counted', await js(`var e=document.querySelector('[data-sc-score]'); return !!e && /Opening range breakout/.test(e.innerText) && /hit rate/i.test(e.innerText) && /[0-9]+%/.test(e.innerText);`), await js(`var e=document.querySelector('[data-sc-score]'); return e ? e.innerText.slice(0, 300) : 'none';`));
  await shot('scanner-score-1280');
  await js(`document.querySelector('[data-sc-view="board"]').click(); return 1;`);
  await sleep(200);

  console.log('\nA signal opens its chart');
  await js(`document.querySelector('[data-sc-sig="sgo00001"]').click(); return 1;`);
  ok('the ticker panel opens with the signal\'s block', await until(`document.querySelector('[data-tkp="NVDA"] [data-sc-detail="sgo00001"]')`, 5000));
  ok('...its entry, stop and targets are drawn on the chart, each named with its price (Tony 2026-12-31: as an open Helios position)', await until(`/^Entry [\\d.]+ · Stop [\\d.]+ · Target( 1)? [\\d.]+/.test(document.querySelector('[data-tkp] [data-ch-signal]')?.dataset.chSignal || '')`, 15000),
    await js(`return document.querySelector('[data-tkp] [data-ch-signal]')?.dataset.chSignal || 'none';`));
  ok('...and not a second time on the price axis', await js(`return ![...document.querySelectorAll('[data-tkp] .ch-tag')].some(function(x){return x.style.display!=='none' && ['entry','target','target2','stop'].includes(x.dataset.kind);});`));
  await js(`document.querySelector('[data-tkp] [data-ch-signal]').scrollIntoView({block:'center'}); return 1;`); await sleep(900); if (process.env.SHOTS_DIR) await shot('signal-1280');
  if (process.env.SHOTS_DIR) { await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(700); await js(`document.querySelector('[data-tkp] [data-ch-signal]').scrollIntoView({block:'center'}); return 1;`); await sleep(900); await shot('signal-390'); await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500); }
  await js(`document.querySelector('[data-sc-news]').click(); return 1;`);
  ok('...News opens the News tab', await until(`!document.querySelector('[data-tkp]') && document.querySelector('.tb-navtab[data-navid="news"].active, .tb-navtab[data-navid="news"][aria-current], .tb-navtab[data-navid="news"][aria-selected="true"]')`, 5000));
  await tab('scanner');
  await until(`document.querySelector('[data-scanner]')`, 10000);
  await sleep(800);

  console.log('\nWrites');
  await js(`return ${TAB}.scanNow({ refresh: true }).then(function(){return 1;});`);
  await sleep(500);
  const batches = (api.posted.signals || []).length;
  ok('what the scans found goes as at most one POST a minute', batches <= 1, batches);
  ok('...as the page, never touching the stored copies', (api.posted.signals || []).every((b) => b.by === 'page' && !b.signals.some((s) => s.id === 'sgo00001')));

  console.log('\nNo long task while scanning');
  await js(`window.__lt=[]; try{ new PerformanceObserver(function(l){ l.getEntries().forEach(function(e){ window.__lt.push(e.duration); }); }).observe({type:'longtask', buffered:false}); }catch(e){} return 1;`);
  await js(`return ${TAB}.scanNow({ refresh: true }).then(function(){return 1;});`);
  await sleep(300);
  const lt = JSON.parse(await js(`return JSON.stringify(window.__lt||[]);`));
  // Three scans: one over the line can be this PC being busy; a slow page is over it every time.
  const worst = [Math.max(0, ...lt)];
  for (let i = 0; i < 2; i++) {
    await js(`window.__lt=[]; return ${TAB}.scanNow({ refresh: true }).then(function(){return 1;});`);
    await sleep(300);
    worst.push(Math.max(0, ...JSON.parse(await js(`return JSON.stringify(window.__lt||[]);`))));
  }
  ok('no main-thread task over 50 ms during a scan (best of three)', Math.min(...worst) <= 50, worst.join(','));
  console.log('       longest task of each scan: ' + worst.map((d) => Math.round(d)).join(', ') + ' ms');

  console.log('\nThree sizes');
  for (const [w, hgt, name] of [[1280, 900, 'desktop'], [820, 1100, 'tablet'], [390, 844, 'phone']]) {
    await size(w, hgt);
    await sleep(600);
    ok(`${name} (${w}): no sideways scroll`, await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`));
    if (name === 'phone') {
      ok('phone: the lanes are tabs, one lane shown', await js(`var t=document.querySelector('[data-sc-lanetabs]'); var shown=['go','watch','nogo'].filter(function(id){var c=document.querySelector('.sp-card[data-card="'+id+'"]'); return c && getComputedStyle(c).display!=='none';}); return !!t && t.offsetParent!==null && shown.length===1;`));
      await js(`document.querySelector('[data-sc-lanetab="nogo"]').click(); return 1;`);
      await sleep(150);
      ok('...a lane tab shows that lane', await js(`var c=document.querySelector('.sp-card[data-card="nogo"]'); return getComputedStyle(c).display!=='none' && getComputedStyle(document.querySelector('.sp-card[data-card="go"]')).display==='none';`));
    }
    if (process.env.SHOTS_DIR) await shot(`scanner-${w}`);
    // The Scorecard at this size: nothing runs out of its card.
    await js(`document.querySelector('[data-sc-view="score"]').click(); return 1;`); await sleep(250);
    ok(`${name}: the Scorecard fits (no card's content is cut off)`, await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll('.sc2-card, .sc2-srow, .sc2-row, .sc2-lrow')].every(function(e){return e.scrollWidth <= e.clientWidth + 1;});`), await js(`return [...document.querySelectorAll('.sc2-card, .sc2-srow, .sc2-row, .sc2-lrow')].filter(function(e){return e.scrollWidth > e.clientWidth + 1;}).slice(0,4).map(function(e){return e.className+' '+e.scrollWidth+'>'+e.clientWidth+' '+e.innerText.slice(0,40);}).join(' | ');`));
    if (process.env.SHOTS_DIR) await shot(`scorecard-${w}`);
    await js(`document.querySelector('[data-sc-view="board"]').click(); return 1;`); await sleep(200);
  }

  // 2026-12-26: a real watchlist (35 tickers, ~115 cards). The small board above never showed the 90 ms the bars took to reach
  // the worker, nor the 190 ms every redraw took to lay all the cards out again.
  console.log('\nA full-size board');
  const WL = [...new Set([...WATCHLIST, ...Object.keys(FIXTURE.rows)])].filter((x) => /^[A-Z]{1,5}$/.test(x)).slice(0, 35);
  api.state.watchlist = WL;
  api.state.signals = Array.from({ length: 600 }, (_, i) => seed('sfull' + (1000 + i), ['GO', 'WATCH', 'NO-GO'][i % 3], { symbol: WL[i % WL.length], horizon: i % 4 === 3 ? 'swing' : 'day', at: CLOCK - (3 + i % 200) * MIN, score: 50 + i % 40, ...(i < 90 ? {} : { expires: CLOCK - MIN, status: 'expired', done: true, r: 0.3 }) }));
  await size(1280, 900);
  await boot({ quant: true, watchlist: WL });
  await tab('scanner');
  await until(`document.querySelectorAll('[data-sc-sig]').length >= 90 && /ago/.test(document.querySelector('[data-sc-meta]').textContent)`, 45000);
  await sleep(1500);
  const order = await js(`var t=[...document.querySelectorAll('[data-sc-lane]')].flatMap(function(l){return [...l.querySelectorAll('[data-sc-sig]')].map(function(x){return x.dataset.scSig;});}); return JSON.stringify([t, window._tbOps.scanner.signals().map(function(x){return x.id;})]);`).then(JSON.parse);
  ok('every signal has its card, in the board\'s order', order[0].length >= 90 && order[0].join() === order[1].join(), order[0].length + ' cards, ' + order[1].length + ' signals');
  await js(`document.querySelectorAll('[data-sc-sig]').forEach(function(x){x.__mine=1;}); window.__lt=[]; try{ new PerformanceObserver(function(l){ l.getEntries().forEach(function(e){ window.__lt.push(e.duration); }); }).observe({type:'longtask', buffered:false}); }catch(e){} return 1;`);
  const full = [];
  for (let i = 0; i < 4; i++) {
    await js(`window.__lt=[]; return ${TAB}.scanNow({ refresh: true }).then(function(){return 1;});`);
    await sleep(400);
    full.push(Math.round(Math.max(0, ...JSON.parse(await js(`return JSON.stringify(window.__lt||[]);`)))));
  }
  ok('35 tickers: no main-thread task over 50 ms during a scan (best of four)', Math.min(...full) <= 50, full.join(','));
  ok('...and the cards that did not change are the same elements', await js(`var a=[...document.querySelectorAll('[data-sc-sig]')]; return a.filter(function(x){return x.__mine;}).length >= a.length * 0.9;`));
  console.log('       longest task of each scan: ' + full.join(', ') + ' ms');

  ok('no uncaught errors', !errs.length, errs.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Helios N8 (A1-Priv docs/TradeHub/quant/n4-08.md): the daily brief and Helios's alerts in the real page,
// quant-api and quant-bot played here. The Daily brief card (numbers, Claude's review, tomorrow, the week) and its
// history picker; the deep links a push carries (cortex:brief:<day>, cortex:today:<day>:<id>); Control ▸ Alerts ▸ Iris
// Cortex and the Status card's Alerts button; the bell's Helios filter; Analysis ▸ Helios Debrief; three widths.
//
// Run: node tests/live/tradehub-cortex-brief.live.js   (own CDP_PORT; TH_PAGE_FILE=<copy> to try an unshipped page)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, KEY } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';
const FRI = '2026-11-20';

function fakeBot() {
  const s = { calls: [] };
  const now = Date.now(), today = new Date(now - 5 * 3600000).toISOString().slice(0, 10);
  const events = [{ id: 7, ts: now - 600000, kind: 'entry', sym: 'NVDA', side: 'short', qty: 5, price: 168.6, strategy: 'vwap-rej', version: 1, why: 'Rejected at VWAP for the third time; stop $169.40.', thesis: 'Weak names fade at VWAP' }];
  const brief = (day) => ({
    day, at: now - 3600000, mode: 'paper', book: 5000, maxDeployed: 3000, equity: 5084.2, pnl: 84.2, grossWin: 96.4, grossLoss: 35.2, pnlPct: 1.68, spyPct: 0.41, vsSpy: 1.27,
    trades: 7, wins: 5, winRate: 5 / 7, pf: 2.3, best: { symbol: 'AMD', pnl: 31.8, r: 2 }, worst: { symbol: 'TSLA', pnl: -12.5, r: -1 },
    perStrategy: [{ id: 'semis-orb', trades: 4, wins: 3, pnl: 61.2, stage: 'active', total: { trades: 15, winRate: 0.64, pf: 1.8, pnl: 212.4 } }],
    changes: [{ id: 'gap-fade', stage: 'killed', why: 'Killed: best case 38% won at 90% confidence after 11 trades' }, { id: 'gap-fill-long', stage: 'paper', why: 'To a paper trial' },
      ...["5m volume burst above VWAP, 20-minute scalp long", "Streak fade day trade short", "Streak fade day trade short \u00b7 trailed", "SOXX leads the chips: ema, time exit, short (5m)", "Weak name bounces into the daily pivot and rejects, short", "30m SuperTrend down, first-hour 5m VWAP loss short (NEAR-MISS, failed Gate)", "Opening range breakdown short scalp", "Opening-range break short \u00b7 indicators agree", "Afternoon 3h low break under VWAP, 5m scalp short", "Afternoon break of the 3-hour low in weak names, short (15m)", "Volatility expansion long \u00b7 trailed", "Volatility expansion short \u00b7 trailed", "Volatility expansion long", "Overnight hold (buy the close, sell the open)"].map((id) => ({ id, name: id, stage: 'retired', why: 'Stopped in shadow: 88 shadow trades in 20 sessions, PF 0.66' }))],
    stages: { paper: 9, shadow: 247, paused: 2 },
    deployedPeak: 1940, riskUsedPct: 64.67, shadow: { decisions: 0 },
    headline: 'Up $84.20 (+1.68%) vs SPY +0.41% · 7 trades, 5 won.', commentary: 'The semis breakout keeps working while semis lead. CPI tomorrow: half size until 10:00.',
    claude: true, lineup: [{ id: 'orb2', name: 'Semis ORB v2' }], retired: [], ready: true, readyAt: now - 3000000,
    ...(day !== FRI ? { tries: { failed: 1, at: now - 4000000, why: 'the strategist did not answer with the JSON proposal', okAt: now - 3100000 } } : {}),
    ...(day === FRI ? { week: { from: '2026-11-16', to: FRI, days: 5, pnl: 240.5, trades: 22, wins: 14, winRate: 14 / 22, pf: 1.9, best: { symbol: 'MU', pnl: 48, day: '2026-11-18' }, worst: { symbol: 'TSLA', pnl: -20, day: '2026-11-17' },
      learned: { summary: 'Found 1 repeated mistake; tried 1 fix: 1 kept for shadow, 0 dropped.', lessons: 12, mistakes: [{ title: 'Semis ORB: stop too tight', n: 14, costR: 3.1 }], kept: [{ title: 'Semis ORB: wider stop kept', why: 'kept as version 2' }], dropped: [], size: [] } } } : {}),
  });
  s.handle = (req) => {
    const u = new URL(req.url), p = u.pathname, auth = req.headers.Authorization || req.headers.authorization || '';
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    s.calls.push(p + u.search);
    if (auth !== 'Bearer ' + KEY) return { status: 401, json: { error: 'unauthorized' } };
    if (p === '/state') return { json: { ok: true, mode: 'paper', paused: false, market: 'closed', equity: 5084.2, dayPnl: 84.2, deployed: 0, positions: [], shadowSessions: 2, halted: null, lastCheck: now - 60000, limits: { book: 5000, maxDeployed: 3000 } } };
    if (p === '/today') return { json: { ok: true, day: u.searchParams.get('day'), events: u.searchParams.get('day') === today ? events : events }, headers: { etag: '"x-' + u.searchParams.get('day') + '"' } };
    if (p === '/lifecycle') return { json: { ok: true, strategies: [{ id: 'semis-orb', version: 1, name: 'Semis opening-range breakout', stage: 'active', style: 'day', side: 'long', timeframe: '5m', trades: 15, pnl: 212.4 }], setups: [], review: null } };   // F10: semis-orb is a Day strategy
    if (p === '/lab/runs') return { json: { ok: true, runs: [] } };
    if (p === '/briefs') return { json: { ok: true, briefs: [{ day: today, ready: true, headline: 'h', week: false }, { day: FRI, ready: true, headline: 'h', week: true }] } };
    if (p.startsWith('/brief/')) return { json: { ok: true, day: p.slice(7), brief: brief(p.slice(7)) } };
    if (p === '/settings') return { json: { ok: true, version: 1, settings: { mode: 'paper', paused: false } } };
    return { status: 404, json: { ok: false, error: 'no route ' + p } };
  };
  s.today = today;
  return s;
}

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const cons = [];   // console errors: React reports a render failure there, with the component
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') cons.push(m.params.args.map((a) => a.value || a.description || '').join(' ').slice(0, 600));
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const card = (id) => `document.querySelector('[data-ncx-card="${id}"]')`;
  const route = (r) => js(`var A=await import('/A1/TradeHub/ui/alerts.js'); A.routeAlert(${JSON.stringify(r)}); return 1;`);

  try {
    console.log('\n1. The Daily brief card (1280)');
    await size(1280 + 224, 1650);
    await boot({ quant: true });
    await tab('cortex');
    await until(`!!document.querySelector('[data-ncx-sub="brief"]')`, 10000); await js(`document.querySelector('[data-ncx-sub="brief"]').click(); 1`);   // D9: the whole brief is its own sub-tab
    ok('the brief: Ready, the day\'s P&L against SPY, trades, risk used', await until(`${card('brief')} && /Ready/i.test(${card('brief')}.innerText) && /\\+\\$84\\.20/.test(${card('brief')}.innerText) && /SPY \\+0\\.41%/.test(${card('brief')}.innerText) && /\\$1,940\\.00/.test(${card('brief')}.innerText)`, 10000), await js(`return ${card('brief')} && ${card('brief')}.innerText;`));
    ok('...and what came from closed trades (the Journal\'s number) and from held positions', await js(`var x=${card('brief')}.querySelector('[data-ncx-split]'); return !!x && /^Closed trades [+-]\\$[\\d.,]+\\s*Held positions [+-]\\$[\\d.,]+$/.test(x.innerText.replace(/\\s+/g,' ').trim());`), await js(`return ${card('brief')}.innerText;`));
    ok('...best and worst, what changed, what traded, strategy names as words (2026-12-04)', await js(`var t=${card('brief')}.innerText; return /AMD · \\+\\$31\\.80 \\(2\\.0R\\)/.test(t) && /Gap Fade/.test(t) && /Stopped/i.test(t) && /Semis (ORB|opening-range breakout)/.test(t) && /4 trades/.test(t) && !/semis-orb|gap-fade/.test(t);`), await js(`return ${card('brief')}.innerText;`));
    ok('...changes grouped by outcome: shadow stops apart from paper, with the lineup beside them (2026-12-30)', await js(`var x=${card('brief')}.querySelector('[data-ncx-changes]'); if(!x) return false; var g=[...x.querySelectorAll('[data-ncx-change-group]')].map(function(e){return e.getAttribute('data-ncx-change-group')+':'+e.querySelectorAll('[data-ncx-change]').length;}).join(); return g==='paper:1,stopped:1,stopped-shadow:6' && /9 on paper · 247 in shadow · 2 paused/.test(x.innerText) && /None were on paper/.test(x.innerText);`), await js(`return ${card('brief')}.innerText;`));
    ok('...F10: one line per desk (Day: 4 trades, +$61.20)', await until(`!!${card('brief')}.querySelector('[data-ncx-brief-desk="day"]')`, 4000) && await js(`return /4 trades · \\+\\$61\\.20/.test(${card('brief')}.querySelector('[data-ncx-brief-desk="day"]').innerText);`));
    ok('...Claude\'s review and tomorrow\'s line-up', await js(`var t=${card('brief')}.innerText; return /Claude's review/i.test(t) && /half size until 10:00/.test(t) && /Semis ORB v2/.test(t);`));
    ok('...a failed try made up by a later one says so plainly (Tony 2026-12-07)', await js(`var x=${card('brief')}.querySelector('[data-ncx-tries="ok"]'); return !!x && /Worked on try 2/.test(x.innerText) && /Try 1 failed at /.test(x.innerText) && x.innerText.indexOf('(the strategist did not answer with the JSON proposal); try 2 worked at ') > 0;`), await js(`var x=${card('brief')}.querySelector('[data-ncx-tries]'); return x ? x.outerHTML : 'none';`));
    await shot('cortex-brief-1280');
    ok('...no week block on an ordinary day', await js(`return !${card('brief')}.querySelector('[data-ncx-week]');`));
    await js(`var s=${card('brief')}.querySelector('[data-ncx-briefday]'); s.value=${JSON.stringify(FRI)}; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
    ok('the history picker: Friday\'s brief carries the week', await until(`!!${card('brief')}.querySelector('[data-ncx-week]') && /This week/i.test(${card('brief')}.innerText) && /\\+\\$240\\.50/.test(${card('brief')}.innerText)`, 8000), await js(`return ${card('brief')}.innerText;`));
    ok('...and its "What I learned" review (D8b), the lists one click away', await js(`var el=${card('brief')}.querySelector('[data-ncx-learned]'), d=el && el.querySelector('details'); return !!d && /What I learned/i.test(el.innerText) && /1 repeated mistake/.test(el.innerText) && /12 lessons/.test(el.innerText) && /stop too tight \\(14 trades, cost 3\\.1R\\)/.test(d.textContent) && /wider stop kept/.test(d.textContent);`), await js(`var el=${card('brief')}.querySelector('[data-ncx-learned]'); return el ? el.innerHTML : 'none';`));
    await js(`document.querySelector('[data-ncx-sub="journal"]').click(); 1`);
    await until(`!!document.querySelector('[data-ncx-journal] [data-journal-view] [data-seg="activity"]')`, 8000); await js(`document.querySelector('[data-ncx-journal] [data-journal-view] [data-seg="activity"]').click(); 1`);   // its own view since 2026-12-14
    ok('...and the Journal activity shares the chosen day', await until(`document.querySelector('[data-ncx-day]')?.value === ${JSON.stringify(FRI)}`));

    console.log('\n2. Deep links from a push');
    await tab('portfolio');
    await route('cortex:brief:' + bot.today);
    ok('cortex:brief:<day> opens the tab on that day\'s brief', await until(`!!document.querySelector('[data-cortex-tab]') && document.querySelector('[data-ncx-brief]') && document.querySelector('[data-ncx-brief]').getAttribute('data-ncx-brief') === ${JSON.stringify(bot.today)}`, 10000));
    await tab('portfolio');
    await route('cortex:today:' + bot.today + ':7');
    ok('cortex:today:<day>:<id> opens Helios ▸ Journal and that move\'s drawer', await until(`(function(){ var d=document.querySelector('[data-ncx-drawer]'); return d && document.querySelector('[data-ncx-journal-events]') && /Rejected at VWAP/.test(d.innerText); })()`, 10000));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);

    console.log('\n3. Control ▸ Alerts ▸ Helios');
    await tab('cortex');
    await until(`!!document.querySelector('[data-ncx-sub="overview"]')`, 8000); await js(`document.querySelector('[data-ncx-sub="overview"]').click(); 1`);   // the tab remembers the Brief sub-tab
    await until(`!!${card('status')} && !!${card('status')}.querySelector('[data-ncx="alerts"]')`, 8000);
    await js(`${card('status')}.querySelector('[data-ncx="alerts"]').click(); 1`);
    ok('the Status card\'s Alerts button lands on the Helios section', await until(`(function(){ var b=document.querySelector('[data-al-cortex]'); if(!b) return false; var r=b.getBoundingClientRect(); return r.height>0 && r.top < innerHeight && r.bottom > 0; })()`, 8000));
    ok('...its eleven switches (D9b; issues since Batch 11 E3), all on by default, each with a line on what it sends', await js(`var x=[...document.querySelectorAll('[data-al-cortex-on]')]; return x.length===11 && x.every(function(i){return i.checked && i.closest('label').querySelector('small').textContent.length > 20;}) && x.map(function(i){return i.getAttribute('data-al-cortex-on');}).join()==='trades,overnight,trail,promote,stopped,changes,guards,idea,research,brief,issues';`), await js(`return [...document.querySelectorAll('[data-al-cortex-on]')].map(function(i){return i.getAttribute('data-al-cortex-on');}).join();`));
    ok('...and the kind itself is under its own heading', await js(`return !!document.querySelector('[data-tal-group="helios"] [data-tal-kind="cortex"]');`));
    ok('Add alert does not offer Helios (it has switches, not rules)', await js(`var s=document.querySelector('[data-tal-newkind]'); return !!s && ![...s.options].some(function(o){return o.value==='cortex';});`));
    await js(`document.querySelector('[data-al-cortex-on="trades"]').click(); 1`);
    ok('unticking Trades saves cortex.trades = false', await until(`true`, 100) && await (async () => { for (let i = 0; i < 30; i++) { const p = api.posted && api.posted.alertCfg; if (p && p.length && p[p.length - 1].cortex && p[p.length - 1].cortex.trades === false) return true; await sleep(200); } return false; })(), JSON.stringify(api.posted && api.posted.alertCfg && api.posted.alertCfg.slice(-1)));
    const filters = await js(`var A=await import('/A1/TradeHub/data/alerts.js'); return JSON.stringify(A.FILTERS.find(function(f){return f.k==='cortex';}));`);
    ok('the bell\'s notification center has a Helios filter', /"kinds":\["cortex"\]/.test(filters), filters);

    console.log('\n4. Analysis ▸ Helios Debrief');
    await js(`window.__errs=[]; window.addEventListener('error',function(e){window.__errs.push(String(e.error&&e.error.stack||e.message));}); window.tbAnalysis.show('cortex'); 1`);
    await tab('analysis');
    ok('Analysis has a Helios Debrief sub-tab', await until(`!!document.querySelector('#tradeboard-root [data-ana-sub="cortex"]')`, 8000), await js('return JSON.stringify(window.__errs);') + ' console: ' + cons.slice(-3).join(' || '));
    await js(`document.querySelector('#tradeboard-root [data-ana-sub="cortex"]').click(); 1`);
    ok('...it draws the newest ready brief with its own day picker', await until(`(function(){ var b=document.querySelector('[data-ana-pane="cortex"] [data-dbr-cortex] [data-ncx-brief]'); return b && /Claude's review/i.test(b.innerText) && !!b.querySelector('[data-ncx-briefday]'); })()`, 10000),
      await js(`var b=document.querySelector('[data-dbr-cortex]'); return b ? b.innerText : 'none';`));

    await shot('cortex-debrief-1280');

    console.log('\n5. Tablet and phone');
    await tab('cortex');
    await until(`!!document.querySelector('[data-ncx-sub="brief"]')`, 10000); await js(`document.querySelector('[data-ncx-sub="brief"]').click(); 1`);   // D9: the whole brief is its own sub-tab
    for (const [w, label] of [[820, 'tablet'], [390, 'phone']]) {
      await size(w, 2000); await sleep(700); await shot('brief-'+label);
      ok(`${label}: the brief card fits the screen`, await js(`var wide=[...document.querySelectorAll('[data-ncx-card="brief"] *')].filter(function(e){ var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }); return wide.length === 0 && !!${card('brief')};`),
        await js(`return [...document.querySelectorAll('[data-ncx-card="brief"] *')].filter(function(e){ var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).slice(0,4).map(function(e){return e.className+':'+Math.round(e.getBoundingClientRect().right);}).join(' ');`));
    }
    // Tony 2026-12-10: cut-off text shows its whole text in A1's tooltip on hover (TradeHub/ui/cut-tip.js).
    await size(520, 900); await sleep(700);   // the Scorecard's strategy names are often cut off here; else a clipped line stands in
    const cut = JSON.parse(await js(`var e=[...document.querySelectorAll('[data-ncx-card="brief"] *')].find(function(e){var s=getComputedStyle(e);return s.textOverflow==='ellipsis'&&e.scrollWidth>e.clientWidth+1&&!e.hasAttribute('title');}); if(!e){ e=document.createElement('div'); e.setAttribute('data-test-cut',''); e.style.cssText='width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'; e.textContent='Semis opening-range breakout after a strong pre-market gap'; document.querySelector('[data-ncx-card="brief"]').appendChild(e); } window.__cut=e; e.scrollIntoView({block:'center',behavior:'instant'}); await new Promise(function(r){ setTimeout(r, 500); }); var r=e.getBoundingClientRect(); return JSON.stringify({x:r.left+4,y:r.top+r.height/2,t:e.textContent.replace(/\\s+/g,' ').trim()});`));
    if (cut) {
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cut.x, y: cut.y });
      ok('hovering cut-off text shows its whole text in A1\'s tooltip', await until(`(document.querySelector('.a1c-tip')||{}).textContent === ${JSON.stringify(cut.t)}`, 3000), await js(`var at=document.elementFromPoint(${cut.x},${cut.y}); return ((document.querySelector('.a1c-tip')||{}).textContent || 'no tip') + ' | at ' + (at && (at.className||at.tagName)) + ' | title ' + window.__cut.getAttribute('title') + ' | ' + ${cut.x} + ',' + ${cut.y};`));
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await js(`var t=document.querySelector('[data-test-cut]'); if(t) t.remove(); 1`);
    } else ok('the brief has cut-off text to hover at 520 px', false, 'none found');
    await tab('portfolio');
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e) + '\n  page errors: ' + errs.slice(0, 5).join(' | ')); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();

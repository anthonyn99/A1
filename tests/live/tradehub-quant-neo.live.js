// TradeHub Quant, Phase 9: Iris in the real page (A1-Priv tradehub.html +
// TradeHub/iris/), quant-api and ORCA played here (quant-mock.js).
//
//   1. the dock on every tab: the Halo launcher, Ctrl+K, an overlay that never narrows the page (no Iris tab since
//      2026-12-08)
//   2. a question goes to Claude on the PC (Iris on Claude, the relay played by quant-mock.js state.iris): its answer
//      draws with the verdict chip; History keeps it
//   3. a number in none of the turn's reads is marked (dotted), never struck or retried (IC4)
//   4. the PC off and no lighter model: said plainly, with what still works, never a made-up reply (IC8)
//   (the browser-unit and Gemini picks went with the old engine, 2026-12-23; Deep dive is Claude's orca_deliberate
//   tool, tradehub-iris-agent.live.js)
//   5. Settings opens from the dock in a popup (the brief, What changed? and the sidebar: tradehub-neo-dock.live.js)
//   6. the pink only on Iris's surfaces; 1280, 820, 390 px (panel, slide-over, sheet);
//      no task over 50 ms while an answer streams; no uncaught error
//
// Run: node tests/live/tradehub-quant-neo.live.js   (SHOTS_DIR=… for screenshots;
//      TH_PAGE_FILE=… to drive a work-in-progress copy of tradehub.html)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK, FIXTURE } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};

(async () => {
  const api = quantApi();
  // The snapshot before (What changed?): a day earlier, a weaker regime.
  api.state.prevSnapshot = { ...FIXTURE, day: '2026-11-11', slot: 'close', at: FIXTURE.at - 86400000, due: FIXTURE.due - 86400000, regime: { ...FIXTURE.regime, label: 'Choppy', score: 44.5 } };
  api.state.ai.brief = { day: FIXTURE.day, kind: 'daily', at: CLOCK - 3600000, text: 'VERDICT: Constructive into the open [F2].\nWHY: Breadth is firm [F3]; sector participation improved. Volatility remains elevated.\nRISK: VIX could lift.\nWATCH: SPY at its first resistance.', provider: 'groq', struck: [] };
  api.state.convs = [{ id: 'cold000001', title: 'AMD into earnings', created: CLOCK - 86400000, pinned: false, turns: [
    { id: 'to1', at: CLOCK - 86400000, role: 'q', text: 'AMD into earnings?', tickers: ['AMD'] },
    { id: 'to2', at: CLOCK - 86400000 + 4000, role: 'a', text: 'VERDICT: WAIT until the report.\nWHY: Event risk.', verdict: 'WAIT', tickers: ['AMD'] }] }];
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;window.__long=[];try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__long.push([Math.round(e.startTime), Math.round(e.duration)]);});}).observe({type:'longtask',buffered:false});}catch(e){}
    window.__opened=[]; window.open=function(u,n){ window.__opened.push([String(u||''), String(n||'')]); return null; };` });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const ai = () => api.posted.ai || [];
  // Analysis reads its own list of Orca runs when the page opens (Batch 14); that is not Iris asking anything.
  const orca = () => (api.posted.orca || []).filter((x) => !(x.method === 'GET' && /^\/v1\/deliberations/.test(x.p)));
  // Each ask waits for ITS answer: one more answer than before, finished.
  let asked = 0;
  const ask = async (q) => {
    asked = await js(`return document.querySelectorAll('[data-nq-a]').length;`);
    await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]')||document.querySelector('[data-nq-input]'); i.value=${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
  };
  const lastA = (sel = '') => `[...document.querySelectorAll('${sel}[data-nq-a]')].pop()`;
  const doneA = (sel = '') => until(`(function(){var all=document.querySelectorAll('${sel}[data-nq-a]'), a=all[all.length-1]; return all.length > ${asked} && a && /done|failed/.test(a.dataset.state);})()`, 10000);

  console.log('\nThe dock on every tab');
  await size(1280, 900);
  await boot({ quant: true });
  await tab('market');
  ok('the Halo launcher is there on the Market tab', await until(`document.querySelector('[data-nq-launch]') && !document.querySelector('[data-nq-launch]').hidden`, 15000));
  ok('the nav has no Iris tab (the dock only, since 2026-12-08)', await js(`return !document.querySelector('.tb-navtab[data-navid="neo"]');`));
  ok('no AI call, no ORCA call before anything is asked', ai().length === 0 && orca().length === 0);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
  ok('Ctrl+K opens it over the page, which never narrows', await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 5000)
    && await js(`return parseFloat(getComputedStyle(document.querySelector('#tradeboard-root .tb-scroll-visible')).marginRight) < 1;`));
  ok('...the empty conversation offers questions to start with', await js(`return document.querySelectorAll('[data-nq-dock] [data-nq-tip]').length >= 3;`));

  console.log('\nA question: Claude on the PC answers');
  const iris = () => api.posted.iris || [];
  const MENU = `document.querySelector('[data-nq-dock] [data-nq-be-menu]')`;
  const pick = async (id) => {
    await js(`if(${MENU}.hidden) document.querySelector('[data-nq-dock] [data-nq-backend]').click(); 1`);
    await until(`!${MENU}.hidden && ${MENU}.querySelector('[data-nq-be="${id}"]')`, 8000);
    await js(`${MENU}.querySelector('[data-nq-be="${id}"]').click(); 1`); await sleep(150);
  };
  await js('window.__long=[]; 1');
  api.state.iris.plan.push([{ type: 'text', text: 'VERDICT: WATCH. NVDA is near its high.' }, { type: 'done', ok: true, text: 'VERDICT: WATCH. NVDA is near its high.\nWHY: Momentum is fine but the open is close.\nRISK: A gap down.\nWATCH: The first hour.' }]);
  await ask('Is NVDA a buy here?');
  ok('the answer streams in and finishes', await doneA());
  const t1 = iris().filter((b) => b.text).pop();
  ok('it went to Claude on the PC (no fast-lane call), with the turn note and the question', t1 && /Is NVDA a buy here\?$/.test(t1.text) && /open tab: market/.test(t1.text) && !ai().some((x) => x.p === '/ai/chat'), JSON.stringify(t1 && t1.text).slice(0, 300));
  const a1 = await js(`var a=${lastA()}; return JSON.stringify({ chip: (a.querySelector('[data-nq-verdict]')||{}).textContent, agent: !!a.querySelector('[data-nq-agent]'), text: a.innerText.slice(0, 300) });`).then(JSON.parse);
  ok('the verdict chip shows (a trade-idea answer keeps it)', a1.chip === 'WATCH' && a1.agent, JSON.stringify(a1));
  const turns = api.posted.turns || [];
  ok('History keeps the answer', turns.some((t) => t.turn.role === 'a' && /NVDA is near its high/.test(t.turn.text)), JSON.stringify(turns.map((t) => t.turn.role)));
  const long1 = await js(`return JSON.stringify(window.__long||[]);`).then(JSON.parse);
  ok('no main-thread task over 50 ms while it answered', long1.every((x) => x[1] <= 50), JSON.stringify(long1));
  await shot('neo-dock-1280');

  console.log('\nThe number mark');
  api.state.iris.plan.push([{ type: 'done', ok: true, text: 'NVDA trades at 999.99 and could reach 1234.56.' }]);
  await ask('And for a swing?');
  await doneA();
  const st = await js(`var a=${lastA()}; return JSON.stringify({ unsure: [...a.querySelectorAll('[data-nq-unsure], .nq-unsure')].map(function(x){return x.textContent;}), struck: a.querySelectorAll('s.nq-struck').length });`).then(JSON.parse);
  ok('a number in none of the reads is marked, never struck', st.unsure.some((x) => /999\.99/.test(x)) && !st.struck, JSON.stringify(st));
  ok('...and nothing was retried (one relay turn for it)', iris().filter((b) => /And for a swing/.test(b.text || '')).length === 1);

  console.log('\nThe PC off, no lighter model');
  api.state.ai.agent.length = 0;
  await ask('What about AMD?');
  await doneA();
  const fl = await js(`var a=${lastA()}; return JSON.stringify({ text: a.innerText, chip: !!a.querySelector('[data-nq-verdict]') });`).then(JSON.parse);
  ok('said plainly, with what still works; no verdict, no made-up reply', /not reachable/.test(fl.text) && /Undo, redo, stop and going to a tab still work/.test(fl.text) && !fl.chip, JSON.stringify(fl));

  console.log('\nSettings, from the dock');
  await js(`document.querySelector('[data-nq-dock] [data-nq-settings-btn]').click(); 1`);
  ok('Settings opens in a popup, with a header and ×', await until(`document.querySelector('[data-nq-settings-pop]') && /Iris settings/.test(document.querySelector('[data-nq-settings-pop] .stp-head').innerText) && document.querySelector('[data-nq-settings-pop] [data-stp-close]')`, 8000));
  await shot('neo-settings-1280');
  await js(`document.querySelector('[data-nq-settings-pop] [data-stp-close]').click(); 1`);
  ok('...× closes it', await until(`!document.querySelector('[data-nq-settings-pop]')`, 3000));

  console.log('\nThe emerald, the layouts');
  const pink = await js(`var bad=[]; document.querySelectorAll('body *').forEach(function(e){ var s=getComputedStyle(e); var hit=[s.color,s.backgroundColor,s.borderTopColor,s.borderLeftColor,s.outlineColor].some(function(v){return /134, 197, 160/.test(v);}) && !(s.borderTopStyle==='none' && !/134, 197, 160/.test(s.color+s.backgroundColor+s.borderLeftColor)); if(hit && !e.closest('.nq-dock-root,[data-neo-tab],.nq-halo,[data-nq-settings]')) bad.push(e.tagName+'.'+e.className); }); return JSON.stringify(bad.slice(0,8));`).then(JSON.parse);
  ok('Iris\'s emerald appears only on Iris\'s surfaces', pink.length === 0, JSON.stringify(pink));
  for (const [w, hgt, kind] of [[1280, 900, 'desktop'], [820, 1100, 'tablet'], [390, 844, 'phone']]) {
    await size(w, hgt); await sleep(400);
    await tab('market');
    await js(`var d=document.querySelector('[data-nq-dock]'); if(d.hidden) document.querySelector('[data-nq-launch]').click(); 1`);
    await sleep(300);
    const geo = await js(`var d=document.querySelector('[data-nq-dock]'), r=d.getBoundingClientRect(); var bar=document.querySelector('.tb-bbar'), bt=bar && bar.offsetParent ? Math.round(bar.getBoundingClientRect().top) : innerHeight; return JSON.stringify({ size: d.dataset.size, w: Math.round(r.width), right: Math.round(r.right), bottom: Math.round(r.bottom), barTop: bt, scrim: !document.querySelector('[data-nq-scrim]').hidden, sx: document.scrollingElement.scrollWidth <= innerWidth + 1 });`).then(JSON.parse);
    ok(`${w} px: the dock is a ${kind === 'desktop' ? 'panel beside the tab' : kind === 'tablet' ? 'slide-over' : 'bottom sheet'}${kind === 'desktop' ? '' : ' over a backdrop'}; no sideways scroll`, geo.size === kind && geo.scrim === (kind !== 'desktop') && geo.sx && geo.right <= w + 1 && (kind !== 'phone' || (geo.w >= w - 20 && geo.bottom <= geo.barTop - 60 && geo.bottom >= geo.barTop - 90)), JSON.stringify(geo));   // B7 (ask 7): the sheet rests just above the launchers (Batch 6 M3: which sit above the bottom bar)
    await shot('neo-dock-' + w);
    await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    ok(`${w} px: Escape closes it`, await until(`document.querySelector('[data-nq-dock]').hidden && !document.querySelector('[data-nq-launch]').hidden`, 2000));
  }
  ok('no uncaught errors', errs.length === 0, errs.join(' | '));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

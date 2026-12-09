// TradeHub ▸ Analysis ▸ Debrief (2026-11-12), in the real page against the fake
// Firestore. Checks: every MAGI answer (verdict and each unit) is drawn by
// MAGI's own renderer (A1 magibrief.js) in Brief, the Brief / Text switch
// redraws all of them and is remembered; the dialog stays one size and in
// place while only its body scrolls, the header never moving; the News
// Summary and the other tabs share one pinned build/date header. The standalone
// News overlay uses the same date style. Desktop, tablet and phone.
//
// Run: node tests/live/tradehub-debrief.live.js
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const SHOTS = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'tradehub-debrief-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

const VERDICT = [
  'ANSWER',
  '**Thursday, November 12, 2026 | 1:48 PM MT**',
  'Stocks rose as softer CPI revived December cut bets. The Nasdaq led and breadth was strong.',
  '',
  '### What moved the market',
  '- **CPI:** core rose 0.2% m/m, under the 0.3% expected',
  '- **Yields:** the 10-year fell 9 bp to 4.31%',
  '- **Breadth:** 80% of S&P members finished higher',
  '',
  '### Biggest movers',
  '1. **NVDA** +3.1% on data-center orders',
  '2. **TSLA** -2.4% after a delivery cut',
  '',
  '### Risks',
  '- A hot PPI tomorrow at 8:30 ET',
  '- Oil above $100',
  '',
  '### Bottom line',
  'The tape favours growth while yields fall.',
  '',
  'NOTES',
  '- PPI is tomorrow.',
  '',
  'CONFIDENCE',
  '## HIGH',
  'The main report continues with the catalyst calendar.',
  '',
  '| Event | Time |',
  '| --- | --- |',
  '| CPI release | 8:30 AM |',
].join('\n');
const long = (n) => Array.from({ length: n }, (_, i) => `### Section ${i + 1}\n- **Point:** detail ${i + 1} that runs on for a while to fill the line.\n- **Another:** more text here.`).join('\n\n');
const RUN = {
  for: '2026-11-12',
  run: { created_at: new Date(Date.now() - 3 * 3600e3).toISOString(), total_ms: 84000 },
  synthesis: { verdict_text: VERDICT + '\n\n' + long(10), chairman_provider: 'claude', model: 'claude-opus' },
  answers: [
    { provider_id: 'claude', display_name: 'Claude', ok: true, answer_text: '### Movers\n- **NVDA:** up 3%\n- **AMD:** up 2%\n\nCONFIDENCE\nMEDIUM — early read.' },
    { provider_id: 'chatgpt', display_name: 'ChatGPT', ok: true, answer_text: 'Markets were up.\n\n### Why\n1. CPI\n2. Yields' },
    { provider_id: 'gemini', display_name: 'Gemini', ok: false, error_detail: 'Timed out.' },
  ],
};

(async () => {
  const c = await connect({ mock: firebaseMock() });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 10000) / 250; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(250); } return false; };
  const size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  const shot = async (name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const mount = (tab, searches = []) => js(`
    localStorage.setItem('tb_debrief_tab', ${JSON.stringify(tab)});
    window._fbWatchDebriefAuto = function(cb){ cb(${JSON.stringify({ movers: RUN, weekly: { ...RUN, for: '2026-11-21' } })}); return function(){}; };
    window._fbLoadMarketCal=async()=>({events:[],generatedAt:new Date(2026,10,12,13,48).getTime()});
    window._fbLoadTBNews=async()=>({events:[{aiAnalyzed:false}],generatedAt:new Date(2026,10,12,13,48).getTime()});
    var host=document.getElementById('__dbr'); if(host&&host.__root){host.__root.unmount();host.remove();}
    host=document.createElement('div'); host.id='__dbr'; document.body.appendChild(host);
    host.__root=ReactDOM.createRoot(host);
    host.__root.render(React.createElement(window.tbDebrief.Debrief, {onClose:function(){window.__closed=1;}, promptText:'', searches:${JSON.stringify(searches)}}));
    1`);
  const geo = () => js(`
    var q=s=>document.querySelector(s), b=e=>{var r=e.getBoundingClientRect(); return [Math.round(r.top),Math.round(r.height),Math.round(r.width)];};
    return JSON.stringify({card:b(q('.dbr')), head:b(q('.dbr-head')), scroller:q('.dbr-scroll').scrollHeight>q('.dbr-scroll').clientHeight,
      overlayScrolls:q('.dbr-overlay').scrollHeight>q('.dbr-overlay').clientHeight+1, cardScrolls:q('.dbr').scrollHeight>q('.dbr').clientHeight+1,
      sideways:document.documentElement.scrollWidth>innerWidth+1, vw:innerWidth, vh:innerHeight});`).then(JSON.parse);

  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); 1`);

  for (const [w, h, tag] of [[1280, 1000, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'mobile']]) {
    console.log(`\n${tag}`);
    await size(w, h);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    if (!(await until("document.querySelector('.tb-navtab') && window.tbDebrief && window.MagiBrief", 25000))) { ok('TradeHub rendered with MagiBrief', false); continue; }
    await sleep(1200);
    await js(`window.MagiBrief.setView('brief'); 1`);
    await js(`
      localStorage.setItem('tradehub.orcaKey','orca_sk_debrief_fixture');
      window.__searchCalls=[];
      var original=window.fetch; window.fetch=function(url,opts){
        if(!String(url).includes('/debrief/search'))return original.apply(this,arguments);
        var query=JSON.parse(opts.body).query; window.__searchCalls.push(query);
        var at=new Date().getTime();
        return Promise.resolve(new Response(JSON.stringify({retryAt:at+1800000,result:{at,updates:[{text:'Recent reporting on '+query,refs:[1]}],sources:[{url:'https://example.com/report',title:'Latest report',publisher:'Sample Wire',at}]}}),{status:200}));
      }; 1`);
    await mount('searches', ['Hormuz shipping updates', 'Copper market news', 'https://example.com/']);
    ok('Searches groups topics and a saved link into three cards', await until("document.querySelectorAll('.dbr-search-card').length===3 && document.querySelectorAll('.dbr-search-updates li').length===2"));
    ok('Searches shows publisher citations and no sideways overflow', await js(`return document.querySelector('.dbr-search-refs a')?.textContent==='Sample Wire' && document.querySelector('.dbr-scroll').scrollWidth<=document.querySelector('.dbr-scroll').clientWidth+1;`));
    ok('Searches requests only the two topics', await js("return window.__searchCalls.slice().sort().join(',')==='Copper market news,Hormuz shipping updates';"));
    ok('Search timestamps appear in the pinned header only', await js(`return /Checked [A-Z][a-z]{2}, [A-Z][a-z]{2} \\d{1,2}, \\d{4}, \\d{1,2}:\\d{2} [AP]M/.test(document.querySelector('.dbr-head .dbr-dates').textContent) && !document.querySelector('.dbr-search-card header time');`));
    await shot(tag+'-searches');
    await mount('movers');
    ok('the Debrief opens on Today’s Movers', await until("document.querySelector('.dbr .br-headline')", 6000));
    await sleep(400);
    ok('Movers shares the pinned date header and omits repeated body dates', await js(`var meta=document.querySelector('.dbr-head .dbr-dates').textContent; return meta.includes('Built ') && meta.includes('Next run ') && !document.querySelector('.dbr-scroll').textContent.includes('Thursday, November 12, 2026') && !document.querySelector('.dbr-scroll').textContent.includes('Next run ');`));
    await js(`document.querySelector('.dbr [data-dkey="weekly"]').click();1`);
    ok('Weekly coverage and next run are both in the pinned header', await until("document.querySelector('.dbr-head .dbr-dates').textContent.includes('Week of Mon, Nov 23, 2026') && document.querySelector('.dbr-head .dbr-dates').textContent.includes('Next run ')"));
    await js(`document.querySelector('.dbr [data-dkey="movers"]').click();1`);
    await until("document.querySelector('.dbr .br-headline')");
    const r = JSON.parse(await js(`
      var q=s=>document.querySelector(s), qa=s=>[...document.querySelectorAll(s)];
      return JSON.stringify({
        verdictBrief: !!q('.dbr-magi > section .mb .verdict-body.brief'),
        unitsBrief: qa('.dbr-unit .mb .verdict-body.brief').length,
        cards: qa('.dbr-magi > section .br-sec').length, conf: !!q('.dbr .br-conf.high'), notes: !!q('.dbr .br-notes'),
        tone: !!q('.dbr .br-sec.tone-bad'), seg: qa('.dbr .br-seg-btn').map(b=>b.textContent+(b.classList.contains('on')?'*':'')).join(','),
        headFont: getComputedStyle(q('.dbr .br-headline')).fontFamily, styled: getComputedStyle(q('.dbr .br-sec')).borderRadius,
        oldDoc: qa('.dbr .tb-pb-doc').length });`));
    ok('the verdict is drawn by MAGI’s Brief', r.verdictBrief && r.cards >= 4 && r.conf && r.notes && r.tone, JSON.stringify(r));
    ok('each unit that answered is drawn in Brief too', r.unitsBrief === 2, r.unitsBrief);
    ok('no answer is left in TradeHub’s old markdown', r.oldDoc === 0, r.oldDoc);
    // The headline is MAGI's display font in the classic look, Geist in TradeHub's new look (Tony removed the MAGI-look rule, 2026-12-09).
    ok('the brief's look reaches it (its headline font, rounded cards)', /Manrope|Geist/.test(r.headFont) && (r.styled === '12px' || r.styled === '11px'), r.headFont + ' ' + r.styled);
    ok('the Brief / Text switch shows Brief chosen', r.seg === 'Brief*,Text', r.seg);

    // Stays in place: one size; the overlay and card never scroll, the body does.
    const g1 = await geo();
    ok('only the body scrolls (not the overlay, not the card)', g1.scroller && !g1.overlayScrolls && !g1.cardScrolls, JSON.stringify(g1));
    ok('no sideways scroll', !g1.sideways);
    if (tag === 'mobile') ok('phone: full-bleed, one screen tall', g1.card[2] === g1.vw && g1.card[1] === g1.vh, JSON.stringify(g1.card));
    else ok(tag + ': centred with a margin, inside the screen', g1.card[0] >= 8 && g1.card[0] + g1.card[1] <= g1.vh - 8, JSON.stringify(g1.card));
    await shot(`debrief-${tag}-brief`);
    ok('the contents buttons jump to distinct chapters inside the dialog', await js(`
      const root = document.querySelector('.dbr-magi > section .brief');
      const pane = document.querySelector('.dbr-scroll');
      const buttons = [...root.querySelectorAll('.br-toc-chip')];
      const chapters = [buttons[1], buttons.at(-2), buttons.at(-1)];
      const positions = chapters.map(button => {
        button.click();
        const target = document.getElementById(button.getAttribute('aria-controls'));
        const offset = target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
        return root.contains(target) && document.activeElement === target && offset >= 0 && offset < 110
          ? Math.round(pane.scrollTop) : -1;
      });
      return positions[0] > 0 && positions[0] < positions[1] && positions[1] < positions[2] &&
        buttons.at(-1).getAttribute('aria-current') === 'location';`));
    await js(`var s=document.querySelector('.dbr-scroll'); s.scrollTop=s.scrollHeight; 1`); await sleep(250);
    const g2 = await geo();
    ok('scrolled: the header and the dialog have not moved', g2.head[0] === g1.head[0] && g2.card[0] === g1.card[0] && g2.card[1] === g1.card[1], JSON.stringify([g1.head, g2.head, g1.card, g2.card]));
    await js(`document.querySelectorAll('.dbr-unit')[0].open=true; 1`); await sleep(150);
    await shot(`debrief-${tag}-bottom`);

    // Text: one click redraws every answer, and is remembered.
    await js(`[...document.querySelectorAll('.dbr .br-seg-btn')].find(b=>b.textContent==='Text').click(); 1`);
    await sleep(300);
    const t = JSON.parse(await js(`var qa=s=>[...document.querySelectorAll(s)];
      return JSON.stringify({brief: qa('.dbr .verdict-body.brief').length, text: qa('.dbr .verdict-body:not(.brief)').length, aside: !!document.querySelector('.dbr .v-aside'),
        key: localStorage.getItem('magi.verdict.view')});`));
    ok('Text redraws the verdict and every unit', t.brief === 0 && t.text === 3 && t.aside, JSON.stringify(t));
    ok('the catalyst calendar stays in the main report, with a compact confidence card', await js(`
      const report = document.querySelector('.dbr-magi > section .verdict-body');
      const main = report.querySelector('.v-main'), aside = report.querySelector('.v-aside');
      return main.querySelector('table').textContent.includes('CPI release') &&
        !!aside.querySelector('.conf-tag.high') && !aside.querySelector('table') &&
        !aside.textContent.includes('catalyst calendar');`));
    ok('Text adapts to the report pane and keeps the table inside it', await js(`
      const report = document.querySelector('.dbr-magi > section .verdict-body');
      const layout = report.querySelector('.v-layout');
      const main = layout.querySelector('.v-main').getBoundingClientRect();
      const aside = layout.querySelector('.v-aside').getBoundingClientRect();
      const table = layout.querySelector('.v-tablewrap').getBoundingClientRect();
      return (layout.clientWidth < 860 ? aside.top >= main.bottom : aside.left >= main.right) &&
        table.right <= main.right + 1 && document.documentElement.scrollWidth <= innerWidth + 1;`));
    ok('the choice is remembered under MAGI’s key', t.key === 'text');
    await js(`document.querySelector('.dbr-scroll').scrollTop=0; 1`); await sleep(150);
    await shot(`debrief-${tag}-text`);

    // Same size on another tab, and it starts at the top.
    await js(`[...document.querySelectorAll('.dbr-tabs button')].find(b=>/Catalysts/.test(b.textContent)).click(); 1`); await sleep(250);
    ok('Catalysts uses the same header for its calendar build', await until("document.querySelector('.dbr-head .dbr-dates').textContent.includes('Built Thu, Nov 12, 2026, 1:48 PM')"));
    const g3 = await geo();
    ok('another tab: the dialog keeps its size and place', g3.card[0] === g1.card[0] && g3.card[1] === g1.card[1], JSON.stringify([g1.card, g3.card]));
    await js(`document.querySelector('.dbr [data-dkey="summary"]')?.click(); 1`);
    ok('Debrief News Summary places the build in the pinned header', await until("document.querySelector('.dbr-head .dbr-dates').textContent==='Built '+window.tbWhen.when(new Date(2026,10,12,13,48),{year:'always'})"));
    await js(`document.querySelector('.dbr [data-dkey="magi"]')?.click(); 1`);
    ok('Daily Report remains available with an empty report', await until("document.querySelector('.dbr .tbx-empty')?.textContent.includes('No answer from MAGI yet')", 3000));
    ok('the selected report tab is visible without widening the page', await js(`
      var tab=document.querySelector('.dbr [data-dkey="magi"][aria-selected="true"]');
      if(!tab)return false;
      var row=tab.parentElement.getBoundingClientRect(), box=tab.getBoundingClientRect();
      return box.left>=row.left-1 && box.right<=row.right+1 && document.documentElement.scrollWidth<=innerWidth+1;`));

    // The News overlay uses the same header date as Debrief.
    await js(`var host=document.getElementById('__dbr'); host.__root.unmount(); host.remove();
      var h2=document.createElement('div'); h2.id='__sum'; document.body.appendChild(h2); h2.__root=ReactDOM.createRoot(h2);
      h2.__root.render(React.createElement(window.tbNewsSummary.Overlay,{onClose:function(){}, summary:null, loading:true, error:'', generatedAt:new Date(2026,10,12,13,48).getTime(), eventCount:42})); 1`);
    await sleep(300);
    const meta = await js(`return document.querySelector('.nhs-head .nhs-meta').textContent;`);
    ok('News Summary uses the shared timestamp style', meta === await js("return 'Built '+window.tbWhen.when(new Date(2026,10,12,13,48),{year:'always'});"), meta);
    await shot(`summary-${tag}-meta`);
    await js(`var h2=document.getElementById('__sum'); h2.__root.unmount(); h2.remove(); 1`);
    await js(`window.MagiBrief.setView('brief'); 1`);
  }

  // The morning opening (Trading Auto Launch's #tbdebrief) lands on Daily Report, whatever tab
  // the Debrief was last closed on (Tony, 2026-11-17). A request past the wait opens at once.
  console.log('\nthe morning opening');
  await size(1280, 1000);
  const cfg = { aiSite: 'magi', magiMigrated: 1, analysisPromptId: 'daily-test' };
  const prompt = { id: 'daily-test', name: 'Daily Macro Report', text: 'Test prompt for the daily macro report' };
  await js(`
    __fakeFs.remote('dashboards/tradeboard_analysis', {cfg:${JSON.stringify(cfg)}});
    localStorage.setItem('td6_analysis_cfg', ${JSON.stringify(JSON.stringify(cfg))});
    localStorage.setItem('tradeboard_prompts_v2', JSON.stringify([${JSON.stringify(prompt)}]));
    __fakeFs.remote('dashboards/magi/runs/morning-test', ${JSON.stringify(RUN)});
    __fakeFs.remote('dashboards/magi', {runs:[{id:'morning-test',question:${JSON.stringify(prompt.text)},created_at:new Date().toISOString()}]});
    sessionStorage.setItem('tb_debrief_wait', String(Date.now() - 61 * 60 * 1000));
    localStorage.setItem('tb_debrief_tab', 'movers'); 1`);
  await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
  const opened = await until("document.querySelector('.dbr')", 30000);
  const on = await js(`var b=[...document.querySelectorAll('.dbr-tabs button')].find(function(x){ return x.classList.contains('on') || x.getAttribute('aria-selected')==='true'; }); return b ? b.textContent : '';`);
  ok('the morning Debrief opens on Daily Report, not the tab it was closed on (Today’s Movers)', opened && /Daily Report/.test(on), JSON.stringify({ opened, on }));
  const dailyReport = `document.querySelector('.dbr [data-dkey="magi"][aria-selected="true"]') && document.querySelector('.dbr .dbr-magi')?.textContent.includes('softer CPI')`;
  ok('the morning report renders from the saved MAGI run', await until(dailyReport, 6000));
  await js(`__fakeFs.remote('dashboards/tradeboard_analysis', {cfg:${JSON.stringify({ ...cfg, aiSite: 'chatgpt' })}}); 1`);
  ok('Analysis syncs the new ChatGPT destination', await until(`JSON.parse(localStorage.getItem('td6_analysis_cfg')).aiSite === 'chatgpt'`, 3000));
  ok('the saved Daily Report stays selected after the destination changes', await until(dailyReport, 3000));
  await js(`document.querySelector('.dbr button[aria-label="Close debrief"]').click(); 1`);
  await until("!document.querySelector('.dbr')", 3000);
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Debrief')?.click(); 1`);
  ok('reopening Debrief restores the report while Analysis sends to ChatGPT', await until(dailyReport, 6000));
  await js(`__fakeFs.remote('dashboards/magi', {runs:[]}); 1`);
  ok('an empty MAGI index snapshot does not erase a report already shown', await until(dailyReport, 3000));
  await js(`document.querySelector('.dbr button[aria-label="Close debrief"]').click(); 1`);
  await until("!document.querySelector('.dbr')", 3000);
  await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Debrief')?.click(); 1`);
  ok('the report survives reopening after an empty index snapshot', await until(dailyReport, 6000));
  await js(`__fakeFs.remote('dashboards/magi', {runs:[{id:'missing-body',question:${JSON.stringify(prompt.text)},created_at:new Date().toISOString()}]}); 1`);
  ok('a missing report body settles to an unavailable message', await until("document.querySelector('.dbr .tbx-empty')?.textContent.includes('Daily Report unavailable')", 3000));

  // Analysis' Deploy button (2026-11-19): TradeHub is already open, so the launcher reuses it and
  // never loads #tbdebrief. Deploy arms the same wait on the page itself, and it opens with no reload.
  console.log('\nDeploy from an open TradeHub');
  await js(`sessionStorage.removeItem('tb_debrief_wait'); 1`);
  await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
  await until("document.querySelector('.tb-navtab')", 30000);
  await sleep(1500);
  ok('opened with nothing armed: no Debrief', !(await js(`return !!document.querySelector('.dbr');`)));
  // The real Deploy button on Analysis (headless Chrome ignores its tradingautolaunch:// link).
  await js(`var t=document.querySelector('.tb-navtab[data-navid="analysis"]'); if(t) t.click(); 1`);
  await until("[...document.querySelectorAll('button')].some(function(b){return /Deploy/.test(b.textContent);})", 10000);
  await js(`__fakeFs.remote('dashboards/tradeboard_analysis', {cfg:${JSON.stringify({ ...cfg, aiSite: 'chatgpt', searches: ['Morning shipping topic'] })}}); 1`);
  await until("JSON.parse(localStorage.getItem('td6_analysis_cfg')).searches?.[0]==='Morning shipping topic'", 5000);
  await js(`window.__morningSearches=[]; window.tbDebriefSearch=async()=>({
    searchEntry:s=>({id:s,query:s}),
    refreshSearch:async e=>{window.__morningSearches.push(e.query); return {result:{at:Date.now(),sources:[],updates:[]},retryAt:Date.now()+1800000};}
  });
  [...document.querySelectorAll('button')].find(b=>/Deploy/.test(b.textContent)).click(); 1`);
  ok('the morning run refreshes saved searches before Debrief opens',
    await until("window.__morningSearches.includes('Morning shipping topic')", 5000) &&
    !(await js(`return !!document.querySelector('.dbr');`)));
  // The press is made to happen "an hour ago" (Date.now shifted for the click only): the mock's morning
  // never counts as in, so the wait then runs out at once and opens the Debrief, as it would after an hour.
  const t0 = Date.now() - 61 * 60 * 1000;
  await js(`var real=Date.now; Date.now=function(){ return real() - 61*60*1000; }; try { var b=[...document.querySelectorAll('button')].find(function(b){return /Deploy/.test(b.textContent);}); b.click(); } finally { Date.now=real; } 1`);
  ok('Deploy arms the wait and the Debrief opens on the page already open, no reload', await until("document.querySelector('.dbr')", 8000), String(t0));
  ok('...and the request is used up once it opened (a reload does not open it again)', !(await js(`return sessionStorage.getItem('tb_debrief_wait');`)));

  await js(`document.querySelector('.dbr button[aria-label="Close debrief"]').click(); 1`);
  await until("!document.querySelector('.dbr')", 3000);
  await js(`window.__morningPage = true;
    window.addEventListener('tb-debrief-arm', () => {
      window.__morningArmed = !!sessionStorage.getItem('tb_debrief_wait');
    }, { once: true });
    location.hash = '#tbdebrief'; 1`);
  ok('the morning fragment arms Debrief in the existing TradeHub page',
    await until("window.__morningPage && window.__morningArmed && !location.hash"));

  const real = errs.filter((e) => !/firebase|gstatic|googleapis|Failed to fetch|NetworkError|recaptcha|appCheck|App Check|finnhub|workers\.dev/i.test(e));
  ok('no page errors', !real.length, real.join(' | '));
  console.log(`\n  screenshots: ${SHOTS}`);
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

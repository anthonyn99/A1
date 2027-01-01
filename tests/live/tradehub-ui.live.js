// TradeHub's Control, Catalysts and News tabs (redesign, 2026-10-27). Real
// tradehub.html (TH_PAGE_FILE serves a work-in-progress copy), fake Firestore,
// fake newshub / trade-dashboard workers.
//
//   1. Control: the watchlist tiles render; Analysis ▸ Launch: the prompt list; Edit opens the
//      prompt in Notebook (instance prm) inside the Prompts card, seeded from its
//      Markdown; typing then Done writes Markdown back to the prompt; a new prompt
//      opens straight into the editor; a title typed in Notebook renames it;
//      leaving the tab mid-edit keeps the edit; the Playbook still opens beside it
//   2. Catalysts: day rows, the High tag in pastel red, the Earnings/Macro view
//   3. News: the feed, the pulse counts filter it, the Filters panel, Clear all
//   4. 390px: nothing scrolls sideways on any of the three; shots at both widths
//
// Run: node tests/live/tradehub-ui.live.js   (TH_PAGE_FILE=<copy> to test a copy)
'use strict';
const fs = require('fs');
const { connect, evalJs, sleep, shotPath } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const URL = ORIGIN + '/A1/tradehub.html';
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const NOW = Date.now();
const day = (n) => { const d = new Date(NOW + n * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const PROMPTS = { savedAt: NOW - 60000, prompts: [
  { id: 'p_a', name: 'Morning Macro', text: '## Overview\n\n- **Rates** first\n- Then earnings' },
  { id: 'p_b', name: 'Quick', text: 'Be brief.' },
] };
const src = (h, n, m) => ({ headline: h, url: 'https://example.com/' + encodeURIComponent(h), name: n, ts: NOW - m * 60000 });
const EVENTS = [
  { id: 'n1', primaryTicker: 'NVDA', additionalTickers: ['AMD'], sectors: ['Semiconductors'], impact: { tier: 'critical', score: 92 }, sentiment: { label: 'bull', score: 0.62 }, eventType: 'earnings', aiAnalyzed: true, ts: NOW - 10 * 60000,
    summary: 'Nvidia guides data-center revenue well above estimates as Blackwell ramps.', sources: [src('Why Nvidia Stock Just Jumped', 'Yahoo', 12), src('Nvidia raises guidance', 'Reuters', 30), src('Blackwell demand', 'Bloomberg', 50)] },
  { id: 'n2', primaryTicker: 'MU', sectors: ['Semiconductors'], impact: { tier: 'major', score: 74 }, sentiment: { label: 'bear', score: -0.4 }, eventType: 'analyst', aiAnalyzed: true, ts: NOW - 5 * 3600000,
    summary: 'Micron cut at two brokers on memory pricing worries.', sources: [src('Micron downgraded', 'CNBC', 300)] },
  { id: 'n3', primaryTicker: 'AMD', sectors: ['Semiconductors'], impact: { tier: 'notable', score: 40 }, sentiment: { label: 'neutral', score: 0 }, eventType: 'other', aiAnalyzed: true, ts: NOW - 20 * 3600000,
    summary: 'AMD to present at an investor conference next week.', sources: [src('AMD at conference', 'MarketWatch', 1200)] },
];
const GEN = NOW - 15 * 60000;
const CAL = [
  { id: 'c1', date: day(0), kind: 'macro', category: 'inflation', name: 'CPI Report', importance: 'high' },
  { id: 'c2', date: day(0), kind: 'earnings', category: 'earnings', name: 'NVDA Earnings', ticker: 'NVDA', when: 'amc', confirmed: true },
  { id: 'c6', date: day(1), kind: 'macro', category: 'housing', name: 'New Home Sales', importance: 'low' },
  { id: 'c3', date: day(2), kind: 'macro', category: 'fed', name: 'FOMC Rate Decision', importance: 'high' },
  { id: 'c4', date: day(3), kind: 'earnings', category: 'earnings', name: 'MU Earnings', ticker: 'MU', when: 'bmo', confirmed: false },
  { id: 'c5', date: day(5), kind: 'macro', category: 'jobs', name: 'Jobless Claims', importance: 'medium' },
  { id: 'c7', date: day(5), kind: 'macro', category: 'retail', name: 'Retail Sales', importance: 'high' },
];

const worker = {
  patterns: ['https://trade-dashboard.av1-2.workers.dev/*', 'https://tradeboard-api.av1.workers.dev/*', 'https://newshub-api.av1.workers.dev/*'],
  handle(req) {
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    if (/\/news\?/.test(req.url)) return { json: { events: EVENTS, generatedAt: GEN, cached: true } };
    if (/\/quotes\?/.test(req.url)) return { json: { quotes: { NVDA: { c: 182.4, dp: 4.21 }, MU: { c: 101.2, dp: -3.05 }, AMD: { c: 160.1, dp: 0.4 } }, asOf: NOW } };
    if (/\/rate-status/.test(req.url)) return { json: { used: 2, cooldownSec: 0 } };
    if (/\/calendar\?/.test(req.url)) return { json: { events: CAL } };
    // The official-schedule status the Catalysts note shows (newshub, 2026-11-09).
    if (/\/macro-schedule/.test(req.url)) return { json: { ok: true, status: { official: { cpi: ['2026'] }, warnings: [
      { code: 'window-estimated', level: 'warn', text: 'CPI, PPI, jobs report and JOLTS 2027 dates aren\'t published by the agencies yet (waiting on FRED (BLS\'s dates)), so they show as Est.' },
      { code: 'next-year-pending', level: 'info', text: '2027 schedule not out yet for CPI. It\'s picked up automatically the day it\'s published.' },
      { code: 'moved', level: 'info', text: 'CPI moved from Dec 10 to Dec 11 on the official schedule (yesterday). Catalysts follows it.' },
    ] } } };
    return { json: { ok: true } };
  },
};

(async () => {
  const c = await connect({ mock: firebaseMock(worker) });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 10000) / 250; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(250); } return false; };
  const size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  const shot = async (name) => { const s = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(shotPath(name), Buffer.from(s.result.data, 'base64')); };
  const tab = async (id) => { await js(`var t=[...document.querySelectorAll('.tb-navtab[data-navid="${id}"]')].find(b=>b.offsetParent); if(t) t.click(); 1`); await sleep(900); };
  const btn = (scope, text) => js(`var b=[...document.querySelectorAll('${scope} button')].find(x=>x.offsetParent&&x.innerText.trim().toUpperCase()==='${text}'.toUpperCase()); if(b){b.click();return true;} return false;`);
  const prompts = () => js(`return JSON.stringify((__fakeFs.docs['dashboards/tradeboard_prompts']||{}).prompts||[]);`).then(JSON.parse);
  const store = () => js(`return JSON.stringify(__fakeFs.docs['dashboards/tradehub_prompts']||null);`).then(JSON.parse);
  const editorOpen = (needle) => until(`(function(){ var h=document.querySelector('#tradeboard-root .tb-pr-host'), r=document.getElementById('prm-root'), e=document.getElementById('prm-page-editor'); return h && r && h.contains(r) && e && e.getAttribute('contenteditable')==='true' && ${needle ? `e.innerText.indexOf(${JSON.stringify(needle)})>=0` : 'true'}; })()`, 20000);
  // Done lives in Notebook's own title row (the done mount option), on the phone in its header.
  const done = () => js(`var b=[...document.querySelectorAll('#prm-root .nb-done-btn')].find(x=>x.offsetParent); if(b){b.click();return true;} return false;`);
  const typeEnd = async (text) => {
    await js(`var e=document.getElementById('prm-page-editor'); e.focus(); var r=document.createRange(); r.selectNodeContents(e); r.collapse(false); var s=getSelection(); s.removeAllRanges(); s.addRange(r); 1`);
    await c.send('Input.insertText', { text });
  };

  await size(1280, 900);
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10));
    sessionStorage.setItem('__fakefs_docs', JSON.stringify({
      'dashboards/tradeboard_prompts': ${JSON.stringify(PROMPTS)},
      'dashboards/tradeboard_watchlist': { tickers: ['NVDA','MU','AMD'], trash: [], savedAt: ${NOW} },
      'dashboards/tradeboard_news': { events: ${JSON.stringify(EVENTS)}, generatedAt: ${GEN}, savedAt: ${GEN} },
      'dashboards/market_calendar': { events: ${JSON.stringify(CAL)}, generatedAt: ${NOW - 3600000}, savedAt: ${NOW - 3600000}, wlSig: 'AMD,MU,NVDA' }
    })); 1`);
  await c.send('Page.navigate', { url: URL });
  if (!(await until("document.querySelector('.tb-navtab')", 15000))) throw new Error('TradeHub did not render');
  await sleep(2500);

  console.log('\nControl');
  await tab('prompt');   // Control: watchlists (its prompts moved to Analysis ▸ Launch, 2026-12-11)
  ok('the watchlist shows a tile per ticker', await until(`document.querySelectorAll('#tradeboard-root .ctl-tk').length===3`, 6000), await js(`return document.querySelectorAll('#tradeboard-root .ctl-tk').length;`));
  ok('Control no longer lists prompts', await js(`return !document.querySelector('#tradeboard-root .ana-prompts');`));
  await shot('tradehub-control');
  await js(`window.tbAnalysis && window.tbAnalysis.show('launch'); 1`);
  await tab('analysis');
  ok('the prompt list shows both prompts, the first selected', await until(`document.querySelectorAll('#tradeboard-root .ana-pchip').length===2 && document.querySelector('#tradeboard-root .ana-pchip.lit').innerText.indexOf('Morning Macro')>=0`, 6000));
  ok('the preview renders its Markdown', await js(`var p=document.querySelector('#tradeboard-root .ana-preview-doc'); return !!p && !!p.querySelector('h2') && /Rates/.test(p.innerText);`));
  await shot('tradehub-analysis-prompts');

  await btn('#tradeboard-root .ana-pm-tools', 'EDIT');
  ok('Edit opens the prompt in Notebook inside the Prompts card, seeded from its Markdown', await editorOpen('Rates'));
  ok('"Editing in T\'s Notebook" and Done sit in Notebook title row, beside the title; no bar above it', await js(`var w=document.querySelector('#prm-toolbar .nb-done'), t=document.getElementById('prm-entry-title-input'); return !!w && t.nextSibling===w && /^Editing in T's Notebook/.test(w.innerText) && !document.querySelector('#tradeboard-root .ana-pm-tools');`));
  ok('...as a Notebook instance without its sidebar', await js(`var s=document.getElementById('prm-sidebar'); return !s || getComputedStyle(s).display==='none' || s.getBoundingClientRect().width===0;`));
  ok('...and Launch\'s other cards step aside for the editor', await js(`return !!document.querySelector('#tradeboard-root .ana-page.ana-editing');`));
  await shot('tradehub-analysis-edit');
  await typeEnd(' Watch yields.');
  await sleep(3500);
  await done();
  await sleep(1800);
  let P = await prompts();
  const pa = P.find((p) => p.id === 'p_a') || {};
  ok('Done writes the text back to the prompt, as Markdown', /Watch yields\./.test(pa.text) && /\*\*Rates\*\*/.test(pa.text) && /^## Overview/.test(pa.text), JSON.stringify(pa));
  ok('...stamped with the page\'s time', pa.nbAt > 0, pa.nbAt);
  ok('...and the preview shows it', await until(`/Watch yields/.test((document.querySelector('#tradeboard-root .ana-preview-doc')||{}).innerText||'')`, 4000));
  let S = await store();
  ok('the page is saved in dashboards/tradehub_prompts', S && S.e_p_a && /Watch yields/.test(S.e_p_a.data.html), JSON.stringify(S && Object.keys(S)));

  await js(`[...document.querySelectorAll('#tradeboard-root .ana-pchip')].find(b=>/Quick/.test(b.innerText)).click(); 1`); await sleep(400);
  await btn('#tradeboard-root .ana-pm-tools', 'EDIT');
  ok('switching prompts opens the other one', await editorOpen('Be brief.'));
  await done(); await sleep(1200);
  P = await prompts();
  ok('opening without typing leaves the prompt as it was', (P.find((p) => p.id === 'p_b') || {}).text === 'Be brief.', JSON.stringify(P.find((p) => p.id === 'p_b')));

  await btn('#tradeboard-root .ana-prompts .ana-card-head', 'NEW'); await sleep(300);
  await js(`var i=document.querySelector('#tradeboard-root .ana-prompts .ctl-add input'); var set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i,'Earnings Recap'); i.dispatchEvent(new Event('input',{bubbles:true})); 1`);
  await btn('#tradeboard-root .ana-prompts .ctl-add', 'CREATE');
  ok('a new prompt opens straight into an empty editor', await editorOpen() && await js(`return document.getElementById('prm-page-editor').innerText.trim()==='' && (document.getElementById('prm-entry-title-input')||{}).value==='Earnings Recap';`));
  await typeEnd('Focus on guidance.');
  await js(`var t=document.getElementById('prm-entry-title-input'); t.value='Earnings Debrief'; t.dispatchEvent(new Event('input',{bubbles:true})); 1`);
  await sleep(3500);
  await done(); await sleep(1800);
  P = await prompts();
  const pn = P.find((p) => /^p_\d+$/.test(p.id)) || {};
  ok('its text is saved to the prompt list', pn.text === 'Focus on guidance.', JSON.stringify(pn));
  ok('a title typed in Notebook renames the prompt', pn.name === 'Earnings Debrief' && await js(`return [...document.querySelectorAll('#tradeboard-root .ana-pchip')].some(b=>/Earnings Debrief/.test(b.innerText));`), pn.name);

  await js(`[...document.querySelectorAll('#tradeboard-root .ana-pchip')].find(b=>/Quick/.test(b.innerText)).click(); 1`); await sleep(300);
  await btn('#tradeboard-root .ana-pm-tools', 'EDIT');
  await editorOpen('Be brief.');
  await typeEnd(' Short.');
  await sleep(400);
  await tab('playbook');
  ok('leaving the tab mid-edit keeps the edit', await until(`/Short\\./.test(((__fakeFs.docs['dashboards/tradeboard_prompts']||{}).prompts||[]).map(p=>p.text).join('|'))`, 6000), JSON.stringify(await prompts()));
  ok('the Playbook opens beside the prompts editor', await until(`(function(){ var r=document.getElementById('pb-root'), h=document.querySelector('#tradeboard-root .tb-pb-host'); return r && h && h.contains(r); })()`, 20000));
  await tab('analysis');
  ok('back on Analysis, the editor is closed and the preview shows the edit', await until(`!document.querySelector('#tradeboard-root .tb-pr-host') && /Short\\./.test((document.querySelector('#tradeboard-root .ana-preview-doc')||{}).innerText||'')`, 4000));

  console.log('\nCatalysts');
  await tab('catalysts');
  ok('a TaskHub column per day, today lit', await until(`document.querySelectorAll('#tradeboard-root .cat-col').length>=5 && !!document.querySelector('#tradeboard-root .cat-col.is-today[data-date="${day(0)}"]')`, 6000), await js(`return document.querySelectorAll('#tradeboard-root .cat-col').length;`));
  ok('every catalyst is a TaskHub card', await js(`return document.querySelectorAll('#tradeboard-root .cat-card').length===6;`), await js(`return document.querySelectorAll('#tradeboard-root .cat-card').length;`));
  ok('the High tag is pastel red', await js(`var t=[...document.querySelectorAll('#tradeboard-root .cat-imp')].find(x=>x.innerText==='High'); return !!t && getComputedStyle(t).color==='rgb(239, 154, 154)';`),
    await js(`var t=[...document.querySelectorAll('#tradeboard-root .cat-imp')].find(x=>x.innerText==='High'); return t?getComputedStyle(t).color:'none';`));
  ok('an earnings card says when it lands', await js(`return [...document.querySelectorAll('#tradeboard-root .cat-time')].some(x=>x.innerText==='After close') && [...document.querySelectorAll('#tradeboard-root .cat-time')].some(x=>x.innerText==='Before open');`));
  ok('the debrief ▶ shows exactly when catdebrief.js says the release is out', await js(`var c=document.querySelector('#tradeboard-root .cat-col[data-date="${day(0)}"]'); var card=[...c.querySelectorAll('.cat-card')].find(x=>/CPI Report/.test(x.innerText)); var due=A1Debrief.isDue({kind:'macro',category:'inflation',name:'CPI Report',date:'${day(0)}'},{hh:8,mm:30}); return !!card && !!card.querySelector('.cat-play')===due;`));
  ok('releases out together share ONE card, like TaskHub', await js(`var g=document.querySelector('#tradeboard-root .cat-col[data-date="${day(5)}"] [data-cat-group]'); return !!g && g.getAttribute('data-cat-group')==='2' && /2 releases/.test(g.innerText) && /Jobless Claims/.test(g.innerText) && /Retail Sales/.test(g.innerText);`));
  ok('a future release has no ▶', await js(`var c=document.querySelector('#tradeboard-root .cat-col[data-date="${day(2)}"]'); return !!c && !c.querySelector('.cat-play');`));
  ok('the macro schedule note: the warning in amber, the notes in a quiet list', await until(`(function(){ var n=[...document.querySelectorAll('#tradeboard-root .tbx-note')]; var w=n.find(x=>x.classList.contains('warn')&&/Macro dates/.test(x.innerText)); var q=n.find(x=>!x.classList.contains('warn')&&x.querySelectorAll('.cat-msnote li').length===2); return !!w && /2027 dates/.test(w.innerText) && !!q && /moved from Dec 10 to Dec 11/.test(q.innerText); })()`, 6000),
    await js(`return [...document.querySelectorAll('#tradeboard-root .tbx-note')].map(x=>x.className+': '+x.innerText).join(' | ');`));
  ok('the old "time to hardcode" reminder is gone', await js(`return !/hardcode/i.test(document.querySelector('#tradeboard-root').innerText);`));
  await shot('tradehub-catalysts');
  await js(`[...document.querySelectorAll('#tradeboard-root .cat-bar button')].find(b=>/^Earnings/.test(b.innerText)).click(); 1`); await sleep(300);
  ok('the Earnings view shows only earnings', await js(`return document.querySelectorAll('#tradeboard-root .cat-card').length===2 && [...document.querySelectorAll('#tradeboard-root .cat-chip')].every(x=>x.innerText==='Earnings');`), await js(`return document.querySelectorAll('#tradeboard-root .cat-card').length;`));
  await js(`[...document.querySelectorAll('#tradeboard-root .cat-bar button')].find(b=>/^All/.test(b.innerText)).click(); 1`);
  // Every switch, in every order, fades the list in (Macro → All once did nothing: the weeks were reused).
  await sleep(500);
  await js(`window.__real=Element.prototype.animate; Element.prototype.animate=function(k,o){ window.__moves.push(String(this.className)); return window.__real.call(this,k,o); }; 1`);
  for (const to of ['Macro', 'All', 'Earnings', 'All', 'Earnings', 'Macro', 'Earnings', 'All']) {
    await js(`window.__moves=[]; [...document.querySelectorAll('#tradeboard-root .cat-bar button')].find(b=>/^${to}/.test(b.innerText)).click(); 1`);
    await sleep(500);
    const moved = await js(`return JSON.stringify(window.__moves);`);
    ok(`switching to ${to} fades the list in`, /cat-weeks/.test(moved), moved);
  }
  await js(`Element.prototype.animate=window.__real; delete window.__real; delete window.__moves; 1`);
  await js(`document.querySelector('#tradeboard-root .cat-dgear').click(); 1`);
  ok('the gear opens Debrief settings in a popup', await until(`document.querySelectorAll('#tradeboard-root .dbf-modal .cat-debrief').length===1`, 3000));
  ok('its unit rows name who answers for each person', await js(`return [...document.querySelectorAll('#tradeboard-root .dbf-name')].map(x=>x.innerText).join('|')==="Tony · Orca|Veda · MAGI";`));
  await sleep(300); await shot('tradehub-debrief');
  await js(`document.querySelector('#tradeboard-root .dbf-modal').parentElement.click(); 1`); 
  ok('a click outside closes it', await until(`!document.querySelector('#tradeboard-root .dbf-modal')`, 3000));

  console.log('\nNews');
  await tab('news');
  ok('the feed shows every event', await until(`document.querySelectorAll('#tradeboard-root .nh-ev').length===3`, 8000), await js(`return document.querySelectorAll('#tradeboard-root .nh-ev').length;`));
  await sleep(800);
  await shot('tradehub-news');
  await js(`[...document.querySelectorAll('#tradeboard-root .nh-pulse button')].find(b=>/bullish/i.test(b.innerText)).click(); 1`); await sleep(300);
  ok('the Bullish count filters the feed', await js(`return document.querySelectorAll('#tradeboard-root .nh-ev').length===1 && /bullish/i.test(document.querySelector('#tradeboard-root .nh-results').innerText);`));
  await js(`[...document.querySelectorAll('#tradeboard-root .nh-tools button')].find(b=>/filters/i.test(b.innerText)).click(); 1`); await sleep(300);
  ok('Filters opens impact and sector', await js(`var p=document.querySelector('#tradeboard-root .nh-panel'); return !!p && /impact/i.test(p.innerText) && /sector/i.test(p.innerText);`));
  await js(`document.querySelector('#tradeboard-root .nh-clear').click(); 1`); await sleep(300);
  ok('Clear all brings the whole feed back', await js(`return document.querySelectorAll('#tradeboard-root .nh-ev').length===3;`));

  console.log('\nAnalysis');
  await tab('analysis');
  ok('Launch and Deploy sit above the prompts', await until(`(function(){ var h=document.querySelector('#tradeboard-root .ana-page .ana-actions'); return !!h && /launch analysis/i.test(h.innerText) && /deploy auto launch/i.test(h.innerText); })()`, 6000));
  ok('the prompt pills, the preview and Send to render', await js(`return document.querySelectorAll('#tradeboard-root .ana-pchip').length>=2 && !!document.querySelector('#tradeboard-root .ana-preview-doc') && /send to/i.test(document.querySelector('#tradeboard-root .ana-grid').innerText);`));
  await shot('tradehub-analysis');
  // Tap Morning Macro: it lights and its preview shows, in place (the prompts are edited here since 2026-12-11).
  await js(`[...document.querySelectorAll('#tradeboard-root .ana-pchip')].find(x=>/Morning Macro/.test(x.innerText)).click(); 1`); await sleep(400);
  ok('tapping a prompt shows it in the preview, in place', await until(`(function(){ var on=document.querySelector('#tradeboard-root .ana-pchip.lit'), p=document.querySelector('#tradeboard-root .ana-preview-doc'); return !!on && /Morning Macro/.test(on.innerText) && !!p && /Rates/.test(p.innerText); })()`, 4000),
    await js(`var on=document.querySelector('#tradeboard-root .ana-pchip.lit'); return on?on.innerText:'none';`));

  console.log('\nPhone width');
  await size(390, 844); await sleep(1000);
  for (const [id, name] of [['analysis', 'tradehub-analysis-phone'], ['news', 'tradehub-news-phone'], ['catalysts', 'tradehub-catalysts-phone'], ['prompt', 'tradehub-control-phone']]) {
    await tab(id); await sleep(600);
    if (id === 'catalysts') ok('catalysts: a phone stacks only the days that have something', await js(`var cols=[...document.querySelectorAll('#tradeboard-root .cat-col')].filter(c=>c.offsetParent); return cols.length===5 && cols.every(c=>c.querySelector('.cat-card')) && new Set(cols.map(c=>Math.round(c.getBoundingClientRect().left))).size===1;`),
      await js(`return [...document.querySelectorAll('#tradeboard-root .cat-col')].filter(c=>c.offsetParent).length;`));
    ok(id + ': nothing scrolls sideways', await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll('#tradeboard-root .tbx-page')].every(p=>p.scrollWidth<=p.clientWidth+1);`), await js(`return document.documentElement.scrollWidth;`));
    await shot(name);
    if (id === 'catalysts') {
      await js(`document.querySelector('#tradeboard-root .cat-dgear').click(); 1`);
      ok('the debrief panel fits a phone', await until(`!!document.querySelector('#tradeboard-root .dbf') && document.documentElement.scrollWidth <= window.innerWidth + 1 && document.querySelector('#tradeboard-root .dbf').scrollWidth <= document.querySelector('#tradeboard-root .dbf').clientWidth + 1`, 3000));
      await sleep(300); await shot('tradehub-debrief-phone');
      await js(`[...document.querySelectorAll('#tradeboard-root .dbf-modal button')].find(b=>/close/i.test(b.getAttribute('aria-label')||b.title||'')).click(); 1`); await sleep(300);
    }
  }
  await tab('analysis'); await sleep(600);
  await btn('#tradeboard-root .ana-pm-tools', 'EDIT');
  ok('the editor opens on a phone too', await editorOpen('Rates'));
  await sleep(500);
  await shot('tradehub-control-edit-phone');
  await done(); await sleep(800);
  console.log('  shots in ' + shotPath('tradehub-control').replace(/[^\\/]+$/, ''));
  ok('no page errors', errs.length === 0, errs.join(' | '));

  c.ws.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

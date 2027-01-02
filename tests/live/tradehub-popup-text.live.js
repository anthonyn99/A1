// No text leaves its box in any TradeHub popup (Tony 2027-01-02: a strategy's name ran out of "Claude's research").
// Every tab and every Helios sub-tab is opened, each kind of button on it is pressed, and each popup that opens is read
// twice: as it is, with everything unfolded, then with its words made three times longer. Text may not cross the edge of a
// box it sits in, and no popup may scroll sideways (a strip of pills marked data-sb-strip may).
//
// Run: CDP_PORT=93xx [W=390] [TAB=cortex,market] node tests/live/tradehub-popup-text.live.js   (SHOTS_DIR=... keeps pictures of the faults, with PICS=1 of every popup)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let pass = 0, fail = 0;
const NAME = 'Earnings beat, daily fair value gap retest above the 200-day (NEAR-MISS) held one quarter';
const mod = (file, call) => `import('/A1/TradeHub/ui/${file}').then(function(m){ ${call} }); return 1;`;
const RUNS = JSON.stringify([
  { id: 'r1', role: 'invest', session: 'invest', outcome: 'ok', started: 1798900000000, model: 'claude_code/opus', trials: 18, summary: 'Final Gate result, held-back data included: 2 of 2 proposals passed. More here.',
    results: [{ id: 'a', name: NAME, pass: true, published: true, version: 1 }, { id: 'b', name: NAME, pass: true }, { id: 'c', name: NAME, pass: false, reasons: ['The profit factor is under 1.2 on the held-back data and the trades are too few to judge it at all'] }, { retire: NAME, why: 'It lost money for six weeks in a row and never recovered from its largest fall' }] },
  { id: 'r2', session: 'study', outcome: 'no-edge', started: 1798890000000, model: 'claude_code/sonnet', summary: 'The one new post (@idristabrizi.', results: [] }]);
// Popups no button on a tab opens (an alert's link, a card's menu).
const EXTRA = { cortex: [
  ["Claude's research", `Promise.all([import('/A1/TradeHub/ui/cortex-drawer.js'),import('/A1/TradeHub/ui/cortex-lab.js')]).then(function(m){ var b=document.createElement('div'); b.className='nc-body'; m[1].labCard(b,{runs:${RUNS}}); m[0].openPanel("Claude's research",b); }); return 1;`],
  ['Helios issues', mod('cortex-issues.js', 'm.openIssues();')],
  ['The kit', mod('cortex-drawer.js', `m.openCard({title:${JSON.stringify(NAME)},eyebrow:'Swing desk',chips:[['Long and short'],[${JSON.stringify(NAME)},'good']],lead:${JSON.stringify(NAME)},facts:[['Profit and loss','+$12,345.67','up'],['Waiting for','The next earnings date']],sections:[['Why',[${JSON.stringify(NAME)},'https://example.com/a/very/long/address/without/any/space/in/it/that/must/still/wrap/inside']],['Numbers',m.kv([[${JSON.stringify(NAME)},${JSON.stringify(NAME)}],['Trades','12']])]],time:[['Opened',1798900000000],['Resolved',1798900000000]]});`)],
], trading: [
  ['Order ticket settings', mod('ticket-settings.js', 'm.openTicketSettings();')], ['A ticker', mod('ticker.js', "m.openTicker('NVDA');")],
  ['Order confirmation', mod('order-confirm.js', "m.openOrderConfirm({broker:'alpaca',order:{symbol:'NVDA',side:'buy',type:'limit',qty:5,limit_price:180,time_in_force:'day'},onPlace:function(){}});")],
  ['Alerts', mod('alerts.js', 'm.openList();')], ['A question', `window.uiConfirm(${JSON.stringify(NAME + ' ' + NAME)},{title:${JSON.stringify(NAME)}}); return 1;`],
], journal: [['New trade', 'window._tbOps.journal.manual(); return 1;']], news: [['Market Summary', 'window._tbOps.news.summary(); return 1;']] };

const BOXES = '.ncx-drawer,.stp-box,.tkp-box,.cpk,.cpw-box,.lvm-box,.tal-box,.ot-scrim>.ot,.tbmd,.tb-modal-inner,.nh-sum-card,.dbf-modal,.tb-pe-overlay>div,#uim-box,[role="dialog"]';
// In the page: the top popup, its faults, and the longer words.
const LIB = `
  window.__ptop=function(){ return [...document.querySelectorAll(${JSON.stringify(BOXES)})].filter(function(e){var r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>120&&r.height>60&&s.visibility!=='hidden'&&!e.closest('.nq-scrim,.nq-panel,[data-nq-dock],.hlv');}).pop()||null; };
  window.__press=function(b){ if(b.click) b.click(); else b.dispatchEvent(new MouseEvent('click',{bubbles:true})); };
  window.__pfault=function(B){   // STRIP: pills that scroll sideways on purpose
    var STRIP='[data-sb-strip],.tac-filters,.ncx-tabs,.ch-seg', out=[], seen={}, add=function(k,e,t,by){ var id=k+'|'+(e.className&&e.className.baseVal===undefined?e.className:e.tagName)+'|'+e.tagName; if(seen[id]) return; seen[id]=1; out.push(k+' '+Math.round(by)+'px <'+e.tagName.toLowerCase()+' '+String(e.className&&e.className.baseVal===undefined?e.className:'').slice(0,60)+'> "'+t.trim().slice(0,50)+'"'); };
    [B,...B.querySelectorAll('*')].forEach(function(e){ var s=getComputedStyle(e); if(/auto|scroll/.test(s.overflowX)&&e.scrollWidth>e.clientWidth+1&&e.clientWidth>0&&!e.closest(STRIP)&&!/INPUT|TEXTAREA|SELECT/.test(e.tagName)) add('sideways',e,e.textContent,e.scrollWidth-e.clientWidth); });
    var w=document.createTreeWalker(B,NodeFilter.SHOW_TEXT), n;
    while(n=w.nextNode()){
      if(!n.data.trim()||!n.parentElement||n.parentElement.closest('svg,script,style,option,select,'+STRIP)) continue;
      var ps=getComputedStyle(n.parentElement); if(ps.visibility==='hidden'||ps.clip==='rect(0px, 0px, 0px, 0px)'||ps.clipPath==='inset(50%)') continue;
      var g=document.createRange(); g.selectNodeContents(n); var rs=[...g.getClientRects()].filter(function(r){return r.width>1&&r.height>4;}); if(!rs.length) continue;
      var R=Math.max.apply(null,rs.map(function(r){return r.right;})), L=Math.min.apply(null,rs.map(function(r){return r.left;})), T=Math.min.apply(null,rs.map(function(r){return r.top;})), D=Math.max.apply(null,rs.map(function(r){return r.bottom;}));
      if(n.parentElement.closest('.sr-only,[aria-hidden="true"]')) continue;
      for(var e=n.parentElement;e;e=e.parentElement){
        var s=getComputedStyle(e), q=e.getBoundingClientRect(), by=Math.max(R-q.right,q.left-L);
        if(s.display==='inline'||s.display==='contents'){ if(e===B) break; continue; }
        if(by>1.5&&s.textOverflow==='ellipsis'&&s.overflowX!=='visible') break;
        var boxed=e===B||parseFloat(s.borderRightWidth)>0||s.overflowX!=='visible';
        if(boxed&&by>1.5){ add('out',e,n.data,by); break; }
        if(e!==B&&parseFloat(s.borderBottomWidth)>0&&parseFloat(s.borderTopWidth)>0&&s.overflowY==='visible'&&D-q.bottom>2){ add('below',e,n.data,D-q.bottom); break; }
        if(e===B) break;
      }
    }
    return out;
  };
  window.__plong=function(B){ var w=document.createTreeWalker(B,NodeFilter.SHOW_TEXT), n, a=[]; while(n=w.nextNode()) a.push(n);
    a.forEach(function(n){ var t=n.data.trim(), p=n.parentElement; if(t.length<12||!/[a-z]{3}.* /i.test(t)||!p||p.closest('button,summary,th,svg,option,select,label,textarea,[contenteditable],time,[class*=pill],[class*=badge],[role=tab]')||/\\d{1,2}:\\d\\d|\\bago\\b/.test(t)) return; n.data=t+' '+t+' '+t; }); };
  window.__pclose=function(){ for(var i=0;i<6;i++){ var B=__ptop(); if(!B) return 1; var x=[...B.querySelectorAll('button')].find(function(k){return k.getClientRects().length&&/^(close|cancel|not now|no\\b|×|✕)/i.test((k.getAttribute('aria-label')||k.textContent).trim());}); if(x) x.click(); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); if(__ptop()===B&&B.parentElement) ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function(k){ B.parentElement.dispatchEvent(new MouseEvent(k,{bubbles:true})); }); } return !__ptop(); };
  window.__pkey=function(b){ return [...b.attributes].filter(function(a){return /^data-/.test(a.name)&&!/hover|help/.test(a.name);}).map(function(a){return a.name;}).sort().join(',')+'|'+String(b.className).replace(/is-[\\w-]+|active|on\\b/g,'').trim()+'|'+(b.attributes.length<4?(b.getAttribute('aria-label')||b.textContent).trim().slice(0,18):''); };
  window.__pbtns=function(){ var R=document.querySelector('#tradeboard-root'); return [...R.querySelectorAll('button,[role=button],a[data-ticker],tr[tabindex],[data-ncx-event],[data-ncx-strat]')].filter(function(b){ return b.getClientRects().length&&!b.disabled&&!b.closest('.tb-side,.tb-sidebar,nav,.nq-launch,.nq-panel,.nq-scrim,.a1-edge,.tb-bottomnav,[data-nq-dock],#nbk,.nbk')&&!/^(a1-edge|nq-)/.test(String(b.className))&&!b.matches('[role=tab],[data-navid],[data-lay-help],[data-tb-help],[data-act],[data-nq-launch],[data-nq-mic]')&&!/lock|delete|remove|sign out|download|export|fullscreen|full screen/i.test((b.getAttribute('aria-label')||'')+' '+b.textContent.slice(0,40)); }); };`;

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const c = await connect({ mock: { patterns: [...api.mock.patterns, BOT + '/*'], handle: (r) => (r.url.startsWith(BOT) ? bot.handle(r) : base(r)) } });
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, until, boot, tab, shot } = driver(c);
    for (const w of process.env.W ? [Number(process.env.W)] : [1600, 820, 390]) {
      const h = w < 600 ? 800 : 1000, touch = w < 1000;
      console.log('\n' + w + ' px');
      await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, screenWidth: w, screenHeight: h, deviceScaleFactor: 1, mobile: touch });
      await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
      await boot(); await js(LIB + ` var i=document.querySelector('#tb-intro'); if(i) i.remove(); return 1;`);
      const done = new Set(); let n = 0, stuck = false;
      const check = async (where) => {
        const key = await js(`var B=__ptop(); return B?((B.className||B.id||(B.parentElement||{}).className)+'|'+[...B.attributes].filter(function(a){return /^data-/.test(a.name);}).map(function(a){return a.name;}).join()+'|'+((B.querySelector('.ncx-dtitle,h2,h3,b')||B).textContent||'').slice(0,24)):'';`);
        if (!key) return false;
        if (!done.has(key)) {
          done.add(key); n++;
          const faults = [];
          const read = async (tag) => { const f = await js(`var B=__ptop(); if(!B) return []; B.querySelectorAll('details').forEach(function(d){d.open=true;}); return __pfault(B);`); for (const x of f || []) faults.push(tag + x); if ((f || []).length) { await js(`document.querySelectorAll('#tb-intro').forEach(function(x){x.remove();}); return 1;`); await sleep(120); } if ((f || []).length) await shot(`text-${w}-${n}${tag ? '-long' : ''}`); };
          await read(''); if (process.env.PICS) { await js(`document.querySelectorAll('#tb-intro').forEach(function(x){x.remove();}); return 1;`); await sleep(150); await shot(`pic-${w}-${n}`); }
          const tabs = await js(`var B=__ptop(); return B?B.querySelectorAll('[role=tab]').length:0;`);
          for (let i = 0; i < Math.min(tabs, 10); i++) { await js(`var t=__ptop()&&__ptop().querySelectorAll('[role=tab]')[${i}]; if(t) t.click(); return 1;`); await sleep(350); await read('tab ' + (i + 1) + ': '); }
          await js(`var B=__ptop(); if(B) __plong(B); return 1;`); await sleep(80); await read('long: ');
          const uniq = [...new Set(faults)];
          if (uniq.length) { fail++; console.log(`  FAIL ${where}: ${key.slice(0, 90)}`); for (const x of uniq.slice(0, 14)) console.log('         ' + x); } else { pass++; console.log(`  ok   ${where}: ${key.slice(0, 90)}`); }
        }
        await js('return __pclose();'); await sleep(260);
        if (await js('return !!__ptop();')) { await sleep(400); await js('return __pclose();'); await sleep(300); }
        if (await js('return !!__ptop();')) { console.log('       would not close, the page starts again: ' + key.slice(0, 70)); stuck = true; }
        return true;
      };
      const fresh = async (t) => { await boot(); await js(LIB + ` var i=document.querySelector('#tb-intro'); if(i) i.remove(); return 1;`); await tab(t); await sleep(t === 'cortex' ? 2200 : 1300); };
      const crawl = async (where, back, t0) => {
        const tried = new Set();
        for (let i = 0; i < 70; i++) {
          const k = await js(`var t=${JSON.stringify([...tried])}; var b=__pbtns().find(function(x){return t.indexOf(__pkey(x))<0;}); if(!b) return ''; var k=__pkey(b); b.scrollIntoView({block:'center'}); __press(b); return k||'?';`);
          if (!k) break;
          tried.add(k); await sleep(420);
          if (!(await check(where)) || stuck) { if (stuck || !(await js(back.test))) { if (stuck) { stuck = false; await fresh(t0); } await back.go(); } }
        }
      };
      for (const t of process.env.TAB ? process.env.TAB.split(',') : ['cortex', 'portfolio', 'market', 'charts', 'scanner', 'trading', 'journal', 'catalysts', 'control', 'news', 'analysis']) {
        await tab(t); await sleep(t === 'cortex' ? 2200 : 1400);
        for (const [name, open] of EXTRA[t] || []) { await js(open); if (await until('!!__ptop()', 6000)) { await sleep(700); await check(name); } else { fail++; console.log('  FAIL ' + name + ' did not open'); } }
        if (t === 'cortex') {
          const subs = await js(`return [...document.querySelectorAll('[data-ncx-sub]')].map(function(b){return b.dataset.ncxSub;});`);
          for (const s of subs) { const go = async () => { if (!(await js('return !!document.querySelector("[data-ncx-sub]");'))) await fresh(t); await js(`var b=document.querySelector('[data-ncx-sub="${s}"]'); if(b) b.click(); return 1;`); await sleep(1100); }; await go(); await crawl('Helios ' + s, { test: `return !!document.querySelector('[data-ncx-sub="${s}"].is-on');`, go }, t); }
        } else await crawl(t, { test: `return !!document.querySelector('.tb-navtab[data-navid="${t}"]');`, go: () => fresh(t) }, t);
      }
      console.log(`  ${n} popups read`);
    }
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();

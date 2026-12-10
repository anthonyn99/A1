'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9434';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;window.__long=[];try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__long.push([Math.round(e.startTime), Math.round(e.duration)]);});}).observe({type:'longtask',buffered:true});}catch(e){}` });
  const { js, until, size, boot, tab } = driver(c);
  await size(1280, 900);
  await boot({ quant: true }); await tab('market'); await sleep(3000);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
  await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000);
  await sleep(2500);
  if (process.env.HASOFF) console.log('removed:', await js(`var n=0, re=new RegExp(${JSON.stringify(process.env.HASOFF)}); function walk(list){ for (var i=list.length-1;i>=0;i--){ var r=list[i]; if (r.cssRules && !r.selectorText) walk(r.cssRules); else if (r.selectorText && r.selectorText.indexOf(":has(") >= 0 && re.test(r.selectorText)) { (r.parentRule||r.parentStyleSheet).deleteRule(i); n++; } } } for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch(e){} } return n;`));
  if (process.env.HASLIST) console.log(await js(`var out=[]; function walk(list,h){ for (var i=0;i<list.length;i++){ var r=list[i]; if (r.cssRules && !r.selectorText) walk(r.cssRules,h); else if (r.selectorText && /:has\\(/.test(r.selectorText) && !/#tradeboard-root:has\\(/.test(r.selectorText)) out.push((h||'inline').split('/').pop()+' :: '+r.selectorText.slice(0,150)); } } for (const sh of document.styleSheets) { try { walk(sh.cssRules, sh.href); } catch(e){} } return out.join('\\n');`));
  console.log('chain:', await js(`var e=document.querySelector('[data-nq-dock]'), out=[]; while(e){ out.push(e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+(e.className&&typeof e.className==='string'?'.'+e.className.trim().split(/\\s+/).slice(0,3).join('.'):'')); e=e.parentElement; } return out.join(' < ');`));
  console.log('AB:', await js(`var L=document.querySelector('[data-nq-list]'); var t0, A=0, B=0, C=0;
    var host=document.createElement('div'); L.appendChild(host); var tn=document.createTextNode('x'); host.appendChild(tn); getComputedStyle(host).color;
    for (var k=0;k<20;k++){ t0=performance.now(); var d=document.createElement('div'); d.className='nq-sec-text'; d.textContent='chunk '+k; host.replaceChildren(d); getComputedStyle(d).color; A+=performance.now()-t0; }
    host.replaceChildren(tn);
    for (var k=0;k<20;k++){ t0=performance.now(); tn.data='chunk '+k; getComputedStyle(host).color; B+=performance.now()-t0; }
    for (var k=0;k<20;k++){ t0=performance.now(); host.setAttribute('data-x', k); getComputedStyle(host).color; C+=performance.now()-t0; }
    host.remove(); return JSON.stringify({ replaceEl: Math.round(A), textOnly: Math.round(B), attrOnly: Math.round(C) });`));
  await js('window.__long=[]; 1');
  const evs = []; c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Tracing.dataCollected') evs.push(...m.params.value); });
  if (process.env.ABONLY) process.exit(0);
  await c.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' });
  await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value='Is NVDA a buy here?'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
  await until(`(function(){var a=[...document.querySelectorAll('[data-nq-a]')].pop(); return a && /done|failed/.test(a.dataset.state);})()`, 15000);
  await sleep(500);
  await c.send('Tracing.end'); await sleep(2500);
  console.log('long:', await js(`return JSON.stringify(window.__long);`));
  const sum = new Map(), big = [];
  for (const e of evs) if (e.ph === 'X' && e.dur) { sum.set(e.name, (sum.get(e.name) || 0) + e.dur); if (e.dur > 40000 && /Layout|UpdateLayoutTree|Paint|Layerize|PrePaint|FunctionCall|RunTask|ParseHTML|Commit/.test(e.name)) big.push([e.name, Math.round(e.dur/1000), JSON.stringify(e.args && (e.args.data || e.args.beginData) || {}).slice(0, 160)]); }
  console.log([...sum].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => (v / 1000).toFixed(0) + 'ms ' + k).join('\n'));
  console.log(big.slice(0, 25).map((x) => x.join(' | ')).join('\n'));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

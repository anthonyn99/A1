// The order ticket keeps your place (Tony 2026-12-01: "if i click plus or minus in any of the boxes, it shifts the scroll to
// the top again. dont"): on the Trading tab's Trade card, scrolled down, every − / +, quick size and switch leaves the scroll
// where it was; the numbers in the boxes are big enough to read (14 px+) and the − / + buttons wider.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-ticket-scroll.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  await size(1280, 760);   // short: the Trade card scrolls
  await boot({ quant: true });
  await tab('trading');
  const T = `document.querySelector('.lay-card[data-card="trade"] [data-order-ticket]')`;
  // The Trade card: Add card ▸ Trade (when the layout does not have it yet).
  await until(`document.querySelector('[data-trading-tab] [data-lay-add]')`, 15000);
  await js(`if(!${T}){ var s=document.querySelector('[data-trading-tab] [data-lay-add]'); s.value='trade'; s.dispatchEvent(new Event('change',{bubbles:true})); } 1`);
  ok('the Trade card has its ticket', await until(T, 15000));
  await js(`var i=${T}.querySelector('[data-ot-symbol]'); i.value='INTC'; i.dispatchEvent(new Event('input',{bubbles:true})); 1`);
  await js(`${T}.querySelector('[data-ot-type="limit"]').click(); 1`); await sleep(100);
  await js(`var t=${T}; if(!t.querySelector('[data-ot-sl]').checked) t.querySelector('[data-ot-sl]').click(); if(!t.querySelector('[data-ot-tp]').checked) t.querySelector('[data-ot-tp]').click(); 1`);
  await sleep(700);
  // Every scrollable box around the ticket (the card body, the ticket itself), scrolled to its bottom.
  const scrollers = `(function(){ var out=[], n=${T}; while(n && n!==document.body){ if(n.scrollHeight>n.clientHeight+4 && /auto|scroll/.test(getComputedStyle(n).overflowY)) out.push(n); n=n.parentElement; } return out; })()`;
  const n = await js(`var s=${scrollers}; s.forEach(function(x){ x.scrollTop=Math.round((x.scrollHeight-x.clientHeight)/2); }); return s.length;`);
  ok('the card scrolls (a short window)', n >= 1, n);
  const pos = () => js(`return JSON.stringify(${scrollers}.map(function(x){ return Math.round(x.scrollTop); }));`);
  for (const [what, sel] of [['− / + on the take profit', '[data-ot-step="tpPrice+"]'], ['− / + on the stop loss', '[data-ot-step="slPrice-"]'], ['− / + on the limit', '[data-ot-step="limit+"]'], ['a quick size', '[data-ot-quick="50"]'], ['+1', '[data-ot-quick="+1"]'], ['the stop loss switch', '[data-ot-sl]']]) {
    const before = await pos();
    const heights = () => js(`return [].map.call(${T}.children, function(e){ return (e.className.split(' ')[0] || e.tagName) + ':' + Math.round(e.getBoundingClientRect().height); }).join(' ');`);
    const hb = process.env.TICKET_DIAG ? await heights() : '';
    // A real mouse click (it focuses the button first, as Tony's does).
    const at = JSON.parse(await js(`var b=${T}.querySelector('${sel}'); var r=(b.type==='checkbox'?b.parentElement:b).getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});`));
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(250);
    const after = await pos();
    if (process.env.TICKET_DIAG && before !== after) console.log('     before ' + hb + '\n     after  ' + await heights());
    ok(`${what}: the scroll stays where it was`, before === after, before + ' -> ' + after);
  }
  // The New order popup scrolls on its own in a short window: the same clicks, the same rule.
  await js(`document.querySelector('[data-pp-new]').click(); 1`);
  const P = `document.querySelector('.ot-scrim [data-order-ticket]')`;
  ok('the New order popup opens', await until(P, 3000));
  await js(`var i=${P}.querySelector('[data-ot-symbol]'); i.value='INTC'; i.dispatchEvent(new Event('input',{bubbles:true})); 1`);
  await js(`${P}.querySelector('[data-ot-type="limit"]').click(); 1`); await sleep(100);
  await js(`var t=${P}; if(!t.querySelector('[data-ot-sl]').checked) t.querySelector('[data-ot-sl]').click(); if(!t.querySelector('[data-ot-tp]').checked) t.querySelector('[data-ot-tp]').click(); 1`);
  await sleep(500);
  const scrolls = await js(`var p=${P}; p.scrollTop=Math.round((p.scrollHeight-p.clientHeight)/2); return p.scrollHeight > p.clientHeight + 4 ? p.scrollTop : -1;`);
  ok('the popup scrolls (a short window)', scrolls > 0, scrolls);
  for (const [what, sel] of [['popup: − / + on the take profit', '[data-ot-step="tpPrice+"]'], ['popup: − / + on the limit', '[data-ot-step="limit-"]'], ['popup: a quick size', '[data-ot-quick="100"]'], ['popup: +1', '[data-ot-quick="+1"]']]) {
    const before = await js(`return ${P}.scrollTop;`);
    const at = JSON.parse(await js(`var r=${P}.querySelector('${sel}').getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});`));
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(250);
    const after = await js(`return ${P}.scrollTop;`);
    ok(`${what}: the scroll stays where it was`, before === after, before + ' -> ' + after);
  }
  await js(`${P}.querySelector('[data-ot-cancel]').click(); 1`);
  const look = JSON.parse(await js(`var t=${T}, i=t.querySelector('[data-ot-limit]'), b=t.querySelector('[data-ot-step="limit+"]'); return JSON.stringify({font: parseFloat(getComputedStyle(i).fontSize), bw: b.getBoundingClientRect().width, bfont: parseFloat(getComputedStyle(b).fontSize)});`));
  ok('the numbers in the boxes are 14 px or more', look.font >= 14, JSON.stringify(look));
  ok('the − / + buttons are wider (40 px+) with a bigger sign', look.bw >= 40 && look.bfont >= 16, JSON.stringify(look));
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

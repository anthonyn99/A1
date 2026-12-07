// The order ticket laid out as Webull's (Tony 2026-12-01): its sections in order (Symbol, Side, Order type, Quantity
// with quick sizes, Time in force, Stop loss | Take profit side by side, the send button full width, the summary rows),
// with a screenshot of each width for the eye.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-ticket-shot.live.js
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
  const { js, until, size, boot, tab, shot } = driver(c);
  const T = `document.querySelector('.ot-scrim [data-order-ticket]')`;
  const setField = (k, v) => js(`var i=${T}.querySelector('[data-ot-${k}]'); i.value=${JSON.stringify(String(v))}; i.dispatchEvent(new Event('input',{bubbles:true})); 1`);
  const press = (sel) => js(`var b=${T}.querySelector('${sel}'); b.click(); 1`);
  for (const w of [1280, 390]) {
    console.log(`\n${w} px`);
    await size(w, w < 600 ? 844 : 960);
    await boot({ quant: true });
    await tab('trading');
    await until(`document.querySelector('[data-pp-new]')`, 15000);
    await js(`document.querySelector('[data-pp-new]').click(); 1`);
    ok('the ticket opens', await until(T, 3000));
    await setField('symbol', 'INTC'); await press('[data-ot-type="limit"]'); await setField('limit', '60.10');
    await press('[data-ot-quick="10"]');
    ok('a quick size sets the quantity (10)', await js(`return ${T}.querySelector('[data-ot-size]').value === '10';`));
    await press('[data-ot-quick="+1"]');
    ok('+1 adds one share', await js(`return ${T}.querySelector('[data-ot-size]').value === '11';`));
    await press('[data-ot-sl]'); await press('[data-ot-tp]');
    await setField('slPrice', '59.50'); await setField('tpPrice', '61.50');
    await sleep(200);
    const order = await js(`var t=${T}, k=[...t.children].map(function(e){ var l=e.querySelector(':scope>.ot-lbl>span'); return l ? l.textContent : e.className.split(' ')[0]; }); return k.join('|');`);
    ok('sections in Webull\'s order: symbol, Side, Order type, Quantity, Time in force, legs, send, summary', /ot-symrow\|Side\|Order type\|Quantity\|Time in force\|ot-legs.*ot-acts\|ot-figs/.test(order), order);
    ok('Stop loss and Take profit side by side on a wide ticket, each with its est. P&L', await js(`var a=${T}.querySelector('[data-ot-leg="sl"]').getBoundingClientRect(), b=${T}.querySelector('[data-ot-leg="tp"]').getBoundingClientRect(); return (${w} < 600 || Math.abs(a.top-b.top) < 2 && a.right <= b.left) && /Est\\. P&L/.test(${T}.querySelector('[data-ot-leg="sl"]').innerText) && ${T}.querySelector('[data-ot-slloss]').textContent === '−$6.60';`));
    ok('the send button spans the ticket', await js(`var g=${T}.querySelector('[data-ot-go]').getBoundingClientRect(), t=${T}.getBoundingClientRect(); return g.width > t.width * 0.8;`));
    ok('the summary is rows: amount, buying power after, shares, reward to risk', await js(`return ${T}.querySelectorAll('.ot-figs .ot-kv').length === 4 && /Estimated amount/.test(${T}.querySelector('.ot-figs').innerText);`));
    ok('nothing sideways', await js(`var t=${T}; return t.scrollWidth <= t.clientWidth + 1;`));
    await shot(`ticket-${w}`);
    ok('the popup has Cancel and no × beside it', await js(`return !!${T}.querySelector('[data-ot-cancel]') && !${T}.querySelector('.ot-x, [data-ot-close]');`));
    await js(`${T}.querySelector('[data-ot-cancel]').click(); 1`);
    ok('Cancel closes the popup', await until(`!document.querySelector('.ot-scrim [data-order-ticket]')`, 2000));
  }
  // Batch 5 D2 (the 23-hour market): Webull's ticket offers Regular | Extended | Overnight | 24 hours on a limit day order;
  // Overnight / 24 hours drop the Stop loss and Take profit (a plain limit order there) and fit at phone width.
  for (const w of [1280, 390]) {
    await size(w, w < 600 ? 844 : 960); await boot({ quant: true }); await tab('trading');
    await until(`document.querySelector('[data-trade-broker]') && document.querySelector('[data-pp-new]')`, 15000);
    await js(`var s=document.querySelector('[data-trade-broker]'); s.value='webull'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
    await sleep(600);
    await js(`document.querySelector('[data-pp-new]').click(); 1`);
    await until(T, 3000);
    await setField('symbol', 'INTC'); await press('[data-ot-type="limit"]'); await setField('limit', '60.10');
    const pills = await js(`return [].map.call(${T}.querySelectorAll('[data-ot-session]'), function(b){ return b.dataset.otSession + ':' + b.textContent; }).join('|');`);
    ok(`${w} px Webull: four session pills`, pills === 'core:Regular|ext:Extended|night:Overnight|all_day:24 hours', pills);
    await press('[data-ot-session="night"]'); await sleep(150);
    ok(`${w} px Webull Overnight: no Stop loss / Take profit, nothing sideways, every pill inside`, await js(`var t=${T}, tr=t.getBoundingClientRect(); return !t.querySelector('[data-ot-sl]') && t.scrollWidth <= t.clientWidth + 1
      && [].every.call(t.querySelectorAll('[data-ot-session]'), function(b){ var r=b.getBoundingClientRect(); return r.right <= tr.right + 0.5 && r.left >= tr.left - 0.5; });`));
    await shot(`ticket-webull-night-${w}`);
    await js(`${T}.querySelector('[data-ot-cancel]').click(); 1`);
    await js(`var s=document.querySelector('[data-trade-broker]'); s.value='alpaca'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
    await sleep(300);
  }
  // The narrow Trade card (Tony 2026-12-01: "the narrow version is completely unoptimized"): the ticket lays out by its
  // own width, so a 340 px and a 300 px ticket on a wide screen get the compact layout.
  await size(1280, 960); await boot({ quant: true }); await tab('trading');
  await until(`document.querySelector('[data-trading-tab] [data-lay-add]')`, 15000);
  const C = `document.querySelector('.lay-card[data-card="trade"] [data-order-ticket]')`;
  await js(`if(!${C}){ var s=document.querySelector('[data-trading-tab] [data-lay-add]'); s.value='trade'; s.dispatchEvent(new Event('change',{bubbles:true})); } 1`);
  await until(C, 15000);
  await js(`var i=${C}.querySelector('[data-ot-symbol]'); i.value='INTC'; i.dispatchEvent(new Event('input',{bubbles:true})); var t=${C}; if(!t.querySelector('[data-ot-sl]').checked) t.querySelector('[data-ot-sl]').click(); if(!t.querySelector('[data-ot-tp]').checked) t.querySelector('[data-ot-tp]').click(); 1`);
  await sleep(400);
  for (const w of [340, 300]) {
    await js(`var t=${C}; t.style.width='${w}px'; t.style.maxWidth='${w}px'; 1`); await sleep(250);
    const m = JSON.parse(await js(`var t=${C}, tr=t.getBoundingClientRect(), q=[].map.call(t.querySelectorAll('.ot-quick .ot-q'), function(b){return b.getBoundingClientRect();}),
      sl=t.querySelector('[data-ot-leg="sl"]').getBoundingClientRect(), tp=t.querySelector('[data-ot-leg="tp"]').getBoundingClientRect(),
      pin=t.querySelector('[data-ot-slPrice]'), types=[].map.call(t.querySelectorAll('[data-ot-type]'), function(b){return b.getBoundingClientRect();});
      return JSON.stringify({ over: t.scrollWidth - t.clientWidth, quickIn: q.every(function(r){ return r.right <= tr.right + 0.5 && r.left >= tr.left - 0.5; }),
        stacked: tp.top >= sl.bottom - 1, price: Math.round(pin.getBoundingClientRect().width), typesIn: types.every(function(r){ return r.right <= tr.right + 0.5; }) });`));
    ok(`${w} px ticket: nothing sideways, every quick size and order type inside`, m.over <= 1 && m.quickIn && m.typesIn, JSON.stringify(m));
    ok(`${w} px ticket: Stop loss and Take profit stacked, each price box wide enough to read (120 px+)`, m.stacked && m.price >= 120, JSON.stringify(m));
    await js(`${C}.closest('.lay-card').scrollIntoView({block:'start'}); 1`);
    await shot(`ticket-narrow-${w}`);
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

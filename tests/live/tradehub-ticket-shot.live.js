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
    await js(`${T}.querySelector('[data-ot-close]').click(); 1`);
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

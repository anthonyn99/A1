// TradeHub Charts: the ticker in the chart card's header is a box (Tony 2026-11-30). Click it, type any ticker,
// Enter loads it (bars asked for that ticker); the watchlist row lights only when the ticker is on the list;
// Escape puts the old one back; the × (clearbox.js) empties it; at phone width it works the same.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-chart-ticker-box.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const TAB = `document.querySelector('[data-charts]').__charts`, CH = `${TAB}.active()`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const type = async (text) => { for (const ch of text) await c.send('Input.dispatchKeyEvent', { type: 'char', text: ch }); };
  const key = async (k, code, vk) => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: String.fromCharCode(13), unmodifiedText: String.fromCharCode(13) } : {}) }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
  const sel = (sym) => js(`return [...document.querySelectorAll('[data-charts] .is-on[data-sym]')].map(function(e){return e.dataset.sym;}).join(',');`);

  for (const [w, h] of [[1504, 900], [390, 844]]) {
    await size(w, h);
    await boot({ quant: true });
    await tab('charts');
    await until(`${TAB} && ${CH} && document.querySelector('[data-charts] [data-ch-sym]')`, 20000); await sleep(800);
    const start = await js(`return ${CH}.get().symbol;`);
    console.log(`\n${w} px (opens on ${start}, row lit: ${await sel()})`);
    ok(`${w} px: the opening ticker's watchlist row is lit`, (await sel()) === start);
    await js(`document.querySelector('[data-charts] [data-ch-sym]').click(); 1`);
    ok(`${w} px: a click turns the ticker into a focused box holding it, selected`, await until(`document.activeElement && document.activeElement.matches('[data-ch-sym-in]') && document.activeElement.value === '${start}'`, 3000));
    await type('zzzq');
    ok(`${w} px: typing replaces it, in capitals`, await js(`return document.activeElement.value;`) === 'ZZZQ');
    const asked0 = api.asked.length;
    await key('Enter', 'Enter', 13);
    ok(`${w} px: Enter loads it`, await until(`${CH}.get().symbol === 'ZZZQ' && document.querySelector('[data-charts] [data-ch-sym]').textContent === 'ZZZQ'`, 5000));
    ok(`${w} px: ...asking for that ticker's bars`, await until(`1`, 10) && (await (async () => { await sleep(1500); return api.asked.slice(asked0).some((a) => /symbol=ZZZQ/.test(a.p + (a.q || '')) || /ZZZQ/.test(JSON.stringify(a))); })()));
    ok(`${w} px: a ticker not on the watchlist leaves no row lit`, (await sel()) === '');
    await js(`document.querySelector('[data-charts] [data-ch-sym]').click(); 1`);
    await until(`document.activeElement && document.activeElement.matches('[data-ch-sym-in]')`, 3000);
    await type(start.toLowerCase()); await key('Enter', 'Enter', 13);
    ok(`${w} px: typing a watchlist ticker lights its row again`, await until(`${CH}.get().symbol === '${start}'`, 5000) && (await sel()) === start);
    await js(`document.querySelector('[data-charts] [data-ch-sym]').click(); 1`);
    await until(`document.activeElement && document.activeElement.matches('[data-ch-sym-in]')`, 3000);
    await type('MU'); await key('Escape', 'Escape', 27);
    ok(`${w} px: Escape puts the old ticker back, nothing loaded`, await until(`!document.querySelector('[data-ch-sym-in]')`, 3000) && await js(`return ${CH}.get().symbol;`) === start);
    if (w > 800) {
      await js(`document.querySelector('[data-charts] [data-ch-sym]').click(); 1`);
      await until(`document.activeElement && document.activeElement.matches('[data-ch-sym-in]')`, 3000);
      const x = await until(`(function(){ var b=document.querySelector('.tb-clearbox.is-on'); return !!b; })()`, 3000);
      ok(`${w} px: the box carries the × at its right end`, x);
      if (x) { await js(`var b=document.querySelector('.tb-clearbox.is-on'); b.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); b.click(); 1`); await sleep(300); }
      ok(`${w} px: the × empties it and the box stays open`, await js(`var i=document.querySelector('[data-ch-sym-in]'); return !!i && i.value === '';`));
      await key('Escape', 'Escape', 27);
    }
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

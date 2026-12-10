// Refresh buttons behave like Portfolio's (Tony 2026-12-01): pressed, the arrow folds into the purple-pink loading ring (2026-12-10), the button is locked and its
// tooltip says "Refreshing…"; when the read is done it is pressable again with its own tooltip. Scanner (new) and Market.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-refresh-spin.live.js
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
  await size(1400, 900);
  await boot({ quant: true });

  // Press, then read the state in the same turn (before the read can finish).
  const press = (sel) => js(`var b=document.querySelector('${sel}'); b.click(); return JSON.stringify({busy:b.classList.contains('is-busy'), disabled:b.disabled, title:b.title, aria:b.getAttribute('aria-busy'), spin:getComputedStyle(b.querySelector('.tb-ico-r'),'::after').animationPlayState});`);
  const idle = (sel) => `(function(){var b=document.querySelector('${sel}'); return b && !b.disabled && !b.classList.contains('is-busy') && b.title !== 'Refreshing…';})()`;

  for (const [name, page, sel] of [['Scanner', 'scanner', '[data-sc-refresh]'], ['Market', 'market', '[data-mk-refresh]']]) {
    console.log('\n' + name);
    await tab(page);
    ok(`${name} has a refresh button`, await until(`document.querySelector('${sel}')`, 10000));
    await until(idle(sel), 20000);
    const before = await js(`return document.querySelector('${sel}').title;`);
    const st = JSON.parse(await press(sel));
    ok(`pressed: the ring spins, is locked and says "Refreshing…"`, st.busy && st.disabled && st.title === 'Refreshing…' && st.aria === 'true' && st.spin === 'running', JSON.stringify(st));
    ok('done: pressable again, its own tooltip back', await until(idle(sel), 20000) && (await js(`return document.querySelector('${sel}').title;`)) === before, before);
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

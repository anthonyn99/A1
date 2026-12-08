// Display Mode hides Neo Cortex everywhere it can show (Tony 2026-12-01): its tab in Analysis ▸ Debrief, and in the
// Alerts popup its filter and every Neo Cortex alert (Clear all then clears only what is shown). Off again, all return.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-display-cortex.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};
(async () => {
  const api = quantApi();
  const U = 'https://a1-priv.av1.workers.dev/tradehub.html#alert=';
  api.state.alertFires = [
    { id: 4, rule_id: 'std:cortex', at: CLOCK - 30000, kind: 'cortex', symbol: 'MU', title: 'Neo Cortex: MU stop raised to 101.20', body: 'trail', url: U + 'cortex', pushed: 1, devices: [], seen: false, cx: 'trail' },
    { id: 3, rule_id: 'std:cortex', at: CLOCK - 60000, kind: 'cortex', symbol: 'NVDA', title: 'Neo Cortex bought NVDA', body: 'paper', url: U + 'cortex', pushed: 1, devices: [], seen: false, cx: 'trades' },
    { id: 2, rule_id: 'r2', at: CLOCK - 120000, kind: 'price', symbol: 'AMD', title: 'AMD crossed 150', body: '', url: U + 'chart:AMD', pushed: 1, devices: [], seen: false },
    { id: 1, rule_id: 'std:cortex', at: CLOCK - 180000, kind: 'cortex', symbol: null, title: 'Neo Cortex brief ready', body: '', url: U + 'cortex', pushed: 1, devices: [], seen: true, cx: 'brief' },
  ];
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot } = driver(c);
  await size(1280, 900);
  await boot({ quant: true });
  const setDisplay = (on) => js(`document.documentElement.classList.toggle('tb-privacy', ${on}); window.dispatchEvent(new Event('tb-display-mode')); 1`);
  const bell = '.tb-side-bell [data-tal-bell]';
  await until(`document.querySelector('${bell}')`, 15000);

  await setDisplay(true);
  await js(`document.querySelector('${bell}').click(); 1`);
  await until(`document.querySelector('[data-tal-list] [data-tal-fire]')`, 6000); await sleep(300);
  const r = JSON.parse(await js(`return JSON.stringify({ filters: [...document.querySelectorAll('[data-tal-filter]')].map(function(b){return b.dataset.talFilter;}), text: document.querySelector('[data-tal-list]').innerText });`));
  ok('Alerts in Display Mode: no Neo Cortex filter', !r.filters.includes('cortex') && r.filters.includes('all'), r.filters.join(','));
  ok('...and no Neo Cortex alert in the list, the others still there', !/Neo Cortex/.test(r.text) && /AMD crossed 150/.test(r.text), r.text);
  ok('...All asks quant-api for every kind but cortex', api.posted.firesAsked.some((s) => /kinds=/.test(s) && !/cortex/.test(decodeURIComponent(s))), api.posted.firesAsked.join(' '));
  await setDisplay(false); await sleep(500);
  const r2 = JSON.parse(await js(`return JSON.stringify({ filters: [...document.querySelectorAll('[data-tal-filter]')].map(function(b){return b.dataset.talFilter;}), text: document.querySelector('[data-tal-list]').innerText });`));
  ok('Display Mode off with the popup open: the filter and the alerts come back', r2.filters.includes('cortex') && /Neo Cortex bought NVDA/.test(r2.text), JSON.stringify(r2));
  await js(`document.querySelector('[data-tal-close]').click(); 1`); await sleep(200);

  // Analysis ▸ Debrief: the Neo Cortex tab goes in Display Mode.
  await js(`window._tbOps.app.go('analysis'); 1`).catch(() => {});
  const debriefTabs = () => js(`return JSON.stringify([...document.querySelectorAll('button')].map(function(b){return b.textContent.trim();}).filter(function(t){return t==='Neo Cortex'||t==='Catalysts'||t==='News Summary';}));`);
  const opened = await js(`var o=window._tbOps&&window._tbOps.app; if(o&&o.debrief){o.debrief(true); return true;} return false;`).catch(() => false);
  if (!opened) await js(`var b=[...document.querySelectorAll('button')].find(function(x){return /Debrief/.test(x.textContent);}); if(b) b.click(); 1`);
  const got = await until(`[...document.querySelectorAll('button')].some(function(b){return b.textContent.trim()==='News Summary';})`, 8000);
  ok('the Debrief opens', got);
  if (got) {
    const off = JSON.parse(await debriefTabs());
    ok('Debrief shows the Neo Cortex tab with Display Mode off', off.includes('Neo Cortex'), off.join(','));
    await setDisplay(true); await sleep(300);
    const on = JSON.parse(await debriefTabs());
    ok('Debrief in Display Mode: no Neo Cortex tab (the rest stay)', !on.includes('Neo Cortex') && on.includes('News Summary'), on.join(','));
    await setDisplay(false);
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

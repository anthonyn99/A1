// Display Mode hides Neo Cortex everywhere it can show (Tony 2026-12-01): its tab in Analysis ▸ Debrief, and in the
// Alerts popup its filter and every Neo Cortex alert (Clear all then clears only what is shown). Off again, all return.
// D9b: the bell's own Neo Cortex section (All + one filter per group of types, ?cx=), the bell's number without Iris
// Cortex in Display Mode, Mark all read touching only what is shown, and Control ▸ Alerts' Neo Cortex pane hidden.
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
  // D9b: the Neo Cortex section of the rail, with Display Mode off.
  const sec = JSON.parse(await js(`var s=document.querySelector('[data-tal-cx-section]'); return JSON.stringify({ shown: !!s && !s.hidden && s.getBoundingClientRect().height>0, head: s && (s.querySelector('.tac-fhead')||{}).textContent, keys: s ? [...s.querySelectorAll('[data-tal-filter]')].map(function(b){return b.dataset.talFilter;}) : [] });`));
  ok('D9b + E3: the bell has a Neo Cortex section: All and five groups of its alerts (issues since Batch 11 E3)', sec.shown && sec.head === 'Neo Cortex' && sec.keys.join() === 'cortex,cx-trades,cx-stops,cx-strats,cx-ideas,cx-issues', JSON.stringify(sec));
  await js(`document.querySelector('[data-tal-filter="cx-stops"]').click(); 1`);
  await until(`(document.querySelector('[data-tal-list] [data-tal-fire]')||{}).textContent && /MU stop raised/.test(document.querySelector('[data-tal-list] .tac-main').innerText) && !/bought NVDA/.test(document.querySelector('[data-tal-list] .tac-main').innerText)`, 5000);
  const stops = await js(`return document.querySelector('[data-tal-list] .tac-main').innerText;`);
  ok('...Stops and guards shows only the trailed stop', /MU stop raised/.test(stops) && !/bought NVDA|brief ready|AMD/.test(stops), stops);
  ok('...asked quant-api for those types (cx=trail,guards)', api.posted.firesAsked.some((q) => /cx=trail%2Cguards|cx=trail,guards/.test(q)), api.posted.firesAsked.slice(-2).join(' '));
  ok("...the bell's number counts every unread alert with Display Mode off (3)", await js(`return document.querySelector('${bell} [data-tal-count]').textContent;`) === '3');
  // Display Mode on with the center open: the section goes, the numbers leave Neo Cortex out, the filter falls back to All.
  await setDisplay(true); await sleep(500);
  const dm = JSON.parse(await js(`var s=document.querySelector('[data-tal-cx-section]'); return JSON.stringify({ gone: !s || s.hidden || s.getBoundingClientRect().height===0, pressed: (document.querySelector('[data-tal-filter][aria-pressed="true"]')||{}).dataset, badge: document.querySelector('[data-tal-new]').textContent, bell: document.querySelector('${bell} [data-tal-count]').textContent });`));
  ok('Display Mode: the Neo Cortex section is gone and the filter is back on All', dm.gone && dm.pressed && dm.pressed.talFilter === 'all', JSON.stringify(dm));
  ok('...the bell and the center say 1 unread (AMD), not 3', dm.bell === '1' && /^1 unread/.test(dm.badge), JSON.stringify(dm));
  const seen0 = (api.posted.seenBodies || []).length;
  await js(`document.querySelector('[data-tal-readall]').click(); 1`);
  await sleep(500);
  const sb = (api.posted.seenBodies || []).slice(seen0);
  ok('...Mark all read marks only what is shown (AMD by id, never up to an id)', sb.length === 1 && Array.isArray(sb[0].ids) && sb[0].ids.join() === '2' && sb[0].upTo == null, JSON.stringify(sb));
  ok('...and the Neo Cortex alerts stay unread', api.state.alertFires.filter((f) => f.kind === 'cortex' && !f.seen).length === 2);
  await js(`document.querySelector('[data-tal-close]').click(); 1`); await sleep(200);

  // Control ▸ Alerts: the Neo Cortex pane hides in Display Mode, and the types count leaves it out.
  await js(`var A=await import('/A1/TradeHub/ui/alerts.js'); A.routeAlert('alerts'); return 1;`);
  await until(`!!document.querySelector('[data-tal-group="neo-cortex"]')`, 8000); await sleep(300);
  const ctl = JSON.parse(await js(`var g=document.querySelector('[data-tal-group="neo-cortex"]'); return JSON.stringify({ h: g.getBoundingClientRect().height, meta: (document.querySelector('.tal-top .ctl-meta')||{}).textContent });`));
  ok('Control ▸ Alerts in Display Mode: no Neo Cortex pane, the count is of 7 types', ctl.h === 0 && / of 7 types/.test(ctl.meta), JSON.stringify(ctl));
  await setDisplay(false); await sleep(400);
  const ctl2 = JSON.parse(await js(`var g=document.querySelector('[data-tal-group="neo-cortex"]'); return JSON.stringify({ h: g.getBoundingClientRect().height, meta: (document.querySelector('.tal-top .ctl-meta')||{}).textContent });`));
  ok('...Display Mode off: the pane is back and the count is of 8', ctl2.h > 0 && / of 8 types/.test(ctl2.meta), JSON.stringify(ctl2));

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

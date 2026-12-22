// Iris is only the dock (Tony 2026-12-08): no Iris tab; the dock lies OVER the page (it never narrows it);
// the start screen has the daily brief and What changed? as shortcut buttons; the sidebar holds every conversation with
// Memory's features (filters, turns, tickers, verdicts, pin, delete with Undo, Delete all) and a Settings button that
// opens Memory (search everything, add something to remember) and Voice in a popup. Desktop, tablet and phone.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-neo-dock.live.js     (SHOTS_DIR=<folder> keeps screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, FIXTURE, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

(async () => {
  const api = quantApi();
  api.state.prevSnapshot = { ...FIXTURE, day: '2026-11-11', slot: 'close', at: FIXTURE.at - 86400000, due: FIXTURE.due - 86400000, regime: { ...FIXTURE.regime, label: 'Choppy', score: 44.5 } };
  api.state.ai.brief = { day: FIXTURE.day, kind: 'daily', at: CLOCK - 3600000, text: 'VERDICT: Constructive into the open [F2].\nWHY: Breadth is firm [F3]; sector participation improved.\nRISK: VIX could lift.\nWATCH: SPY at its first resistance.', provider: 'groq', struck: [] };
  api.state.convs = [
    { id: 'conv000001', title: 'Is NVDA a buy here?', created: CLOCK - 3600000, pinned: true, turns: [
      { id: 'n1', at: CLOCK - 3600000, role: 'q', text: 'Is NVDA a buy here?', tickers: ['NVDA'] },
      { id: 'n2', at: CLOCK - 3590000, role: 'a', text: 'VERDICT: NO-GO here.\nWHY: Extended.', verdict: 'NO-GO', tickers: ['NVDA'] }] },
    { id: 'conv000002', title: 'What is the market doing?', created: CLOCK - 3 * 86400000, pinned: false, turns: [
      { id: 'm1', at: CLOCK - 3 * 86400000, role: 'q', text: 'What is the market doing?', tickers: [] },
      { id: 'm2', at: CLOCK - 3 * 86400000 + 3000, role: 'a', text: 'VERDICT: WAIT.\nWHY: Choppy.', verdict: 'WAIT', tickers: ['SPY'] }] },
  ];
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const D = `document.querySelector('[data-nq-dock]')`;
  const pageRect = () => js(`var p=document.querySelector('#tradeboard-root .tb-scroll-visible'); var r=p.getBoundingClientRect(); return JSON.stringify([Math.round(r.left),Math.round(r.width),getComputedStyle(p).marginRight]);`);
  const openDock = async () => { await until(`!!${D}`, 20000); await js(`if(${D}.hidden) document.querySelector('[data-nq-launch]').click(); 1`); return until(`!${D}.hidden && ${D}.querySelector('[data-nq-input]')`, 8000); };
  const sideOpen = async (want) => { const on = await js(`return ${D}.querySelector('[data-nq-side-btn]').getAttribute('aria-expanded')==='true';`); if (on !== want) { await js(`${D}.querySelector('[data-nq-side-btn]').click(); 1`); await sleep(350); } };
  const inView = () => js(`var r=${D}.getBoundingClientRect(); return r.left>=0 && r.top>=0 && r.right<=innerWidth+0.5 && r.bottom<=innerHeight+0.5 && document.documentElement.scrollWidth<=innerWidth;`);

  console.log('\nDesktop');
  await size(1504, 900);
  await boot({ quant: true }); await tab('market');
  ok('there is no Iris tab', await js(`return !document.querySelector('.tb-navtab[data-navid="neo"]') && !document.querySelector('[data-neo-tab]');`));
  const before = await pageRect();
  ok('the launcher opens the dock', await openDock());
  await sleep(500);
  ok('...over the page: the page keeps its width and place, no backdrop on a desktop', (await pageRect()) === before && await js(`return document.querySelector('[data-nq-scrim]').hidden;`), before + ' vs ' + (await pageRect()));
  ok('with no conversations the sidebar foot holds only Settings, no stray "null" (Batch 10 NC12 bug)', await js(`var f=${D}.querySelector('.nq-side-foot'); return !!f && !/null/.test(f.textContent) && !!f.querySelector('[data-nq-settings-btn]');`),
    await js(`var f=${D}.querySelector('.nq-side-foot'); return f ? f.textContent : 'none';`));
  ok('the start screen has the two report shortcuts and questions to try', await js(`return !!${D}.querySelector('[data-nq-short-brief]') && !!${D}.querySelector('[data-nq-short-changed]') && ${D}.querySelectorAll('[data-nq-tip]').length >= 3;`));
  await sideOpen(false);
  await shot('neo-desktop-start');
  await js(`${D}.querySelector('[data-nq-short-brief]').click(); 1`);
  ok('Daily brief: the brief is drawn as a card in the conversation', await until(`(function(){var r=${D}.querySelector('[data-nq-report="brief"]'); return r && /Constructive into the open/.test(r.innerText) && r.querySelector('[data-nq-writebrief]');})()`, 8000));
  ok('...under its own question bubble', await js(`return [...${D}.querySelectorAll('[data-nq-q]')].some(function(q){return /Daily brief/.test(q.innerText);});`));
  await js(`${D}.querySelector('[data-nq-new]').click(); 1`); await sleep(200);
  await js(`${D}.querySelector('[data-nq-short-changed]').click(); 1`);
  ok('What changed?: compared and drawn as a card', await until(`(function(){var r=${D}.querySelector('[data-nq-report="changed"]'); return r && r.querySelector('[data-nq-changed-go]') && !/Comparing the two/.test(r.innerText);})()`, 10000), await js(`var r=${D}.querySelector('[data-nq-report="changed"]'); return r?r.innerText:'none';`));
  await shot('neo-desktop-changed');
  await js(`${D}.querySelector('[data-nq-new]').click(); 1`); await sleep(200);

  console.log('\nThe sidebar');
  await sideOpen(true);
  ok('the dock widens to the left for it; the page still does not move', await js(`return ${D}.getBoundingClientRect().width > 650;`) && (await pageRect()) === before);
  ok('both conversations, by day, with turns, tickers and verdicts', await until(`${D}.querySelectorAll('[data-nq-crow]').length === 2`, 5000) && await js(`var r=${D}.querySelector('[data-nq-crow="conv000001"]'); return /2 turns/.test(r.innerText) && /NVDA/.test(r.innerText) && !!r.querySelector('.nq-crow-vd[data-v="NO-GO"]') && ${D}.querySelectorAll('.nq-side-day').length === 2;`));
  ok('the quick filters: All, Pinned, Today, This week', await js(`return ['all','pinned','today','week'].every(function(f){return !!${D}.querySelector('[data-nq-filter="'+f+'"]');});`));
  await js(`${D}.querySelector('[data-nq-filter="pinned"]').click(); 1`);
  ok('...Pinned keeps only the pinned one', await until(`${D}.querySelectorAll('[data-nq-crow]').length === 1 && ${D}.querySelector('[data-nq-crow="conv000001"]')`, 2000));
  await js(`${D}.querySelector('[data-nq-filter="all"]').click(); 1`);
  await js(`${D}.querySelector('[data-nq-side-search]').value='market'; ${D}.querySelector('[data-nq-side-search]').dispatchEvent(new Event('input')); 1`);
  ok('the search filters by title', await until(`${D}.querySelectorAll('[data-nq-crow]').length === 1 && ${D}.querySelector('[data-nq-crow="conv000002"]')`, 2000));
  await js(`${D}.querySelector('[data-nq-side-search]').value=''; ${D}.querySelector('[data-nq-side-search]').dispatchEvent(new Event('input')); 1`);
  await js(`${D}.querySelector('[data-nq-continue="conv000002"]').click(); 1`);
  ok('a row continues its conversation', await until(`/Choppy/.test(${D}.querySelector('[data-nq-list]').innerText) && ${D}.querySelector('[data-nq-crow="conv000002"]').classList.contains('is-on')`, 5000));
  await js(`${D}.querySelector('[data-nq-del="conv000002"]').click(); 1`);
  ok('× asks in the row first', await until(`${D}.querySelector('[data-nq-crow="conv000002"] [data-nq-del-yes]')`, 2000));
  await js(`${D}.querySelector('[data-nq-del-yes]').click(); 1`);
  ok('...then Undo for a few seconds', await until(`${D}.querySelector('[data-nq-undo-btn]') && !${D}.querySelector('[data-nq-crow="conv000002"]')`, 2000));
  await js(`${D}.querySelector('[data-nq-undo-btn]').click(); 1`);
  ok('...and Undo brings it back', await until(`${D}.querySelector('[data-nq-crow="conv000002"]')`, 2000));
  await js(`${D}.querySelector('[data-nq-delall]').click(); 1`);
  ok('Delete all asks in place first', await until(`${D}.querySelector('[data-nq-delall-ask]')`, 2000));
  await js(`${D}.querySelector('[data-nq-delall-no]').click(); 1`);
  ok('...Cancel keeps everything', await until(`!${D}.querySelector('[data-nq-delall-ask]') && ${D}.querySelectorAll('[data-nq-crow]').length === 2`, 2000));
  await shot('neo-desktop-sidebar');

  console.log('\nSettings');
  await js(`${D}.querySelector('[data-nq-settings-btn]').click(); 1`);
  const P = `document.querySelector('[data-nq-settings-pop]')`;
  ok('Settings opens on screen as an overlay', await until(`${P} && ${P}.closest('.stp-scrim')`, 5000));
  ok('...Memory: search everything and add something to remember', await until(`${P}.querySelector('[data-me-q]') && ${P}.querySelector('[data-me-text]')`, 5000));
  await js(`var t=${P}.querySelector('[data-me-text]'); t.value='I prefer short answers'; t.closest('form').requestSubmit(); 1`);
  ok('...a new memory is kept', await until(`/I prefer short answers/.test(${P}.innerText)`, 5000));
  await shot('neo-desktop-settings-memory');
  await js(`${P}.querySelector('[data-nqp-view="voice"]').click(); 1`);
  ok('...Voice is the other view', await until(`${P}.querySelector('[data-nq-settings]') && ${P}.querySelector('[data-nqp-pane="voice"]') && ${P}.querySelector('[data-nqp-pane="memory"]').hidden`, 5000));
  await shot('neo-desktop-settings-voice');
  await js(`${P}.querySelector('[data-nqp-view="memory"]').click(); 1`);
  await js(`var q=${P}.querySelector('[data-me-q]'); q.value='market'; q.dispatchEvent(new Event('input')); 1`);
  const hit = await until(`${P}.querySelector('[data-me-hit][data-kind="turn"] .me-open')`, 5000);
  ok('...search finds conversations too', hit);
  if (hit) {
    await js(`${P}.querySelector('[data-me-hit][data-kind="turn"] .me-open').click(); 1`);
    ok('...and a hit closes Settings and opens it in the dock', await until(`!document.querySelector('[data-nq-settings-pop]') && /What is the market doing|Choppy/.test(${D}.querySelector('[data-nq-list]').innerText)`, 5000));
  }
  await js(`var x=document.querySelector('[data-stp-close]'); if(x) x.click(); 1`);
  await js(`document.querySelector('[data-nq-close]').click(); 1`); await sleep(400);
  await js(`dispatchEvent(new CustomEvent('tb-nav',{detail:{page:'neo'}})); 1`);
  ok('an old link to the Iris tab opens the dock instead', await until(`!${D}.hidden && document.querySelector('[data-nq-launch]').getAttribute('aria-expanded')==='true'`, 3000));
  await js(`document.querySelector('[data-nq-close]').click(); 1`); await sleep(300);

  for (const [label, w, h] of [['Tablet', 900, 1180], ['Phone', 390, 844]]) {
    console.log('\n' + label);
    await size(w, h); await sleep(700);
    await boot({ quant: true, keep: true }); await tab('market'); await sleep(400);
    const b2 = await pageRect();
    ok(`${label}: the dock opens inside the screen, no sideways scroll`, await openDock() && (await sleep(500), await inView()));
    ok(`${label}: over a dimmed page that does not move`, await js(`return !document.querySelector('[data-nq-scrim]').hidden;`) && (await pageRect()) === b2);
    await sideOpen(false); await sleep(250);
    await shot(`neo-${label.toLowerCase()}-start`);
    await sideOpen(true);
    ok(`${label}: the sidebar lies over the chat, with its own ×`, await js(`var f=${D}.querySelector('.nq-side-frame'), x=${D}.querySelector('[data-nq-side-close]'); return getComputedStyle(f).position==='absolute' && x.getClientRects().length > 0 && f.getBoundingClientRect().right <= ${D}.getBoundingClientRect().right;`));
    await shot(`neo-${label.toLowerCase()}-sidebar`);
    await js(`${D}.querySelector('[data-nq-continue="conv000001"]').click(); 1`);
    ok(`${label}: picking a conversation closes the sidebar`, await until(`${D}.querySelector('[data-nq-side-btn]').getAttribute('aria-expanded')==='false'`, 2000));
    await sideOpen(true);
    await js(`${D}.querySelector('[data-nq-settings-btn]').click(); 1`);
    ok(`${label}: Settings fits the screen`, await until(`${P} && ${P}.querySelector('[data-me-q]')`, 5000) && await js(`var r=${P}.getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth+0.5;`));
    await shot(`neo-${label.toLowerCase()}-settings`);
    await js(`var x=document.querySelector('[data-stp-close]'); if(x) x.click(); 1`); await sleep(200);
    await js(`document.querySelector('[data-nq-close]').click(); 1`); await sleep(300);
  }

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

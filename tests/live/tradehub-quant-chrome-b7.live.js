// TradeHub Quant Batch 2, B7's last asks (A1-Priv docs/TradeHub/quant/r2-07.md):
//   [11] an × on every text box: shown with text, one press clears it (React's state too) and the focus stays;
//        a box with its own clear button (the Journal's search) shows only that one.
//   [7]  Iris opens ABOVE its launchers; they stay where they were; the same Halo closes it (1280, 820, 390).
//   [8]  the page's content and A1's scrollbar end above the launchers.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-quant-chrome-b7.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab } = driver(c);
  const rect = async (sel) => JSON.parse(await js(`var e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 'null'; var r=e.getBoundingClientRect(); return JSON.stringify({l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height});`));
  const xBtn = () => rect('[data-tb-clearbox-x].is-on');
  const click = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
  const typeInto = async (sel, text) => {
    await js(`var e=document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({block:'center'}); e.focus(); 1`);
    await sleep(150);
    await c.send('Input.insertText', { text });
    await sleep(250);
  };

  await size(1504, 900);
  await boot({ quant: true });
  await until(`window.__tbClearbox || document.querySelector('[data-tb-clearbox-x]')`, 15000);

  console.log('\n[11] the × on every text box');
  // A React box: Analysis's one-off prompt is a controlled textarea, so a clear React did not hear snaps back.
  await tab('analysis');
  const ana = 'textarea.ana-quick';
  if (await until(`document.querySelector('${ana}')`, 15000)) {
    await js(`var e=document.querySelector('${ana}'); var d=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value'); d.set.call(e,''); e.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    await sleep(200);
    ok('an empty box shows no ×', !(await xBtn()));
    await typeInto(ana, 'NVDA earnings');
    const x = await xBtn(), box = await rect(ana);
    ok('typing shows the × at the box\'s right end, inside it', x && x.r <= box.r && x.r >= box.r - 32 && x.t >= box.t && x.b <= box.b, JSON.stringify({ x, box }));
    if (x) await click(x.l + x.w / 2, x.t + x.h / 2);
    await sleep(500);
    const after = JSON.parse(await js(`var e=document.querySelector('${ana}'); return JSON.stringify({v:e.value, focus: document.activeElement===e});`));
    ok('one press clears it and React keeps it clear (a controlled box)', after.v === '', JSON.stringify(after));
    ok('...the focus stays in the box', after.focus);
    ok('...and the × goes away', !(await xBtn()));
  } else ok('Analysis prompt box found', false);

  // Notebook (the Playbook) is Notebook's own: a host never touches its boxes.
  await tab('playbook');
  if (await until(`[...document.querySelectorAll('[data-notebook-side] input')].some(function(e){return e.getBoundingClientRect().width>0;})`, 15000)) {
    const nbSel = await js(`var e=[...document.querySelectorAll('[data-notebook-side] input')].find(function(e){return e.getBoundingClientRect().width>0;}); e.setAttribute('data-test-nb',''); return '[data-test-nb]';`);
    await typeInto(nbSel, 'test');
    ok('Notebook\'s boxes (the Playbook) get no ×', !(await xBtn()) && !(await js(`return document.querySelector('${nbSel}').hasAttribute('data-tb-clearbox');`)));
    await js(`var e=document.querySelector('${nbSel}'); var d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value'); d.set.call(e,''); e.dispatchEvent(new Event('input',{bubbles:true})); e.removeAttribute('data-test-nb'); 1`);
  } else ok('Playbook box found', false);

  // The Journal's search has its own ×: no second one.
  await tab('journal');
  if (await until(`document.querySelector('.tbj-search input')`, 15000)) {
    await typeInto('.tbj-search input', 'MU');
    ok('a box with its own clear button (the Journal\'s search) shows only that one', !(await xBtn()) && await js(`return !!document.querySelector('.tbj-search button[aria-label="Clear search"]');`));
    await js(`var b=document.querySelector('.tbj-search button[aria-label="Clear search"]'); b && b.click(); 1`);
  } else ok('Journal search found', false);

  // Iris's composer (a textarea, plain DOM): the × at its top right.
  await tab('market');
  await js(`var d=document.querySelector('[data-nq-dock]'); if(d.hidden) document.querySelector('[data-nq-launch]').click(); 1`);
  await until(`!document.querySelector('[data-nq-dock]').hidden && document.querySelector('[data-nq-dock] [data-nq-input]')`, 8000);
  await sleep(500);
  await typeInto('[data-nq-dock] [data-nq-input]', 'Is NVDA a buy here?');
  const nx = await xBtn(), nb = await rect('[data-nq-dock] [data-nq-input]');
  ok('Iris\'s composer shows the × at its top right', nx && nx.r <= nb.r && nx.t >= nb.t && nx.t <= nb.t + 12, JSON.stringify({ nx, nb }));
  if (nx) await click(nx.l + nx.w / 2, nx.t + nx.h / 2);
  await sleep(300);
  ok('...one press clears it, the focus stays', await js(`var e=document.querySelector('[data-nq-dock] [data-nq-input]'); return e.value==='' && document.activeElement===e;`));
  await js(`document.querySelector('[data-nq-close]').click(); 1`); await sleep(600);

  // Charts ▸ Indicators (Tony 2026-12-11): the × of a length box clears it and the menu stays open (it closed the menu).
  await tab('charts');
  if (await until(`document.querySelector('[data-ch-ind]')`, 15000)) {
    await js(`document.querySelector('[data-ch-ind]').click(); 1`);
    await until(`document.querySelector('[data-ch-indmenu]') && !document.querySelector('[data-ch-indmenu]').hidden && document.querySelector('[data-ch-len="sma"]')`, 5000);
    await js(`var e=document.querySelector('[data-ch-len="sma"]'); var d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value'); d.set.call(e,''); 1`);
    await typeInto('[data-ch-len="sma"]', '50');
    const ix = await xBtn();
    ok('a length box in Indicators shows the ×', !!ix, JSON.stringify(ix));
    if (ix) await click(ix.l + ix.w / 2, ix.t + ix.h / 2);
    await sleep(300);
    const st = JSON.parse(await js(`var m=document.querySelector('[data-ch-indmenu]'), e=document.querySelector('[data-ch-len="sma"]'); return JSON.stringify({open: !!m && !m.hidden, v: e && e.value});`));
    ok('...one press clears the box and keeps the Indicators menu open', st.open && st.v === '', JSON.stringify(st));
    await js(`document.querySelector('[data-ch-ind]').click(); 1`); await sleep(200);
  } else ok('Charts Indicators found', false);

  console.log('\n[7] [8] the launchers');
  for (const [w, h] of [[1504, 900], [820, 1100], [390, 844]]) {
    await size(w, h);
    await sleep(600);
    await tab('market'); await sleep(500);
    if (!(await js(`return !document.querySelector('[data-nq-dock]').hidden;`)) === false) { await js(`document.querySelector('[data-nq-close]').click(); 1`); await sleep(700); }
    const L0 = await rect('[data-nq-launch]'), M0 = await rect('[data-nq-mic]');
    await click(L0.l + L0.w / 2, L0.t + L0.h / 2);
    await until(`!document.querySelector('[data-nq-dock]').hidden`, 4000); await sleep(900);
    const L1 = await rect('[data-nq-launch]'), M1 = await rect('[data-nq-mic]'), D = await rect('[data-nq-dock]');
    const same = (a, b) => a && b && Math.abs(a.l - b.l) < 1 && Math.abs(a.t - b.t) < 1;
    ok(`${w} px: opening leaves the Halo and the mic exactly where they were, showing`, same(L0, L1) && same(M0, M1) && L1.w > 0 && M1.w > 0, JSON.stringify({ L0, L1, M0, M1 }));
    ok(`${w} px: the dock sits above them (its bottom over the launchers' top)`, D && D.b <= Math.min(L1.t, M1.t) - 4, JSON.stringify({ D, L1 }));
    const top = await js(`var r=document.querySelector('[data-nq-launch]').getBoundingClientRect(); var e=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); return !!(e && e.closest('[data-nq-launch]'));`);
    ok(`${w} px: the Halo is in front (nothing covers it, not even the backdrop)`, top);
    await click(L1.l + L1.w / 2, L1.t + L1.h / 2);
    ok(`${w} px: the same Halo closes it`, await until(`document.querySelector('[data-nq-dock]').hidden`, 3000));
    await sleep(500);
    // [8] the page ends above the launchers: its bottom padding covers their footprint, and A1's bar stops above them.
    const pad = Number(await js(`return parseFloat(getComputedStyle(document.querySelector('#tradeboard-root .tb-scroll-visible')).paddingBottom);`));
    // The scroll box's own bottom (on a phone it ends above the bottom tab bar), not the screen's.
    const vh = Number(await js(`return Math.min(innerHeight, Math.round(document.querySelector('#tradeboard-root .tb-scroll-visible').getBoundingClientRect().bottom));`));
    ok(`${w} px: the page can scroll its content clear of the launchers (bottom room ${pad} px)`, pad >= vh - L1.t - 2, `${pad} < ${vh - L1.t}`);
    await js(`var s=document.querySelector('#tradeboard-root .tb-scroll-visible'); s.scrollTop = 200; s.dispatchEvent(new Event('scroll')); 1`);
    await sleep(400);
    const rail = JSON.parse(await js(`var best=null; document.querySelectorAll('.vc-rail.v').forEach(function(r){ var b=r.getBoundingClientRect(); if(b.height>0 && b.right > innerWidth-40 && (!best || b.height>best.h)) best={t:b.top,b:b.bottom,h:b.height}; }); return JSON.stringify(best);`));
    ok(`${w} px: A1's page scrollbar ends above the launchers`, rail && rail.b <= L1.t - 4, JSON.stringify({ rail, launcherTop: L1.t }));
  }
  // Tony 2026-11-21: with the sidebar collapsed, the sync dot works as the open pill does: shown on a sync, then
  // faded out (it used to stay lit green for good: a rule forced the faded state back to full opacity).
  console.log('\nThe collapsed sidebar\'s sync dot');
  await size(1504, 900); await sleep(500);
  const collapsed = await js(`var s=document.querySelector('.tb-sidebar'); if(!s) return 'no sidebar'; if(!s.classList.contains('is-collapsed')) { var t=document.querySelector('.tb-side-toggle'); if(t) t.click(); } return 'ok';`);
  ok('the sidebar collapses', collapsed === 'ok' && await until(`document.querySelector('.tb-sidebar.is-collapsed [data-tb-sync-dot] .a1-sync')`, 5000), collapsed);
  // A save (the collapse itself, or a layout change) shows the dot; then it must fade, as when the sidebar is open.
  await js(`window.dispatchEvent(new Event('resize')); 1`);
  const seen = [];
  for (let i = 0; i < 28; i++) { seen.push(await js(`var p=document.querySelector('.tb-sidebar.is-collapsed [data-tb-sync-dot] .a1-sync'); return p ? p.className.replace('a1-sync ','') + '@' + getComputedStyle(p).opacity : 'none';`)); await sleep(250); }
  const last = seen[seen.length - 1];
  ok('...seven seconds on, the dot has faded out (idle, opacity 0), not lit for good', /idle@0$/.test(last), seen.filter((x, i) => i === 0 || x !== seen[i - 1]).join(' → '));
  await js(`var t=document.querySelector('.tb-side-toggle'); if(document.querySelector('.tb-sidebar.is-collapsed') && t) t.click(); 1`); await sleep(300);

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

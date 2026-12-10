// Iris I6 (A1-Priv docs/TradeHub/iris.md §1.4): navigation, discovery, scrolling and refresh, in the real page.
//   1. the census: on every tab at 1500, 820 and 390 px, every visible button, tab and switch has a name Iris can
//      find it by (iris/screen.js nameOf), or is marked data-iris-skip
//   2. the screen actions through Iris's own action runner: collapse and expand the sidebar (and Undo), press a
//      subtab by name (and Undo), switch a toggle, open and close a popup, scroll a card smoothly, refresh one card,
//      every card, or a tab by name
//   3. refusals where actions run: a delete-labelled control, a permanent one, anything in an order ticket,
//      Control ▸ Alerts' switches (its all off / Send test / Send every kind once pass); opening Trash passes
//   4. the screen model and the ticker on screen (I5) in the page
// Run: node tests/live/tradehub-iris-screen.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9356';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const TABS = ['portfolio', 'journal', 'playbook', 'prompt', 'catalysts', 'news', 'analysis', 'market', 'charts', 'scanner', 'trading', 'cortex'];

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  const S = `(await import(new URL('TradeHub/iris/screen.js', location.href).href))`;

  console.log('\nThe census: every visible control has a name');
  for (const [w, h] of [[1500, 1000], [820, 1180], [390, 844]]) {
    await size(w, h); await boot({ quant: true }); await sleep(1200);
    const bad = [];
    for (const id of TABS) {
      await tab(id); await sleep(1800);
      const b = await js(`const M = ${S}; const all=[...document.querySelectorAll('#tradeboard-root button, #tradeboard-root [role="button"], #tradeboard-root [role="tab"], #tradeboard-root [role="switch"]')].filter(e=>e.getClientRects().length && !e.closest('[inert],[aria-hidden="true"],[hidden],[data-iris-skip],[data-nq-dock],.nq-dock') && !e.disabled);
        return JSON.stringify({ n: all.length, bad: all.filter(e=>!M.nameOf(e)).map(e=>e.tagName+'.'+String(e.className).slice(0,40)).slice(0,5) });`);
      const r = JSON.parse(b);
      if (!r.n || r.bad.length) bad.push(id + ': ' + (r.n ? r.bad.join(', ') : 'no controls found'));
    }
    ok(`${w} px: every tab's visible buttons, tabs and switches are named (12 tabs)`, !bad.length, bad.join(' | '));
  }

  await size(1500, 1000); await boot({ quant: true }); await sleep(1500);
  await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 8000);
  const run = (id, args) => js(`const r = await window.__tbNeoApp.session.actions.run(${JSON.stringify(id)}, ${JSON.stringify(args)}, { who: 'tony' }); return JSON.stringify(r);`).then(JSON.parse);
  const undo = () => js(`return JSON.stringify(await window.__tbNeoApp.session.actions.undo());`).then(JSON.parse);

  console.log('\nThe sidebar');
  await tab('portfolio'); await sleep(800);
  let r = await run('screen.sidebar', { open: false });
  ok('collapse the sidebar', r.ok && await until(`document.querySelector('#tradeboard-root .tb-sidebar').classList.contains('is-collapsed')`, 2000), JSON.stringify(r));
  ok('...Undo expands it again', (await undo()).ok && await until(`!document.querySelector('#tradeboard-root .tb-sidebar').classList.contains('is-collapsed')`, 2000));
  r = await run('screen.sidebar', { open: true });
  ok('...already open: said so, nothing pressed', r.ok && /already open/.test(r.shown), JSON.stringify(r));

  console.log('\nPress a subtab, switch a toggle, open and close a popup');
  await tab('scanner'); await sleep(1500);
  r = await run('screen.press', { name: 'Ledger' });
  ok('press "Ledger" on Scanner: its view opens', r.ok && await until(`(window._tbOps.scanner.get()||{}).view==='ledger'`, 3000), JSON.stringify(r) + ' ' + await js(`return JSON.stringify(window._tbOps.scanner.get());`));
  ok('...Undo goes back to the Board', (await undo()).ok && await until(`(window._tbOps.scanner.get()||{}).view==='board'`, 3000), await js(`return JSON.stringify(window._tbOps.scanner.get());`));
  await tab('journal'); await sleep(1500);
  r = await run('screen.press', { name: '3M' });
  ok('press "3M" on the Journal\'s range', r.ok, JSON.stringify(r));
  const dispOn = () => js(`return !!window._tbOps.app.displayOn();`);
  const d0 = await dispOn();
  r = await run('screen.toggle', { name: 'Display mode', on: !d0 });
  ok('switch the Display mode toggle by name', r.ok && await dispOn() === !d0, JSON.stringify(r));
  ok('...Undo switches it back', (await undo()).ok && await dispOn() === d0);
  r = await run('screen.toggle', { name: 'Display mode', on: d0 });
  ok('...already in that state: said so', r.ok && /already/.test(r.shown), JSON.stringify(r));
  r = await run('screen.press', { name: 'nothing-like-this' });
  ok('a name not on screen: says so', !r.ok && /nothing called "nothing-like-this" is on screen/.test(r.shown), JSON.stringify(r));
  await tab('cortex'); await sleep(2500);
  const popup = await js(`const b=[...document.querySelectorAll('#tradeboard-root button')].find(x=>/^settings$/i.test((x.getAttribute('aria-label')||x.textContent||'').trim()) && x.getClientRects().length); return b ? (b.getAttribute('aria-label')||b.textContent).trim() : '';`);
  if (popup) {
    r = await run('screen.press', { name: popup });
    const opened = await until(`[...document.querySelectorAll('.a1-scrim, [role="dialog"]')].some(x=>x.getClientRects().length && !x.closest('[data-nq-dock]'))`, 3000);
    r = await run('screen.close', {});
    ok('open a Settings popup by name, then "close the popup" closes it', opened && r.ok && await until(`![...document.querySelectorAll('.a1-scrim, [role="dialog"]')].some(x=>x.getClientRects().length && !x.closest('[data-nq-dock]'))`, 3000), JSON.stringify(r));
  } else ok('open a Settings popup by name, then close it (a tab with a Settings button)', false, 'no Settings button on Neo Cortex');
  r = await run('screen.close', {});
  ok('"close the popup" with none open: says so', !r.ok && /no popup is open/.test(r.shown), JSON.stringify(r));

  console.log('\nScroll a card, refresh');
  await tab('market'); await sleep(2500);
  r = await run('screen.scrollCard', { card: 'Sectors', to: 'bottom' });
  ok('scroll the Sectors card to the bottom (smoothly, its own scroller)', r.ok && /Scrolled Sectors to the bottom|Showing Sectors/.test(r.shown), JSON.stringify(r));
  r = await run('nav.scroll', { to: 'down' });
  ok('scroll the page down (smooth)', r.ok, JSON.stringify(r));
  const calls0 = api.calls ? api.calls.length : 0;
  r = await run('screen.refresh', { target: 'all' });
  ok('refresh every card on screen (target=all): the tab and its cards', r.ok && /^Refreshed Market/.test(r.shown), JSON.stringify(r));
  await tab('charts'); await sleep(2500);
  r = await run('screen.refresh', { target: 'Chart' });
  ok('refresh one card by name (Chart)', r.ok && /^Refreshed Chart/.test(r.shown), JSON.stringify(r));
  r = await run('screen.refresh', { target: 'catalysts' });
  ok('refresh a tab by name (Catalysts): it opens and refreshes', r.ok && r.shown === 'Refreshed Catalysts' && await until(`document.querySelector('.tb-navtab[data-navid="catalysts"].is-active, .tb-navtab[data-navid="catalysts"][aria-current="page"]')`, 3000), JSON.stringify(r));
  void calls0;

  console.log('\nRefused where actions run');
  await tab('market'); await sleep(2000);
  r = await run('screen.press', { name: 'Remove Regime' });
  if (!r.ok && !/deletes only/.test(r.shown || '')) console.log('    DEBUG', await js(`const S = await import(new URL('TradeHub/iris/screen.js', location.href).href); return JSON.stringify(S.controls(document).filter(c => /regime/i.test(c.label + ' ' + c.card)).map(c => [c.label, c.kind, c.card]));`), await js(`return JSON.stringify([...document.querySelectorAll('[aria-label="Remove Regime"], [title="Remove Regime"]')].map(e => [e.tagName, e.getAttribute('aria-label'), e.getBoundingClientRect().width, getComputedStyle(e).visibility, getComputedStyle(e).display]));`));
  ok('a delete-labelled control ("Remove Regime") is refused, pointing to Iris\'s delete actions', !r.ok && /deletes only through its own delete actions/.test(r.shown) && await js(`return !!document.querySelector('[data-card="regime"], [aria-label="Regime"]');`), JSON.stringify(r));
  await tab('trading'); await sleep(2500);
  r = await run('screen.press', { name: 'Order' });
  ok('the Order button on Trading is refused (no orders)', !r.ok && /never places, changes or cancels an order/.test(r.shown), JSON.stringify(r));
  const ticket = await js(`const M = ${S}; const cs = M.controls(document).filter(c => c.el.closest('[data-order-ticket]')); return JSON.stringify({ n: cs.length, refused: cs.filter(c => M.refusal(c)).length });`).then(JSON.parse);
  ok('every control inside an order ticket is refused', ticket.n > 0 ? ticket.refused === ticket.n : true, JSON.stringify(ticket));
  const perm = await js(`const M = ${S}; const b = document.createElement('button'); b.textContent = 'Empty Trash'; document.querySelector('#tradeboard-root').appendChild(b); const c = M.controls(document).find(x => x.el === b); const why = c ? M.refusal(c) : 'not found'; b.remove(); return why;`);
  ok('"Empty Trash" reads as permanent: refused', /never deletes for good/.test(perm), perm);
  const trash = await js(`const M = ${S}; const b = document.createElement('button'); b.textContent = 'Trash'; document.querySelector('#tradeboard-root').appendChild(b); const c = M.controls(document).find(x => x.el === b); const why = c ? M.refusal(c) : 'not found'; b.remove(); return why;`);
  ok('opening "Trash" to look passes', trash === '', trash);
  await js(`window.tbControlShow('alerts'); 1`); await tab('prompt');
  if (await until(`document.querySelector('[data-tal-test]')`, 10000)) {
    const al = await js(`const M = ${S}; const cs = M.controls(document).filter(c => c.el.closest('.tal-sec, .tal-top')); const ok = cs.filter(c => !M.refusal(c)).map(c => c.label); return JSON.stringify({ n: cs.length, ok });`).then(JSON.parse);
    ok('Control ▸ Alerts: only all off, Send test and Send every kind once pass', al.n > 3 && al.ok.length && al.ok.every((l) => /turn all (off|on)|send test|sending|send every kind once/i.test(l)), JSON.stringify(al));
  } else ok('Control ▸ Alerts opened', false);

  console.log('\nThe screen model (I5) in the page');
  await tab('market'); await sleep(1200);
  await tab('charts'); await sleep(2500);
  const m = await js(`const K = await import(new URL('TradeHub/iris/know/screen.js', location.href).href); return JSON.stringify({ line: K.screenLine(K.screenModel()), focus: window.__tbNeoApp.host.focus() });`).then(JSON.parse);
  ok('Charts: the ticker on screen and the line (cards in view, the tab before)', !!m.focus && new RegExp('ticker on screen ' + m.focus).test(m.line) && /cards in view: .*Chart/.test(m.line) && /the tab before: market/.test(m.line), JSON.stringify(m));
  const rd = await js(`const R = window.__tbNeoApp.registry.get('screen').readers.controls.read(); return JSON.stringify({ n: R.controls.length, refused: R.controls.filter(c => c.refused).length });`).then(JSON.parse);
  ok('the controls reader lists what is on screen, refusals marked', rd.n > 10 && rd.refused > 0, JSON.stringify(rd));

  const errs = await js(`return (window.__errs || []).length;`).catch(() => 0);
  ok('no uncaught error on the page', !errs, errs);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

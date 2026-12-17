// Iris I8 (A1-Priv docs/TradeHub/iris.md §4): Wiring B in the real page, through Iris's own action runner.
//   Control: every section; Watchlists' Copy List and Show empty Webull lists by name, Set current as default and
//            Reset to default refused; Data & AI's refresh; Alerts' all off/on
//            and Send test pass while its other switches are refused.
//   Analysis: units in bulk, the starred prompt, the Quick prompt (write, empty the box only, undo), searches (add,
//             move, undo), Launch's prompts (by name, Copy, Edit and Done), the Debrief.
//   Playbook ▸ Notebook: a new page, find by name and number, search, View/Edit, rename (undo), the Trash opens to look.
//   Playbook ▸ Content: the board answers through EWMedia.content (or says plainly why not).
// Run: node tests/live/tradehub-iris-wiring-b.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9358';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1500, 1000);
  await boot({ quant: true }); await sleep(1500);
  await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 8000);
  const run = (id, args, yes) => js(`const r = await window.__tbNeoApp.session.actions.run(${JSON.stringify(id)}, ${JSON.stringify(args)}, { who: 'tony'${yes ? ', yes: true' : ''} }); return JSON.stringify(r);`).then(JSON.parse);
  const undo = () => js(`return JSON.stringify(await window.__tbNeoApp.session.actions.undo());`).then(JSON.parse);
  const read = (id, args) => js(`const R = (await import(new URL('TradeHub/iris/registry.js', location.href).href)).Registry; return JSON.stringify(await R.reader(${JSON.stringify(id)}).def.read(${JSON.stringify(args || {})}));`).then(JSON.parse);
  // Clipboard writes and the PDF print are captured, never done.
  await js(`window.__copied=0; try{ navigator.clipboard.writeText=async()=>{ window.__copied++; }; }catch(e){} const ex=document.execCommand.bind(document); document.execCommand=function(k){ if(k==='copy'){ window.__copied++; return true; } return ex.apply(null, arguments); }; 1`);

  console.log('\nControl');
  for (const name of ['watchlists', 'quant', 'alerts']) {
    const r = await run('control.section', { name });
    ok('control.section: ' + name, r.ok && await until(`window._tbOps.control && document.querySelector('[data-ctl-sub-on="${name}"]')`, 3000), JSON.stringify(r));
  }
  await run('control.section', { name: 'watchlists' }); await sleep(600);
  let r = await run('screen.press', { name: 'Copy the list' });
  ok('Watchlists: Copy List by name', r.ok && await until(`window.__copied>0`, 2000), JSON.stringify(r));
  r = await run('screen.toggle', { name: 'Show empty Webull lists', on: true });
  ok('Watchlists: Show empty Webull lists on; Undo turns it off', r.ok && (await undo()).ok, JSON.stringify(r));
  r = await run('screen.press', { name: 'Save this list as your default' });
  ok('Watchlists: Set current as default is refused (yours alone)', !r.ok && /yours alone/.test(r.shown || r.why || ''), JSON.stringify(r));
  r = await run('screen.press', { name: 'Reset to default watchlist' });
  ok('Watchlists: Reset to default is refused', !r.ok && /yours alone/.test(r.shown || r.why || ''), JSON.stringify(r));
  await run('control.section', { name: 'quant' }); await sleep(600);
  r = await run('screen.press', { name: 'Refresh the status' });
  ok('Data & AI: refresh', r.ok, JSON.stringify(r));
  await run('control.section', { name: 'alerts' }); await sleep(800);
  r = await run('screen.press', { name: 'Turn all off' });
  ok('Alerts: all off passes (its own Yes dialog opens; no yes is given here)', r.ok, JSON.stringify(r));
  await sleep(500);
  const dlg = await js(`const b=[...document.querySelectorAll('button')].filter(x=>x.offsetParent&&/^Cancel$/.test(x.textContent.trim())); if(b.length){ b[b.length-1].click(); return true; } return false;`);
  ok('...its Yes dialog was open; Cancel leaves everything on', dlg);
  r = await run('screen.press', { name: 'Send every kind once' });
  ok('...Send every kind once passes', r.ok, JSON.stringify(r));
  r = await run('screen.press', { name: 'Market hours only' });
  ok('...any other Alerts switch is refused', !r.ok && /Control ▸ Alerts/.test(r.shown || r.why || ''), JSON.stringify(r));

  console.log('\nAnalysis');
  await tab('analysis'); await sleep(1500);
  const units0 = await read('analysis.config');
  r = await run('analysis.units', { mode: 'all' });
  ok('analysis.units all', r.ok && (await read('analysis.config')).units.length === units0.all.length, JSON.stringify(r));
  ok('...Undo puts the ticked units back', (await undo()).ok && (await read('analysis.config')).units.join() === units0.units.join());
  r = await run('analysis.quick', { text: 'What moved semis today?' });
  ok('analysis.quick writes the box', r.ok && await until(`document.querySelector('.ana-quick') && document.querySelector('.ana-quick').value==='What moved semis today?'`, 2000), JSON.stringify(r));
  r = await run('analysis.quickClear', {});
  ok('analysis.quickClear empties only the box', r.ok && await until(`document.querySelector('.ana-quick').value===''`, 2000), JSON.stringify(r));
  ok('...Undo puts the text back', (await undo()).ok && await until(`document.querySelector('.ana-quick').value==='What moved semis today?'`, 2000));
  await run('analysis.quickClear', {});
  const s0 = await js(`return JSON.stringify(window._tbOps.analysis.searches());`).then(JSON.parse);
  r = await run('analysis.addSearch', { text: 'NVDA supply chain', at: 1 });
  ok('analysis.addSearch adds it first', r.ok && await until(`window._tbOps.analysis.searches()[0]==='NVDA supply chain'`, 3000), JSON.stringify(r));
  r = await run('analysis.moveSearch', { which: 'NVDA supply', to: 99 });
  ok('analysis.moveSearch moves it last', r.ok && await until(`window._tbOps.analysis.searches().slice(-1)[0]==='NVDA supply chain'`, 3000), JSON.stringify(r));
  ok('...Undo moves it back first', (await undo()).ok && await until(`window._tbOps.analysis.searches()[0]==='NVDA supply chain'`, 3000));
  await js(`window._tbOps.analysis.setSearches(${JSON.stringify(s0)}); 1`);   // undoing the add would ask Yes in the page
  ok('...the searches are back as they were', await until(`JSON.stringify(window._tbOps.analysis.searches())===${JSON.stringify(JSON.stringify(s0))}`, 3000), await js(`return JSON.stringify(window._tbOps.analysis.searches());`));
  await run('analysis.sub', { name: 'launch' }); await sleep(600);
  r = await run('screen.press', { name: 'Default Prompt Double-click to send it now' });
  ok('Prompts: a prompt by name', r.ok, JSON.stringify(r));
  const cp0 = await js(`return window.__copied;`);
  r = await run('screen.press', { name: 'Copy the prompt' });
  ok('Prompts: Copy', r.ok && await until(`window.__copied>${cp0}`, 2000), JSON.stringify(r));
  r = await run('analysis.editPrompt', {});
  ok('analysis.editPrompt opens the starred prompt in Launch', r.ok && await until(`window._tbOps.analysis.editingPrompt()`, 6000), JSON.stringify(r));
  await sleep(800);
  r = await run('analysis.promptDone', {});
  ok('analysis.promptDone closes it', r.ok && await until(`!window._tbOps.analysis.editingPrompt()`, 6000), JSON.stringify(r));
  r = await run('analysis.debrief', {});
  ok('analysis.debrief opens Analysis ▸ Daily Report', r.ok && await until(`window._tbOps.analysis.subNow()==='magi'`, 3000), JSON.stringify(r) + ' ' + await js(`return String(window._tbOps.analysis.subNow());`));

  console.log('\nPlaybook ▸ Notebook');
  await tab('playbook'); await sleep(2500);
  r = await run('playbook.create', { title: 'Iris test page' });
  ok('playbook.create makes a page', r.ok && await until(`window.Notebook.pages('pb').then(l=>window.__pbn=l.length), window.__pbn>0`, 6000), JSON.stringify(r));
  await sleep(800);
  const list = await read('playbook.pages');
  ok('playbook.pages lists it', (list.pages || []).includes('Iris test page'), JSON.stringify(list));
  r = await run('playbook.open', { title: 'iris test' });
  ok('playbook.open by words of its name', r.ok, JSON.stringify(r));
  const n = (list.pages || []).indexOf('Iris test page') + 1;
  r = await run('playbook.open', { title: String(n) });
  ok('...and by its number in the list', r.ok && /Iris test page/.test(r.shown), JSON.stringify(r));
  r = await run('playbook.mode', { mode: 'edit' });
  ok('playbook.mode Edit', r.ok && (await read('playbook.current')).mode === 'edit', JSON.stringify(r));
  ok('...Undo: View', (await undo()).ok && (await read('playbook.current')).mode === 'view');
  r = await run('playbook.search', { text: 'iris test' });
  ok('playbook.search fills the search box', r.ok && (await read('playbook.current')).search === 'iris test', JSON.stringify(r));
  ok('...Undo empties it', (await undo()).ok && (await read('playbook.current')).search === '');
  r = await run('playbook.rename', { page: 'iris test page', to: 'Iris renamed page' });
  ok('playbook.rename', r.ok && await until(`window.Notebook.pages('pb').then(l=>window.__pbt=l.map(p=>p.title)), (window.__pbt||[]).includes('Iris renamed page')`, 4000), JSON.stringify(r));
  ok('...Undo renames it back', (await undo()).ok && await until(`window.Notebook.pages('pb').then(l=>window.__pbt=l.map(p=>p.title)), (window.__pbt||[]).includes('Iris test page')`, 4000));
  r = await run('playbook.rename', { page: 'daily reminder', to: 'x' });
  ok('...a pinned page keeps its name', !r.ok, JSON.stringify(r));
  r = await run('playbook.trash', {});
  ok('playbook.trash opens the Trash to look', r.ok && await until(`[...document.querySelectorAll('.docx-modal, [class*="docx"]')].some(e=>/Trash/.test(e.textContent||'') && e.offsetParent)`, 3000), JSON.stringify(r));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`); await sleep(400);

  console.log('\nPlaybook ▸ Content');
  r = await run('playbook.section', { name: 'content' });
  ok('playbook.section: Content', r.ok, JSON.stringify(r));
  const ct = await read('playbook.content').catch((e) => ({ error: String(e) }));
  ok('playbook.content answers (its items, or why not in words)', Array.isArray(ct.items) || /Content did not load/.test(JSON.stringify(ct)), JSON.stringify(ct).slice(0, 300));
  r = await run('playbook.contentRefresh', {});
  ok('playbook.contentRefresh all answers in words', typeof (r.shown || r.why) === 'string', JSON.stringify(r));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

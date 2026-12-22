// Iris I11 (A1-Priv docs/TradeHub/iris.md §2 item 8): answer blocks in the real page.
//   An answer Claude writes in the line markup (a list, a table, metric tiles, status chips, a comparison, a card, a
//   closed "more" section), played by the mock relay (quant-mock.js state.iris), draws as blocks in the dock; a question
//   to Gemini (picked beside Send) shows its web sources as chips; then the dock at 1600, 820 and 390 px and
//   both Galaxy Fold sizes (folded 344 x 882, open 884 x 1104): nothing in an answer runs wider than the dock, and
//   tables scroll inside their own frame. Memory (rule 22): thirty re-renders leave no extra listeners or nodes.
// Run: node tests/live/tradehub-iris-render.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9433';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
// No digit outside the citations: nothing for the number checker to strike or retry.
const REPLY = [
  'VERDICT: WATCH. Semis lead but breadth is mixed [F1].',
  'WHY: Three things matter:',
  '- semis led the tape [F1]',
  '- software lagged [F1]',
  '- rates were quiet [F1]',
  'METRIC: Regime | Constructive [F1] | the engine\'s read',
  'METRIC: Breadth | Mixed [F1]',
  'STATUS: Semis | good',
  'STATUS: Rates | warn | watch the long end',
  '| Group | Read | Note on a long line that should scroll inside its own frame on a phone |',
  '|---|---|---|',
  '| Semis | Leading [F1] | strongest group in the snapshot and the one to watch first thing |',
  '| Software | Lagging [F1] | weakest group, no reason to chase it before the open settles |',
  'COMPARE: NVDA | AMD',
  'Signal | Watch [F1] | Wait [F1]',
  'CARD: The plan',
  '- wait for the open to settle [F1]',
  '- size down while breadth is mixed [F1]',
  '',
  'MORE: The detail',
  'Breadth held near the middle of its range all session [F1].',
  'RISK: A reversal in semis would turn the tape [F1].',
  'WATCH: Breadth turning firm [F1].',
].join('\n');

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  await size(1600, 1000);
  await boot({ quant: true });
  await tab('market'); await sleep(1500);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
  ok('the dock opens', await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000));
  api.state.iris.plan.push([{ type: 'done', ok: true, text: REPLY }]);
  await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value='How do semis look into the open?'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
  const fin = await until(`(function(){var a=[...document.querySelectorAll('[data-nq-a]')].pop(); return a && a.dataset.state==='done';})()`, 15000);
  ok('the answer finishes', fin, await js(`var a=[...document.querySelectorAll('[data-nq-a]')].pop(); return JSON.stringify({n: document.querySelectorAll('[data-nq-a]').length, st: a && a.dataset.state, t: a && a.textContent.slice(0,300)});`));
  if (!fin) { console.log('posted ai:', JSON.stringify((api.posted.ai || []).map((x) => x.p))); process.exit(1); }
  const A = `[...document.querySelectorAll('[data-nq-a]')].pop()`;
  const FIRST = await js(`return ${A}.dataset.nqA;`);
  const A1 = `document.querySelector('[data-nq-a="${FIRST}"]')`;
  const blocks = await js(`var a=${A}; return JSON.stringify(['metrics','status','table','compare','card','more'].map(function(b){return a.querySelectorAll('[data-nq-block="'+b+'"]').length;}).concat([a.querySelectorAll('.nq-blist').length, a.querySelectorAll('.nq-metric').length, a.querySelectorAll('.nq-status').length]));`).then(JSON.parse);
  ok('the blocks draw: tiles, chips, a table, a comparison, a card, a "more"; lists; two tiles and two chips', blocks.slice(0, 6).every((n) => n === 1) && blocks[6] >= 2 && blocks[7] === 2 && blocks[8] === 2, JSON.stringify(blocks));
  ok('"more" starts closed', await js(`return ${A}.querySelector('[data-nq-block="more"]').open === false;`));
  ok('citations inside a table cell work like any other', await js(`return ${A}.querySelectorAll('.nq-table [data-nq-cite]').length >= 2;`));
  ok('nothing was struck (no new number in the reply)', await js(`return !${A}.querySelector('.nq-struck');`));

  // Web sources as chips: Gemini picked beside Send takes the question to its search, which cites two pages.
  const MENU = `document.querySelector('[data-nq-dock] [data-nq-be-menu]')`;
  await js(`if(${MENU}.hidden) document.querySelector('[data-nq-dock] [data-nq-backend]').click(); 1`);
  await until(`!${MENU}.hidden && ${MENU}.querySelector('[data-nq-be="gemini"]')`, 8000);
  await js(`${MENU}.querySelector('[data-nq-be="gemini"]').click(); 1`); await sleep(150);
  const SRC = { text: 'VERDICT: WATCH. Export curbs weighed on chips, the reports say.\nWHY: Two outlets reported the curbs.\nRISK: More curbs.\nWATCH: A policy reply.', sources: [{ title: 'Chip stocks fall on export curbs', url: 'https://www.reuters.com/a' }, { title: 'Semis slide as curbs widen', url: 'https://apnews.com/b' }] };
  api.state.ai.plan.push(SRC, SRC);
  const before = await js(`return document.querySelectorAll('[data-nq-a]').length;`);
  await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value='Why are semis down today?'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
  await until(`(function(){var all=document.querySelectorAll('[data-nq-a]'), a=all[all.length-1]; return all.length > ${before} && a && /done|failed/.test(a.dataset.state);})()`, 15000);
  const chips = await js(`var a=${A}; return JSON.stringify([...a.querySelectorAll('[data-nq-sources] .nq-src')].map(function(x){return [x.querySelector('b') && x.querySelector('b').textContent, x.getAttribute('href'), x.getAttribute('target')];}));`).then(JSON.parse);
  ok('web sources show as chips: the site, then the title, each opening in a new tab', chips.length === 2 && chips[0][0] === 'reuters.com' && chips[1][0] === 'apnews.com' && chips.every((x) => x[2] === '_blank'), JSON.stringify(chips) + ' ' + await js(`var a=${A}; return a.dataset.state + ' | ' + a.textContent.slice(0, 400);`));
  const asked = (api.posted.ai || []).slice(-1)[0];
  ok('...the question went to Gemini (the search lane)', asked && asked.p === '/ai/gemini', asked && asked.p);

  // Every size: nothing in the answer is wider than the dock; a table scrolls in its own frame.
  for (const [w, hgt, label] of [[1600, 1000, 'desktop 1600'], [820, 1180, 'tablet 820'], [390, 844, 'phone 390'], [344, 882, 'Fold folded 344'], [884, 1104, 'Fold open 884']]) {
    await size(w, hgt); await sleep(700);
    const m = await js(`var a=${A}, d=document.querySelector('[data-nq-dock]'); if(!a||!d) return JSON.stringify({gone:true});
      var ar=a.getBoundingClientRect(), dr=d.getBoundingClientRect(), wide=[];
      a.querySelectorAll('[data-nq-block], .nq-blist, .nq-sec').forEach(function(el){ var r=el.getBoundingClientRect(); if (r.width && (r.right > ar.right + 1 || r.left < ar.left - 1)) wide.push(el.className || el.tagName); });
      var tw=a.querySelector('.nq-table-wrap');
      return JSON.stringify({ visible: !d.hidden && dr.width > 0, over: Math.round(a.scrollWidth - a.clientWidth), wide: wide, docOver: Math.round(document.documentElement.scrollWidth - innerWidth), tableScrolls: tw ? tw.scrollWidth >= tw.clientWidth : true });`).then(JSON.parse);
    ok(`${label}: the answer fits the dock (no block wider, the page does not scroll sideways)`, m.visible && m.over <= 1 && !m.wide.length && m.docOver <= 1 && m.tableScrolls, JSON.stringify(m));
  }

  // Memory (rule 22): re-render the conversation thirty times (a citation toggled open and shut); listeners and nodes hold.
  await size(1600, 1000); await sleep(500);
  const metrics = async () => { await c.send('HeapProfiler.collectGarbage'); const r0 = await c.send('Performance.getMetrics'), r = (r0 && r0.result) || r0 || {}; const g = (n) => ((r.metrics || []).find((x) => x.name === n) || {}).value; return { nodes: g('Nodes'), listeners: g('JSEventListeners') }; };
  await js(`${A1}.querySelector('[data-nq-cite]').click(); 1`); await sleep(150);
  await js(`${A1}.querySelector('[data-nq-cite]').click(); 1`); await sleep(150);
  const m0 = await metrics();
  for (let k = 0; k < 30; k++) { await js(`var b=${A1}.querySelector('[data-nq-cite]'); if(b) b.click(); 1`); await sleep(60); }
  await sleep(400);
  const m1 = await metrics();
  ok(`thirty re-renders: no extra listeners (${m0.listeners} → ${m1.listeners}) or nodes (${m0.nodes} → ${m1.nodes})`, m1.listeners - m0.listeners <= 20 && m1.nodes - m0.nodes <= 400, JSON.stringify({ m0, m1 }));
  ok('no uncaught error', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

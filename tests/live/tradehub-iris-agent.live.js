// Iris on Claude (A1-Priv docs/TradeHub/iris-claude.md, IC7): the dock driving the new loop in the real page.
//   A mock relay (quant-mock.js state.iris) plays what Claude on the PC would ask for: the page sends its tools once
//   (need_manifest), runs each tool call through the real registry and actions (a change, a refused unknown action),
//   answers each call, and draws the turn: its steps, then the answer, with one Undo for the whole request. After a
//   web read a change asks Yes in the page, and a No stops it. With the PC off, the lighter model (quant-api
//   /ai/agent, state.ai.agent) runs the same loop and the turn says "PC off: lighter model". Then the dock at 1600,
//   820 and 390 px and both Galaxy Fold sizes (folded 344 x 882, open 884 x 1104): nothing in a turn runs wider than
//   the dock. Memory (rule 22): the turns leave no extra listeners behind.
// Run: node tests/live/tradehub-iris-agent.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9437';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const call = (id, name, args) => ({ type: 'tool_call', id, name, args });

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  {
    await size(1600, 1000);
    await boot({ quant: true });
    await tab('market'); await sleep(1500);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
    ok('the dock opens', await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000));
    const send = (text) => js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value=${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
    const A = `[...document.querySelectorAll('[data-nq-a]')].pop()`;
    const doneAgent = (n) => until(`(function(){var all=[...document.querySelectorAll('[data-nq-a]')].filter(function(a){return a.querySelector('[data-nq-agent]');}); var a=all[all.length-1]; return all.length >= ${n} && a && /done|failed/.test(a.dataset.state);})()`, 20000);
    const metrics = async () => { await c.send('HeapProfiler.collectGarbage'); const r0 = await c.send('Performance.getMetrics'), r = (r0 && r0.result) || r0 || {}; const g = (n) => ((r.metrics || []).find((x) => x.name === n) || {}).value; return { nodes: g('Nodes'), listeners: g('JSEventListeners') }; };
    const m0 = await metrics();

    console.log('\nA request Claude runs');
    api.state.iris.plan.push([
      { type: 'text', text: 'On it.' },
      call('t1', 'watchlist', { action: 'add', args: { symbol: 'SMCI' } }),
      call('t2', 'trading', { action: 'placeOrder', args: { symbol: 'MU', qty: 10 } }),
      { type: 'wait' },
      { type: 'done', ok: true, text: 'I added **SMCI** to your watchlist. I cannot place orders.' },
    ]);
    await send('add super micro to my watchlist and buy 10');
    ok('the turn finishes as Iris on Claude', await doneAgent(1), await js(`return ${A} && ${A}.textContent.slice(0, 300);`));
    const sent = api.posted.iris || [];
    ok('the page sent its tools once, after the relay asked (need_manifest)', sent.length === 2 && !sent[0].manifest && sent[1].manifest && api.state.iris.manifests === 1 && sent[0].hash === sent[1].hash, JSON.stringify(sent.map((b) => [!!b.manifest, b.hash, b.model])));
    ok('...with every part of the app as a tool, the readers, look and the two thinking tools', ['read', 'look', 'deep_think', 'orca_deliberate', 'watchlist', 'charts', 'trading'].every((n) => (api.state.iris.tools || []).includes(n)), JSON.stringify(api.state.iris.tools));
    ok('...on Claude Haiku, with the turn note (open tab, focus) before the words', sent[1].model === 'haiku' && /^\[.*open tab: market/.test(sent[1].text) && /add super micro/.test(sent[1].text), sent[1].text.slice(0, 200));
    const res = api.posted.irisResults || [];
    ok('each call was run in the page and answered: the add done, the unknown action refused', res.length === 2 && !res[0].is_error && /SMCI/.test(res[0].text) && res[1].is_error, JSON.stringify(res));
    const rows = await js(`return JSON.stringify([...${A}.querySelectorAll('[data-nq-dos] li')].map(function(l){return [l.dataset.ok, l.textContent];}));`).then(JSON.parse);
    ok('the turn lists its steps: the add done, the refused order not done', rows.length === 2 && rows[0][0] === '1' && /SMCI/.test(rows[0][1]) && rows[1][0] === '0', JSON.stringify(rows));
    ok('the answer draws below its steps (bold kept, no raw markup)', await js(`var a=${A}; var t=a.querySelector('.nq-sec-text'); return !!t && /added SMCI/.test(t.textContent) && !/\\*\\*/.test(t.textContent) && !!t.querySelector('b,strong');`));
    ok('the watchlist really has SMCI (the step ran through the registry and saved)', await until(`${JSON.stringify(false)} || true`, 10) && (await until(`true`, 10)) && (api.posted.watchlists || []).some((l) => l.includes('SMCI')) || await (async () => { await sleep(2500); return (api.posted.watchlists || []).some((l) => l.includes('SMCI')); })(), JSON.stringify((api.posted.watchlists || []).slice(-1)));
    ok('one Undo for the whole request', await js(`return ${A}.querySelectorAll('[data-nq-undo]').length === 1;`));

    console.log('\nA web read, then a change');
    api.state.iris.plan.push([
      { type: 'web', name: 'WebFetch', what: 'https://example.com/semis' },
      call('t3', 'watchlist', { action: 'add', args: { symbol: 'ARM' } }),
      { type: 'done', ok: true, text: 'The page said to add ARM, and you said no, so I did not.' },
    ]);
    await send('read this page about semis and act on it');
    ok('after reading the web, a change asks Yes in the page', await until(`!!document.querySelector('[data-nq-confirm-yes]') && /read the web/.test(document.querySelector('[data-nq-confirm-yes]').closest('[data-nq-a]').textContent)`, 15000),
      await js(`return ${A} && ${A}.textContent.slice(0, 300);`));
    await js(`document.querySelector('[data-nq-confirm-no]').click(); 1`);
    ok('...a No stops it and goes back to Claude as an error', await doneAgent(2) && (api.posted.irisResults || []).slice(-1)[0].is_error === true);
    const webTurn = await js(`var all=[...document.querySelectorAll('[data-nq-a]')].filter(function(a){return a.querySelector('[data-nq-agent]');}); var a=all[all.length-1]; var w=a.querySelector('[data-nq-webread]'); return JSON.stringify({ w: w && w.textContent, t: a.textContent.slice(0, 300) });`).then(JSON.parse);
    ok('...and the turn says what it read', /example\.com/.test(webTurn.w || ''), JSON.stringify(webTurn));

    console.log('\nThe PC is off');
    api.state.ai.agent.push({ content: '', tool_calls: [{ id: 'k1', name: 'watchlist', args: { action: 'add', args: { symbol: 'QCOM' } } }] }, { content: 'Added QCOM to your watchlist.', tool_calls: [] });
    await send('add qualcomm to my watchlist');
    ok('the lighter model takes it, with the same tools in their short form', await doneAgent(3) && (api.posted.agent || []).length === 2 && api.posted.agent[0].tools.some((t) => t.name === 'help') && !api.posted.agent[0].tools.some((t) => t.name === 'deep_think'),
      JSON.stringify((api.posted.agent || []).map((b) => b && b.tools && b.tools.length)));
    ok('...its call ran in the page, and the second step carried the result', /QCOM/.test(JSON.stringify(api.posted.agent[1].messages.slice(-1))));
    ok('...and the turn says "PC off: lighter model"', await js(`var l=${A}.querySelector('[data-nq-light]'); return !!l && l.textContent === 'PC off: lighter model' && /Added QCOM/.test(${A}.textContent);`));

    console.log('\nSizes');
    for (const [w, hgt, name] of [[1600, 1000, '1600'], [820, 1100, '820'], [390, 844, '390'], [344, 882, 'Fold folded'], [884, 1104, 'Fold open']]) {
      await size(w, hgt); await sleep(500);
      const r = await js(`var d=document.querySelector('[data-nq-dock]'); var wideOnes=[...d.querySelectorAll('*')].filter(function(e){return e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible' && e.clientWidth;}).slice(0,3).map(function(e){return (e.className||e.tagName)+':'+e.scrollWidth+'/'+e.clientWidth;}); var bad=[...d.querySelectorAll('[data-nq-agent], [data-nq-agent] *')].filter(function(e){var b=e.getBoundingClientRect(), x=d.getBoundingClientRect(); return b.width && (b.right > x.right + 1 || b.left < x.left - 1);}).map(function(e){return e.className || e.tagName;}); return JSON.stringify({ bad: bad.slice(0, 4), wide: d.scrollWidth > d.clientWidth + 1, dw: d.scrollWidth + '/' + d.clientWidth, wideOnes: wideOnes });`).then(JSON.parse);
      ok(`${name}: nothing in a turn runs wider than the dock`, !r.bad.length && !r.wide, JSON.stringify(r));
    }
    await size(1600, 1000);

    console.log('\nMemory and errors');
    const m1 = await metrics();
    // Three turns stay on screen (their buttons are listeners), so a small rise is expected; a leak would grow per step.
    ok(`the turns leave no runaway listeners or nodes (rule 22): ${m0.listeners} -> ${m1.listeners}, ${m0.nodes} -> ${m1.nodes}`, m1.listeners - m0.listeners <= 60 && m1.nodes - m0.nodes <= 1500, JSON.stringify({ m0, m1 }));
    ok('no page errors', !errs.length, errs.join(' | '));
  }   // rule 27: cdp.js closes this run's own browser when it exits (its own CDP_PORT)
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

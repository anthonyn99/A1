// Iris settings ▸ Limits (A1-Priv TradeHub/iris/ui/limits.js, 2026-12-22) in the real page, with Orca and quant-api
// played here: the 5-hour and week stops (slider, No stop), conversations a day and the lighter model's steps a day
// (steppers); each change reaches its home once (Orca's /claude/settings, quant-api's /ai/agent/limits); Iris reads and
// changes them too (neo.limits, neo.setLimit, undo); 1600, 820, 390 px and both Fold sizes; 20 openings leave nothing.
// Run: CDP_PORT=9467 node tests/live/tradehub-iris-limits.live.js   (SHOTS_DIR for screenshots)
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9467';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500) : '')); }
};
const H = 3_600_000;

function fakeOrca() {
  const lane = (runs, share, tokens) => ({ runs, tokens, share });
  const S = { calls: [],
    limits: { iris: { session: 0.85, week: 0.9, perDay: 40 }, analysis: { session: 0.75, week: 0.9, perDay: null } },
    windows: { five_hour: { total: 0.42, resets_at: CLOCK + 2 * H, lanes: { iris: lane(4, 0.06, 500000) } }, seven_day: { total: 0.31, resets_at: CLOCK + 60 * H, lanes: { iris: lane(20, 0.04, 3e6) } } } };
  S.handle = (req) => {
    const u = new URL(req.url), p = u.pathname.replace('/v1', ''), m = req.method, b = req.postData ? JSON.parse(req.postData) : null;
    if (!/^\/claude/.test(p)) return null;
    S.calls.push({ p: p + u.search, m, b });
    if (p === '/claude/settings') { for (const [l, x] of Object.entries(b)) S.limits[l] = { ...S.limits[l], ...x }; return { json: { ok: true, limits: S.limits } }; }
    return { json: { now: CLOCK, reading: { at: CLOCK - 60_000 }, limits: S.limits, windows: S.windows, runs: [] } };
  };
  return S;
}

(async () => {
  const api = quantApi(), orca = fakeOrca(), base = api.mock.handle.bind(api.mock);
  const mock = Object.assign(Object.create(Object.getPrototypeOf(api.mock)), api.mock, {
    handle: (req) => (req.method !== 'OPTIONS' && req.url.includes('orca.vedapatel05') && orca.handle(req)) || base(req) });
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  await size(1600, 1000);
  await boot({ quant: true });
  await tab('market'); await sleep(1200);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
  await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000);
  const P = `document.querySelector('[data-nq-settings-pop]')`, L = `${P}.querySelector('[data-nq-limits]')`;
  const open = async () => {
    await js(`document.querySelector('[data-nq-dock] [data-nq-settings-btn]').click(); 1`);
    await until(`${P}`, 5000);
    await js(`${P}.querySelector('[data-nqp-view="limits"]').click(); 1`);
    return until(`${L} && ${L}.querySelectorAll('.nql-c').length === 4`, 8000);
  };
  const close = async () => { await js(`var x=${P} && ${P}.querySelector('[data-stp-close]'); if (x) x.click(); 1`); await until(`!${P}`, 3000); };

  console.log('\nThe view');
  ok('Iris settings has a Limits tab; it shows four cards in two groups', await open(), await js(`return ${P} ? ${P}.innerText.slice(0, 400) : 'no popup';`));
  ok('No stop is the sliding switch', await js(`return [...${L}.querySelectorAll('[data-nql-off]')].length === 2 && [...${L}.querySelectorAll('[data-nql-off]')].every(function(i){return i.classList.contains('tb-sw') && i.getAttribute('role')==='switch';});`));
  const v = await js(`var q=function(w){return ${L}.querySelector('[data-nql="'+w+'"]');}; return JSON.stringify({ s: q('session').querySelector('.nql-v').textContent, w: q('week').querySelector('.nql-v').textContent, d: q('perDay').querySelector('.nql-n').value, l: q('light').querySelector('.nql-n').value, groups: [...${L}.querySelectorAll('.nql-g h3')].map(function(x){return x.textContent;}), use: q('session').querySelector('.nql-use').textContent, light: q('light').querySelector('.nql-use').textContent, tick: !!q('session').querySelector('.nql-now') });`).then(JSON.parse);
  ok('each limit as saved: 85%, 90%, 40 a day, 30 steps', v.s === '85%' && v.w === '90%' && v.d === '40' && v.l === '30', JSON.stringify(v));
  ok('...the groups: Claude on your PC, PC off', v.groups.join('|') === 'Claude on your PC|PC off: lighter model', v.groups.join('|'));
  ok('...the 5-hour card says how much is used now, with Iris\'s part, marked on its slider', /42% used/.test(v.use) && /Iris about 6%/.test(v.use) && v.tick, v.use);
  ok('...the lighter model card says today\'s count', /7 used today/.test(v.light), v.light);
  ok('opening read each side once (no polling)', orca.calls.filter((x) => x.m === 'GET').length === 1, orca.calls.map((x) => x.m + ' ' + x.p));
  const outlined = await js(`return [...${L}.querySelectorAll('button')].every(function(b){ var s=getComputedStyle(b); return parseFloat(s.borderTopWidth) >= 1 && s.borderTopStyle !== 'none'; });`);
  ok('every button has an outline (rulebook 14)', outlined);

  console.log('\nChanging them');
  await js(`var r=${L}.querySelector('[data-nql-range="session"]'); r.value='70'; r.dispatchEvent(new Event('input',{bubbles:true})); r.dispatchEvent(new Event('change',{bubbles:true})); 1`);
  ok('the slider: 70% shown, saved once to Orca as 0.7, then "Saved"', await until(`${L}.querySelector('[data-nql="session"] .nql-st').textContent === 'Saved'`, 4000)
    && orca.limits.iris.session === 0.7 && orca.calls.filter((x) => x.m === 'PUT').length === 1 && await js(`return ${L}.querySelector('[data-nql="session"] .nql-v').textContent === '70%';`), JSON.stringify(orca.calls.slice(-2)));
  await js(`${L}.querySelector('[data-nql-off="week"]').click(); 1`);
  ok('No stop: the week stop is cleared (null), the slider dims', await until(`${L}.querySelector('[data-nql="week"] .nql-st').textContent === 'Saved'`, 4000) && orca.limits.iris.week === null
    && await js(`return ${L}.querySelector('[data-nql="week"] .nql-v').textContent === 'No stop' && ${L}.querySelector('[data-nql-range="week"]').disabled;`));
  const puts0 = orca.calls.filter((x) => x.m === 'PUT').length;
  await js(`var b=${L}.querySelector('[data-nql-plus="perDay"]'); b.click(); b.click(); b.click(); 1`);
  ok('three taps on +: 43 shown at once, then ONE save of 43', await js(`return ${L}.querySelector('[data-nql-value="perDay"]').value === '43';`)
    && await until(`${L}.querySelector('[data-nql="perDay"] .nql-st').textContent === 'Saved'`, 4000) && orca.limits.iris.perDay === 43 && orca.calls.filter((x) => x.m === 'PUT').length === puts0 + 1);
  await js(`var b=${L}.querySelector('[data-nql-plus="light"]'); for (var i=0;i<5;i++) b.click(); 1`);
  ok('the lighter model: five taps, one save of 35 to quant-api', await until(`${L}.querySelector('[data-nql="light"] .nql-st').textContent === 'Saved'`, 4000)
    && (api.posted.agentLimits || []).length === 1 && api.posted.agentLimits[0].cap === 35 && api.state.ai.agentLimits.cap === 35, JSON.stringify(api.posted.agentLimits));
  await js(`var b=${L}.querySelector('[data-nql-plus="perDay"]'); for (var i=0;i<20;i++) b.click(); 1`);
  ok('+ stops at the most allowed (50), and turns off there', await js(`return ${L}.querySelector('[data-nql-value="perDay"]').value === '50' && ${L}.querySelector('[data-nql-plus="perDay"]').disabled;`));
  await until(`${L}.querySelector('[data-nql="perDay"] .nql-st').textContent === 'Saved'`, 4000);

  console.log('\nTyping a number (2026-12-22: the boxes could not be typed in)');
  const key = async (k, code) => { for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: k === 'Enter' ? 13 : k === 'Tab' ? 9 : 0 }); };
  const n0 = (api.posted.agentLimits || []).length;
  await js(`${L}.querySelector('[data-nql-value="light"]').focus(); 1`);
  await c.send('Input.insertText', { text: '4x5' });
  await sleep(300);
  ok('...focused, it gets no clear X (TradeHub\'s clear box stays out: the number keeps its room on a phone)', await js(`var i=${L}.querySelector('[data-nql-value="light"]'); return !i.hasAttribute('data-tb-clearbox') && !i.parentNode.querySelector('[data-tb-clearbox-x]');`));
  ok('the box takes typing (all of it selected on focus); a letter is dropped', await js(`return ${L}.querySelector('[data-nql-value="light"]').value === '45';`), await js(`return ${L}.querySelector('[data-nql-value="light"]').value;`));
  await key('Enter', 'Enter');
  ok('...Enter saves it once: 45 to quant-api', await until(`${L}.querySelector('[data-nql="light"] .nql-st').textContent === 'Saved'`, 4000) && api.posted.agentLimits.length === n0 + 1 && api.state.ai.agentLimits.cap === 45, JSON.stringify(api.posted.agentLimits.slice(-2)));
  await js(`${L}.querySelector('[data-nql-value="perDay"]').focus(); 1`);
  await c.send('Input.insertText', { text: '99' });
  await js(`${L}.querySelector('[data-nql-value="perDay"]').blur(); 1`);
  ok('...a number past the most allowed, then leaving the box: kept at 50 (nothing new saved)', await js(`return ${L}.querySelector('[data-nql-value="perDay"]').value === '50';`) && orca.limits.iris.perDay === 50);
  await js(`${L}.querySelector('[data-nql-value="perDay"]').focus(); 1`);
  await c.send('Input.insertText', { text: '12' });
  await js(`${L}.querySelector('[data-nql-value="perDay"]').blur(); 1`);
  ok('...12 typed, then leaving the box: saved to Orca as 12', await until(`${L}.querySelector('[data-nql="perDay"] .nql-st').textContent === 'Saved'`, 4000) && orca.limits.iris.perDay === 12, JSON.stringify(orca.limits.iris));
  const green = await js(`var bad=[]; [${P}].concat([...${P}.querySelectorAll('*')]).forEach(function(e){ var s=getComputedStyle(e); [s.color,s.borderTopColor,s.backgroundColor,s.accentColor,s.outlineColor].forEach(function(c){ if (/134, 197, 160|196, 228, 209|94, 156, 120/.test(c||'')) bad.push((e.className||e.tagName)+': '+c); }); }); return JSON.stringify(bad.slice(0,5));`).then(JSON.parse);
  ok('no green anywhere in Iris settings (the popup wears the purple, pink and gray theme)', !green.length, green);
  await shot('iris-limits-1600');

  console.log('\nSizes');
  for (const [w, hgt, label] of [[820, 1180, 'tablet 820'], [390, 844, 'phone 390'], [344, 882, 'Fold folded 344'], [884, 1104, 'Fold open 884'], [1600, 1000, 'desktop 1600']]) {
    await size(w, hgt); await sleep(600);
    const m = await js(`var p=${P}, l=${L}; if(!p||!l) return JSON.stringify({gone:true}); var pr=p.getBoundingClientRect(), wide=[];
      l.querySelectorAll('.nql-c, .nql-h, .nql-step, .nql-track, .nql-f').forEach(function(el){ var r=el.getBoundingClientRect(); var c=el.closest('.nql-c').getBoundingClientRect(); if (r.right > c.right + 1 || r.left < c.left - 1 || r.right > pr.right + 1) wide.push(el.className); });
      var cut=[...l.querySelectorAll('b, small, .nql-v, .nql-n, .nql-use')].filter(function(e){return e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible';}).map(function(e){return e.textContent;});
      return JSON.stringify({ wide: wide, cut: cut, side: Math.round(document.documentElement.scrollWidth - innerWidth), inside: pr.left >= -1 && pr.right <= innerWidth + 1 });`).then(JSON.parse);
    ok(`${label}: every card fits the popup, nothing cut, no sideways scroll`, !m.gone && !m.wide.length && !m.cut.length && m.side <= 1 && m.inside, JSON.stringify(m));
    await shot('iris-limits-' + w);
  }

  console.log('\nIris knows them');
  await close();
  await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 8000);
  const read = await js(`const R = (await import('./TradeHub/iris/reg/index.js')).Registry; return JSON.stringify(await R.reader('neo.limits').def.read({}));`).then(JSON.parse);
  ok('the reader neo.limits gives all four', read.session === 70 && read.week === null && read.perDay === 12 && read.lighterModel.cap === 45, JSON.stringify(read));
  const set = await js(`const s = window.__tbNeoApp.session; const r = await s.actions.run('neo.setLimit', { which: 'session', value: 80 }, { who: 'neo' }); return JSON.stringify({ ok: r.ok, shown: r.shown, why: r.why });`).then(JSON.parse);
  ok('neo.setLimit changes one, and says what it was', set.ok && /5-hour session: 80% \(was 70%\)/.test(set.shown) && orca.limits.iris.session === 0.8, JSON.stringify(set));
  await js(`await window.__tbNeoApp.session.actions.undo(); return 1;`);
  ok('...undo puts it back', orca.limits.iris.session === 0.7, orca.limits.iris.session);
  const bad = await js(`const r = await window.__tbNeoApp.session.actions.run('neo.setLimit', { which: 'light', value: 99 }, { who: 'neo' }); return JSON.stringify({ ok: r.ok, why: r.why || r.shown });`).then(JSON.parse);
  ok('...a value out of range is refused in words, nothing saved', !bad.ok && /1 to 60/.test(bad.why) && api.state.ai.agentLimits.cap === 45, JSON.stringify(bad));

  console.log('\nMemory (rule 22)');
  const metrics = async () => { await c.send('HeapProfiler.collectGarbage'); const r0 = await c.send('Performance.getMetrics'), r = (r0 && r0.result) || r0 || {}; const g = (n) => ((r.metrics || []).find((x) => x.name === n) || {}).value; return { nodes: g('Nodes'), listeners: g('JSEventListeners') }; };
  await open(); await close();
  const m0 = await metrics();
  for (let k = 0; k < 20; k++) { await open(); await close(); }
  await sleep(400);
  const m1 = await metrics();
  ok(`20 openings: no extra listeners (${m0.listeners} → ${m1.listeners}) or nodes (${m0.nodes} → ${m1.nodes})`, m1.listeners - m0.listeners <= 10 && m1.nodes - m0.nodes <= 150, JSON.stringify({ m0, m1 }));
  ok('no uncaught error', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

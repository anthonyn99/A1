// TradeHub Helios issues on screen (Batch 11 E4, A1-Priv docs/TradeHub/cortex-evolve.md; A1-Priv
// TradeHub/ui/cortex-issues.js). An issue is a quant-bot job that failed (workers3/quant-bot lib/issues.js): the
// Helios strip counts the open ones and opens the history; the Desk's rooms and agents carry their counts, a zoomed
// room's debrief lists its open issues; Control ▸ Alerts ▸ Helios has an Issue history button; the push's deep link
// cortex:issues:<id> opens the history on that issue; Iris reads them and opens the history. Desktop, tablet, phone;
// closing the popup leaves nothing behind.
//
// Run: node tests/live/tradehub-cortex-issues.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const sub = (name) => js(`var b=[...document.querySelectorAll('[data-ncx-sub]')].find(function(x){return x.textContent.trim()===${JSON.stringify(name)};}); b.click(); return 1;`);
  const pop = `document.querySelector('[data-ncx-issues-pop]')`;
  const closePop = async () => { await js(`var d=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); d && d.click(); return 1;`); return until(`!document.querySelector('[data-ncx-issues-pop]') && !document.querySelector('[data-ncx-scrim]')`, 3000); };
  const route = (r) => js(`var A=await import('/A1/TradeHub/ui/alerts.js'); A.routeAlert(${JSON.stringify(r)}); return 1;`);
  try {
    console.log('\n1. The Helios strip (1600)');
    await size(1600, 1000);
    await boot({ quant: true });
    await tab('cortex');
    await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    await js(`var b=document.querySelector('[data-ncx-sub="overview"]'); b && b.click(); return 1;`);
    ok('the strip shows "1 issue open", outlined, red for a confirmed issue', await until(`(function(){ var b=document.querySelector('[data-ncx-issues-chip]'); return b && b.getAttribute('data-ncx-issues-chip')==='1' && /1 issue open/.test(b.textContent) && b.classList.contains('is-bad') && b.tagName==='BUTTON'; })()`, 10000),
      await js(`var b=document.querySelector('[data-ncx-issues-chip]'); return b ? b.outerHTML : 'none';`));
    const reads0 = bot.issueReads || 0;
    await js(`document.querySelector('[data-ncx-issues-chip]').click(); return 1;`);
    ok('a click opens the history: one GET /issues, open first, then resolved', await until(`${pop} && ${pop}.querySelector('[data-ncx-issues-sec="open"] [data-ncx-issue="7"]') && ${pop}.querySelector('[data-ncx-issues-sec="resolved"] [data-ncx-issue="5"]')`, 6000) && (bot.issueReads || 0) === reads0 + 1);
    ok('...an open row names its agent (no id), what failed, since when and how often (rulebook 18 dates)', await js(`var r=${pop}.querySelector('[data-ncx-issue="7"]'), t=r.innerText; return /Scalp Scout run failed/.test(t) && /Scalp Scout/.test(r.querySelector('small').textContent) && !/scout-scalp/.test(t) && /529/.test(t) && /3 times in a row/.test(t) && /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \\d{1,2}, \\d{1,2}:\\d{2} (AM|PM)/.test(t) && /ago|just now/.test(t) && !/\\b(1[3-9]|2[0-3]):\\d{2}\\b/.test(t);`),
      await js(`return ${pop}.querySelector('[data-ncx-issue="7"]').innerText;`));
    ok('...a resolved row says when and how', await js(`var t=${pop}.querySelector('[data-ncx-issue="5"]').innerText; return /Resolved/.test(t) && /ran fine again/.test(t) && /Critic/.test(t);`));
    ok('...each row is its own outlined card', await js(`return [...${pop}.querySelectorAll('[data-ncx-issue]')].every(function(r){ return getComputedStyle(r).borderTopStyle==='solid' && parseFloat(getComputedStyle(r).borderTopWidth) > 0; });`));
    ok('self-healing: the open row says it is queued, next in line for ORCA', await js(`var x=${pop}.querySelector('[data-ncx-issue="7"] [data-ncx-heal="queued"]'); return !!x && x.getAttribute('data-ncx-heal-pos')==='1' && /Queued #1/.test(x.innerText) && /Next in line/.test(x.innerText) && getComputedStyle(x.querySelector('.nci-heal-p')).borderTopStyle==='solid';`),
      await js(`var x=${pop}.querySelector('[data-ncx-issue="7"]'); return x ? x.innerText : 'none';`));
    ok('...and the popup says how many are queued', await js(`var l=${pop}.querySelector('[data-ncx-heal-lead]'); return !!l && /Self-healing: 1 issue queued/.test(l.textContent);`));
    await shot('issues-pop-1600');
    ok('Escape closes it and leaves no backdrop', (await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`)) && await until(`!document.querySelector('[data-ncx-issues-pop]') && !document.querySelector('[data-ncx-scrim]')`, 3000));

    console.log('\n2. The Desk');
    await sub('Desk');
    await until(`document.querySelectorAll('[data-ncx-office-room]').length === 8`, 20000);
    ok('the Scalp room\'s card carries "1 issue"; rooms with none carry no badge', await until(`(function(){ var s=document.querySelector('[data-ncx-office-room="scalp"] [data-ncx-issues]'); return !!s && /1 issue/.test(s.textContent) && !document.querySelector('[data-ncx-office-room="day"] [data-ncx-issues]'); })()`, 6000),
      await js(`return [...document.querySelectorAll('[data-ncx-office-room]')].map(function(x){ return x.dataset.ncxOfficeRoom+':'+(x.querySelector('[data-ncx-issues]')?1:0); }).join();`));
    ok('the HQ chips say "1 open issue", an outlined button', await js(`var b=document.querySelector('[data-ncx-office-issues]'); return !!b && /1 open issue/.test(b.textContent) && getComputedStyle(b).borderTopStyle==='solid';`));
    await js(`document.querySelector('[data-ncx-office-room="scalp"]').click(); return 1;`);
    ok('a zoomed room\'s debrief lists its open issue and the resolved count', await until(`(function(){ var d=document.querySelector('[data-ncx-room-issues="scalp"]'); return d && d.querySelector('[data-ncx-issue="7"]') && /None resolved in the last 30 days/.test(d.textContent); })()`, 5000),
      await js(`var d=document.querySelector('[data-ncx-room-issues]'); return d ? d.innerText : 'none';`));
    ok('...the Scalp Scout\'s card wears the badge, the Trader\'s does not', await js(`var s=document.querySelector('[data-ncx-office-panel="room"] [data-ncx-agent="scout-scalp"] [data-ncx-issues]'), t=document.querySelector('[data-ncx-office-panel="room"] [data-ncx-agent="trader-scalp"] [data-ncx-issues]'); return !!s && !t;`),
      await js(`return [...document.querySelectorAll('[data-ncx-office-panel="room"] [data-ncx-agent]')].map(function(x){ return x.getAttribute('data-ncx-agent')+':'+(x.querySelector('[data-ncx-issues]')?1:0); }).join();`));
    await sleep(600); await shot('issues-room-1600');
    await js(`document.querySelector('[data-ncx-room-issues-all="scalp"]').click(); return 1;`);
    ok('the debrief\'s Issue history opens the room\'s history only (Critic\'s resolved issue left out)', await until(`${pop} && ${pop}.querySelector('[data-ncx-issue="7"]') && !${pop}.querySelector('[data-ncx-issue="5"]') && /Scalp desk: issues/.test(document.querySelector('[data-ncx-drawer]').getAttribute('aria-label'))`, 6000));
    await closePop();
    await js(`var b=document.querySelector('[data-ncx-office-back]'); b && b.click(); return 1;`);
    await until(`!globalThis._tbOps.cortexDesk.focused()`, 4000);
    await js(`document.querySelector('[data-ncx-office-room="research"]').click(); return 1;`);
    ok('a room whose agent resolved one says so', await until(`(function(){ var d=document.querySelector('[data-ncx-room-issues="research"]'); return d && /Nothing failing in this room/.test(d.textContent) && /1 issue resolved in the last 30 days/.test(d.textContent); })()`, 5000),
      await js(`var d=document.querySelector('[data-ncx-room-issues]'); return d ? d.innerText : 'none';`));
    // Batch 11 E8: an agent that is a step inside other processes says so on its card (pink outline; the room's compact card names its process in the chip's title).
    ok('E8: the Critic\'s card says it is a step, not a process; a real process\'s card does not', await js(`var c=document.querySelector('[data-ncx-office-panel="room"] [data-ncx-agent="critic"]'), p=c && c.querySelector('[data-ncx-part]');
      var r=[...document.querySelectorAll('[data-ncx-office-panel="room"] [data-ncx-agent]')].filter(function(x){ return x.dataset.ncxAgent !== 'critic'; });
      return !!p && /A step, not a process/.test(p.textContent) && getComputedStyle(p).borderTopColor === 'rgb(240, 179, 203)' && /skeptic checks/.test(p.title || '') && r.length > 0 && r.every(function(x){ return !x.querySelector('[data-ncx-part]'); });`),
      await js(`var c=document.querySelector('[data-ncx-office-panel="room"] [data-ncx-agent="critic"]'); return c ? c.outerHTML.slice(0, 500) : [...document.querySelectorAll('[data-ncx-office-panel="room"] [data-ncx-agent]')].map(function(x){return x.dataset.ncxAgent;}).join();`));
    await js(`var b=document.querySelector('[data-ncx-office-back]'); b && b.click(); return 1;`);
    await until(`!globalThis._tbOps.cortexDesk.focused()`, 4000);

    console.log('\n3. Iris');
    const iris = await js(`var R=globalThis._tbIris || null; var D=globalThis._tbOps.cortexDesk; var rs=D.rooms(); var sc=rs.find(function(r){return r.id==='scalp';}); return JSON.stringify({ scalp: sc.issues, scout: sc.agents.find(function(a){return a.id==='scout-scalp';}).issues, all: (D.issues()||{}).open.length });`);
    ok('Iris\'s office reader carries each room\'s and agent\'s counts and the open list', iris === JSON.stringify({ scalp: { open: 1, resolved: 0 }, scout: { open: 1, resolved: 0 }, all: 1 }), iris);
    await js(`globalThis._tbOps.cortexDesk.openIssues('scalp'); return 1;`);
    ok('Iris opens a room\'s history', await until(`${pop} && ${pop}.querySelector('[data-ncx-issue="7"]')`, 6000));
    await closePop();

    console.log('\n4. Control ▸ Alerts ▸ Helios, and the push\'s deep link');
    await route('alerts:cortex');
    ok('the Helios section has an outlined Issue history button', await until(`(function(){ var b=document.querySelector('[data-al-cortex-issues]'); return !!b && getComputedStyle(b).borderTopStyle==='solid' && b.getBoundingClientRect().height > 0; })()`, 10000));
    await js(`document.querySelector('[data-al-cortex-issues]').click(); return 1;`);
    ok('...it opens the whole history, names from ids (Scalp Scout, Critic)', await until(`${pop} && ${pop}.querySelector('[data-ncx-issue="7"]') && ${pop}.querySelector('[data-ncx-issue="5"]') && /Scalp Scout/.test(${pop}.innerText) && !/scout-scalp/.test(${pop}.innerText)`, 6000),
      await js(`return ${pop} ? ${pop}.innerText.slice(0, 400) : 'none';`));
    await closePop();
    await tab('portfolio');
    await route('cortex:issues:7');
    ok('cortex:issues:7 opens Helios and the history with that issue flashed', await until(`!!document.querySelector('[data-cortex-tab]') && ${pop} && ${pop}.querySelector('[data-ncx-issue="7"].is-flash')`, 10000),
      await js(`return JSON.stringify({ tab: !!document.querySelector('[data-cortex-tab]'), pop: !!${pop}, row: !!(${pop} && ${pop}.querySelector('[data-ncx-issue="7"]')), drawers: document.querySelectorAll('[data-ncx-drawer]').length, title: (document.querySelector('[data-ncx-drawer]')||{}).ariaLabel || null });`));
    await closePop();

    console.log('\n5. Tablet and phone');
    // Phones and tablets are touch screens: the 42px tap targets apply to a coarse pointer (the shared --dev-tap rule).
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] });
    for (const [w, hgt] of [[820, 1180], [390, 844]]) {
      await size(w, hgt); await sleep(800);
      await sub('Overview');
      await until(`!!document.querySelector('[data-ncx-issues-chip]')`, 8000);
      await js(`document.querySelector('[data-ncx-issues-chip]').click(); return 1;`);
      await until(`${pop} && ${pop}.querySelector('[data-ncx-issue="7"]')`, 6000);
      ok(w + ': the history fits the screen; tap targets at least 40px tall', await js(`var d=document.querySelector('[data-ncx-drawer]').getBoundingClientRect(); var x=document.querySelector('[data-ncx-drawer] [data-ncx="close"]').getBoundingClientRect(); return d.left >= -1 && d.right <= innerWidth + 1 && ![...document.querySelectorAll('[data-ncx-issues-pop] *')].some(function(e){ var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }) && document.querySelector('[data-ncx-issues-chip]').getBoundingClientRect().height >= 40 && x.height >= 40;`),
        await js(`return JSON.stringify({ chip: document.querySelector('[data-ncx-issues-chip]').getBoundingClientRect().height, close: document.querySelector('[data-ncx-drawer] [data-ncx="close"]').getBoundingClientRect().height });`));
      await shot('issues-pop-' + w);
      await closePop();
    }

    console.log('\n6. Nothing left behind');
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await c.send('Emulation.setEmulatedMedia', { features: [] });
    await size(1600, 1000);
    for (let i = 0; i < 6; i++) { await js(`document.querySelector('[data-ncx-issues-chip]').click(); return 1;`); await until(`${pop} && ${pop}.querySelector('[data-ncx-issue]')`, 6000); await closePop(); }
    ok('six opens and closes leave no popup, backdrop or stylesheet copy', await js(`return !document.querySelector('[data-ncx-issues-pop],[data-ncx-scrim]') && document.querySelectorAll('#tbq-cortex-issues-css, link[href*="cortex-issues.css"]').length <= 1;`),
      await js(`return document.querySelectorAll('#tbq-cortex-issues-css, link[href*="cortex-issues.css"]').length;`));

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } catch (e) {}
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();

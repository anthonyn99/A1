// TradeHub ▸ Analysis refine (Batch 17, A1-Priv docs/TradeHub/analysis-refine.md), in the real page against the fake
// Firestore and a stubbed Orca, at PC, tablet and phone size:
//   the saved searches live in Searches and are edited in a popup (add, change, drag, remove after a question), saved
//   once as it closes; Launch holds none of it;
//   each report has a prompt linked to it (its sub-tab's gear), or none; the stars are gone; a double tap
//   still sends a prompt at once; the settings reach the worker only when they changed.
//
// Run: CDP_PORT=9361 node tests/live/tradehub-analysis-refine.live.js
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const SHOTS = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'tradehub-analysis-refine-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const PROMPTS = [
  { id: 'p-daily', name: 'Daily Macro Report', text: 'Test prompt for the daily macro report' },
  { id: 'p-movers', name: 'Today’s market movers', text: 'What factor(s) moved the market the most today?' },
  { id: 'p-week', name: 'Next week’s catalysts', text: 'Weekly trading catalyst tier list for next week' },
  { id: 'p-fed', name: 'Fed check', text: 'What did the Fed say today?' },
];
const CFG = { aiSite: 'orca', orcaUnits: ['chatgpt', 'gemini'], magiMigrated: 1, analysisPromptId: 'p-daily', searches: ['NVDA supply', 'Iran Hormuz latest', 'SPY premarket'] };
const STUB = `(() => {
  const real = window.fetch; window.__net = [];
  const J = (x, s = 200) => Promise.resolve(new Response(JSON.stringify(x), { status: s }));
  window.open = () => null;
  window.fetch = function (url, opts) {
    const at = new URL(String((url && url.url) || url), location.href), m = (opts && opts.method) || 'GET';
    if (at.origin !== location.origin) window.__net.push(m + ' ' + at.host + at.pathname);
    if (/\\/v1\\/deliberations\\/units/.test(at.pathname)) return J({ units: [] });
    if (/\\/v1\\/deliberations/.test(at.pathname)) { if (m === 'POST') { (window.__sent = window.__sent || []).push(JSON.parse(opts.body)); return J({ error: { message: 'stub' } }, 400); } return J({ deliberations: [] }); }
    if (/analysis-config|daily-reminder/.test(at.pathname)) { if (m === 'POST') (window.__cfgPosts = window.__cfgPosts || []).push(JSON.parse(opts.body)); return J({ ok: true }); }
    return real.apply(this, arguments);
  };
})();`;

(async () => {
  const c = await connect({ mock: firebaseMock() });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms = 8000) => { for (let i = 0; i < ms / 200; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(200); } return false; };
  const shot = async (name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const R = '#tradeboard-root';
  const saved = () => js(`return JSON.stringify(((__fakeFs.docs['dashboards/tradeboard_analysis']||{}).cfg||{}).searches);`);
  const key = (k, code) => c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: code || k, windowsVirtualKeyCode: { Escape: 27, ArrowUp: 38, ArrowDown: 40, Enter: 13 }[k] || 0 });
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); localStorage.setItem('tradehub.orcaKey','orca_sk_'+'a'.repeat(40)); 1`);

  for (const [w, h, tag] of [[1440, 900, 'pc'], [880, 1180, 'tablet'], [390, 844, 'phone']]) {
    console.log('\n' + tag);
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
    const seed = `localStorage.setItem('td6_analysis_cfg', ${JSON.stringify(JSON.stringify(CFG))}); localStorage.setItem('tradeboard_prompts_v2', JSON.stringify(${JSON.stringify(PROMPTS)}));
      localStorage.setItem('tb_last_page','analysis'); localStorage.setItem('tb_ana_sub','searches');`;
    await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(250);
    await js(seed + '1');
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    if (!(await until("window.tbAnalysis && window.__fakeFs && document.querySelector('.tb-navtab,[data-bnav]')", 25000))) { ok('TradeHub opened', false); continue; }
    await js(`__fakeFs.remote('dashboards/tradeboard_analysis', {cfg:${JSON.stringify(CFG)}}); __fakeFs.remote('dashboards/tradeboard_prompts', {prompts:${JSON.stringify(PROMPTS)}}); 1`);
    await js(`var t=document.querySelector('.tb-navtab[data-navid="analysis"]'); if(t&&t.offsetParent)t.click(); else {var b=document.querySelector('[data-bnav="analysis"]'); if(b)b.click();} 1`);
    await js(`window.tbAnalysis.show('searches'); 1`);
    ok('Searches opens with its Edit button', await until(`document.querySelector('${R} [data-ana-pane="searches"] .dbr-search-top .tbx-ib')`, 12000));
    await shot(tag + '-searches');

    // ── AR1: the searches' editor ──
    await js(`document.querySelector('${R} [data-ana-pane="searches"] .dbr-search-top .tbx-ib').click(); 1`);
    ok('Edit searches opens the popup and stays on Searches', await until(`document.querySelector('${R} [data-anp="searches"] .anp-row')`) && await js(`return document.querySelector('${R} .ana-page').dataset.anaSubOn==='searches';`));
    await sleep(350);
    ok('...with the saved searches in their order', await js(`return [...document.querySelectorAll('${R} .anp-in')].map(i=>i.value).join('|');`) === CFG.searches.join('|'));
    ok('...inside the screen, nothing cut', await js(`var b=document.querySelector('${R} .stp-box').getBoundingClientRect(); return b.left>=0&&b.right<=innerWidth&&b.bottom<=innerHeight+1&&document.documentElement.scrollWidth<=innerWidth+1;`));
    await shot(tag + '-searches-popup');
    await js(`document.querySelectorAll('${R} .anp-n')[2].focus(); 1`); await key('ArrowUp'); await sleep(150);
    ok('...the arrow keys on a number move it', await js(`return [...document.querySelectorAll('${R} .anp-in')].map(i=>i.value).join('|');`) === 'NVDA supply|SPY premarket|Iran Hormuz latest');
    if (tag === 'pc') {
      const b = await js(`return [0,2].map(i=>{var r=document.querySelectorAll('${R} .anp-n')[i].getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];});`);
      const m = (type, x, y) => c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
      await m('mousePressed', b[0][0], b[0][1]); for (let i = 1; i <= 12; i++) { await m('mouseMoved', b[0][0], b[0][1] + (b[1][1] - b[0][1] + 6) * i / 12); await sleep(20); }
      await m('mouseReleased', b[0][0], b[1][1] + 6); await sleep(500);
      ok('...and so does dragging it', await js(`return [...document.querySelectorAll('${R} .anp-in')].map(i=>i.value).join('|');`) === 'SPY premarket|Iran Hormuz latest|NVDA supply');
      await js(`document.querySelectorAll('${R} .anp-n')[2].focus(); 1`); await key('ArrowUp'); await key('ArrowUp'); await sleep(100);
    }
    await js(`document.querySelector('${R} .anp-x').click(); 1`);
    ok('Remove asks first', await until(`document.querySelector('#uim-overlay.show')`, 2000));
    await key('Escape'); await sleep(200);
    ok('...Escape answers the question only, the popup stays', await js(`return !document.querySelector('#uim-overlay.show') && document.querySelectorAll('${R} .anp-row').length===3;`));
    await js(`document.querySelector('${R} .anp-x').click(); 1`); await until(`document.querySelector('#uim-overlay.show')`, 2000);
    await js(`document.getElementById('uim-ok').click(); 1`); await sleep(200);
    await js(`document.querySelector('${R} [data-anp-add]').click(); 1`); await sleep(100);
    await c.send('Input.insertText', { text: 'CPI preview' });
    ok('Add gives an empty row ready to type in', await js(`return [...document.querySelectorAll('${R} .anp-in')].map(i=>i.value).join('|');`) === 'SPY premarket|Iran Hormuz latest|CPI preview');
    ok('...nothing is saved while it is open', await saved() === JSON.stringify(CFG.searches), await saved());
    await js(`document.querySelector('${R} [data-anp-done]').click(); 1`);
    ok('Done saves them all at once', await until(`JSON.stringify(__fakeFs.docs['dashboards/tradeboard_analysis'].cfg.searches)==='["SPY premarket","Iran Hormuz latest","CPI preview"]'`, 5000), await saved());
    ok('...and Searches shows them', await until(`[...document.querySelectorAll('${R} .dbr-search-card h3')].map(x=>x.textContent).join('|')==='SPY premarket|Iran Hormuz latest|CPI preview'`, 5000));
    await js(`window.tbAnalysis.show('launch'); 1`); await sleep(400);
    ok('Launch holds no Searches card', await js(`return !document.querySelector('#tb-analysis-searches') && !/Add search/.test(document.querySelector('${R} [data-ana-pane="launch"]').textContent);`));
    await shot(tag + '-launch');

    // ── AR2 and AR3: which prompt each report uses ──
    // Each report's prompt is set from its own sub-tab's gear (Launch's three report cards went 2026-12-22).
    const links = () => js(`return JSON.stringify(__fakeFs.docs['dashboards/tradeboard_analysis'].cfg.links);`);
    const openLink = async (kind) => { const sub = kind === 'daily' ? 'magi' : kind; await js(`window.tbAnalysis.show('${sub}'); 1`); await until(`document.querySelector('${R} [data-ana-gear="${kind}"]')`, 12000); await js(`document.querySelector('${R} [data-ana-gear="${kind}"]').click(); 1`); };
    const cfgNow = () => js(`return JSON.stringify(__fakeFs.docs['dashboards/tradeboard_analysis'].cfg.links);`);
    ok('the links are saved once from today\'s prompts', await until(`JSON.stringify((__fakeFs.docs['dashboards/tradeboard_analysis'].cfg||{}).links||0)==='{"daily":"p-daily","movers":"p-movers","weekly":"p-week"}'`, 4000), await cfgNow());
    ok('Launch holds no report cards: each sub-tab sets its own prompt', await js(`return !document.querySelector('${R} [data-ana-link],${R} .ana-sum');`));
    ok('no stars left', await js(`return !document.querySelector('${R} .tb-star-hit') && !/starred|Star /.test(document.querySelector('${R} [data-ana-pane="launch"]').textContent);`));
    const chip = (id) => js(`document.querySelector('${R} [data-prompt-id="${id}"]').click(); 1`);
    await chip('p-movers'); await sleep(150);
    ok('a linked prompt says which report uses it', await js(`return document.querySelector('${R} .ana-used').textContent;`) === 'Used by Today’s Movers');
    await sleep(450); await chip('p-fed'); await sleep(150);
    ok('...an unlinked one says nothing', await js(`return !document.querySelector('${R} .ana-used');`));
    await openLink('weekly');
    ok('a report\'s gear opens its prompt picker', await until(`document.querySelector('${R} [data-anp="link"] .anp-opt')`)); await sleep(350);
    ok('...with today\'s prompt marked, all inside the screen', await js(`var b=document.querySelector('${R} .stp-box').getBoundingClientRect(); return document.querySelector('${R} .anp-opt[aria-checked="true"]').dataset.pick==='p-week'&&b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight+1;`));
    await shot(tag + '-link-popup');
    await js(`document.querySelector('${R} [data-pick="p-fed"]').click(); 1`); await sleep(200);
    ok('...a pick is marked at once', await js(`return (document.querySelector('${R} .anp-opt[aria-checked="true"]')||{dataset:{}}).dataset.pick;`) === 'p-fed', await js(`return (document.querySelector('${R} .anp-opt[aria-checked="true"]')||{dataset:{}}).dataset.pick;`));
    await js(`document.querySelector('${R} [data-pick=""]').click(); 1`); await sleep(200);
    ok('...and so is none', await js(`return (document.querySelector('${R} .anp-opt[aria-checked="true"]')||{dataset:{}}).dataset.pick;`) === '', await js(`return (document.querySelector('${R} .anp-opt[aria-checked="true"]')||{dataset:{}}).dataset.pick;`));
    // The list scrolls inside the dialog: its bar runs beside the choices, never over them (Tony, 2026-12-18).
    const bar = JSON.parse(await js(`var l=document.querySelector('${R} .anp-pick'), one=l.lastElementChild; for(var i=0;i<9;i++){ var x=one.cloneNode(true); x.removeAttribute('data-pick'); x.setAttribute('data-extra',''); l.append(x); } l.scrollTop=40;
      return new Promise(ok=>setTimeout(()=>{ var o=l.children[2].getBoundingClientRect(), t=[...document.querySelectorAll('.vc-rail.on .vc-thumb')].map(e=>e.getBoundingClientRect()).filter(r=>r.height>20&&Math.abs(r.x-o.right)<60);
        ok(JSON.stringify({scrolls:l.scrollHeight>l.clientHeight+4, right:o.right, thumb:t.map(r=>r.x), view:document.querySelector('${R} .anp-view').getBoundingClientRect().right, well:document.querySelector('${R} [data-anp-well]').getBoundingClientRect().right, inWell:document.querySelector('${R} [data-anp-well]').contains(l)})); },350));`));
    await shot(tag + '-scrollbar');
    ok('...its scrollbar never covers a choice, the choices rest in their card (Tony 2026-12-22), and the card lines up with the prompt below', bar.scrolls && bar.inWell && bar.thumb.length > 0 && bar.thumb.every((x) => x >= bar.right) && bar.right < bar.well && Math.abs(bar.well - bar.view) < 1.5, JSON.stringify(bar));
    await js(`document.querySelectorAll('${R} [data-extra]').forEach(e=>e.remove()); 1`);
    await js(`document.querySelector('${R} [data-anp-done]').click(); 1`);
    ok('the worker hears Next Week is off', await until(`(window.__cfgPosts||[]).some(b=>'off' in b&&b.off.join()==='weekly'&&!b.auto.weekly&&b.auto.movers)`, 4000), await js(`return JSON.stringify(window.__cfgPosts);`));
    await js(`window.tbAnalysis.show('weekly'); 1`);
    ok('Next Week says no prompt is linked', await until(`/No prompt linked/.test((document.querySelector('${R} [data-ana-pane="weekly"]')||{}).textContent||'')`, 12000));
    await sleep(350); await shot(tag + '-unlinked');
    ok('...its settings button is at the top right of the card, not the page', await js(`return (g=>{ if(!g)return false; var k=g.closest('.ana-sec'), p=g.closest('[data-ana-pane]'); if(!k||k!==p.querySelector('.ana-sec')||document.querySelector('${R} .ana-head [data-ana-gear]'))return false;
      var a=g.getBoundingClientRect(), b=k.getBoundingClientRect(); return b.right-a.right<26&&b.right>a.right&&a.top-b.top<40; })(document.querySelector('${R} [data-ana-gear="weekly"]'));`));
    await js(`document.querySelector('${R} [data-ana-gear]').click(); 1`); await until(`document.querySelector('${R} [data-pick="p-week"]')`);
    await js(`document.querySelector('${R} [data-pick="p-week"]').click(); document.querySelector('${R} [data-anp-edit]').click(); 1`);
    ok('Edit in Launch opens that prompt in the editor', await until(`document.querySelector('${R} .ana-prompts.is-editing')`, 8000) && await until(`__fakeFs.docs['dashboards/tradeboard_analysis'].cfg.links.weekly==='p-week'`, 4000), await cfgNow());
    await sleep(600); await js(`window.dispatchEvent(new Event('tb-prompts-done')); 1`); await sleep(400);
    await js(`window.__sent=[]; var e=document.querySelector('${R} [data-prompt-id="p-fed"]'); e.click(); document.querySelector('${R} [data-prompt-id="p-fed"]').click(); 1`);
    ok('a double tap still sends that prompt at once', await until(`(window.__sent||[]).length===1&&/Fed say/.test(JSON.stringify(window.__sent[0]))`, 5000), await js(`return JSON.stringify(window.__sent);`));
    await openLink('daily'); await until(`document.querySelector('${R} [data-pick=""]')`);
    await js(`document.querySelector('${R} [data-pick=""]').click(); document.querySelector('${R} [data-anp-done]').click(); 1`); await sleep(250);
    await js(`window.tbAnalysis.show('launch'); 1`); await sleep(400);
    await js(`window.__sent=[]; document.querySelector('${R} .ana-launch').click(); 1`); await sleep(300);
    ok('Launch Analysis sends the selected prompt, a one-off here (2027-01-01)', await until(`(window.__sent||[]).length===1&&window.__sent[0].kind==='launch'&&/Fed say/.test(window.__sent[0].prompt)`, 5000), await js(`return JSON.stringify(window.__sent);`));
    await sleep(500); await js(`window.__sent=[]; document.querySelector('${R} [data-prompt-id="p-week"]').click(); 1`); await sleep(200); await js(`document.querySelector('${R} .ana-launch').click(); 1`);
    ok('...the weekly prompt selected: it runs as Next Week, never the Daily Report', await until(`(window.__sent||[]).length===1&&window.__sent[0].kind==='weekly'&&/tier list/.test(window.__sent[0].prompt)&&window.__sent[0].title==='Next week’s catalysts'`, 5000), await js(`return JSON.stringify(window.__sent);`));
    await openLink('daily'); await until(`document.querySelector('${R} [data-pick="p-daily"]')`);
    await js(`document.querySelector('${R} [data-pick="p-daily"]').click(); document.querySelector('${R} [data-anp-done]').click(); 1`); await sleep(1200);
    // The same settings on a reload are not sent again.
    await js(`localStorage.setItem('td6_analysis_cfg', JSON.stringify(__fakeFs.docs['dashboards/tradeboard_analysis'].cfg)); window.__keep=JSON.stringify(__fakeFs.docs['dashboards/tradeboard_analysis'].cfg); sessionStorage.setItem('keepcfg', window.__keep); 1`);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    await until("window.tbAnalysis && window.__fakeFs && document.querySelector('.tb-navtab,[data-bnav]')", 25000);
    await js(`__fakeFs.remote('dashboards/tradeboard_analysis', {cfg:JSON.parse(sessionStorage.getItem('keepcfg'))}); 1`); await sleep(3000);
    ok('a reload sends no settings again', await js(`return (window.__cfgPosts||[]).filter(b=>'off' in b).length;`) === 0, await js(`return JSON.stringify(window.__cfgPosts);`));
    await js(`localStorage.removeItem('tb_pushed'); 1`);
  }
  const real = errs.filter((e) => !/firebase|gstatic|googleapis|Failed to fetch|NetworkError|recaptcha|App ?Check|finnhub|workers\.dev/i.test(e));
  ok('no page errors', !real.length, real.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed   shots: ${SHOTS}`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

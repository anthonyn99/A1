// TradeHub ▸ catalyst debriefs (Batch 17, A1-Priv docs/TradeHub/analysis-refine.md), in the real page against the fake
// Firestore and an Orca kept in the test, at PC, tablet and phone size:
//   ▶ starts a debrief in Orca (never a MAGI tab), turns into a ring while it runs, then Show debrief stands beside ▶;
//   Show opens the popup in place; the picker groups by day, one entry per card: a debrief made again replaces the old one;
//   Analysis ▸ Catalysts shows the newest under the cards; the gear holds the settings; #debrief=<tag> opens the popup;
//   nothing is asked of Orca while nothing happens, and a reload writes nothing.
//
// Run: CDP_PORT=9363 node tests/live/tradehub-debrief.live.js   (ONLY=pc for one size; wide only when asked)
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const SHOTS = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'tradehub-debrief-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const ny = (off) => new Date(Date.now() + off * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const TODAY = ny(0), YDAY = ny(-1);
const EVENTS = [
  { id: 'a1', kind: 'macro', category: 'inflation', name: 'November CPI Report', date: TODAY, time: '03:30', importance: 'high' },
  { id: 'a2', kind: 'macro', category: 'jobs', name: 'Initial Jobless Claims', date: TODAY, time: '03:30', importance: 'medium' },
  { id: 'a3', kind: 'macro', category: 'housing', name: 'Existing Home Sales', date: TODAY, time: '04:30', importance: 'medium' },
  { id: 'a4', kind: 'macro', category: 'growth', name: 'Q3 GDP (Third Estimate)', date: TODAY, time: '23:59', importance: 'high' },
  { id: 'b1', kind: 'macro', category: 'fed', name: 'FOMC Minutes', date: ny(3), time: '14:00', importance: 'high' },
  { id: 'c1', kind: 'macro', category: 'jobs', name: 'Weekly Claims Later', date: ny(10), time: '08:30', importance: 'low' },
  { id: 'c2', kind: 'macro', category: 'jobs', name: 'Weekly Claims Last', date: ny(17), time: '08:30', importance: 'low' },
];
const DIGEST = {
  headline: 'November CPI came in cooler than expected at 2.7% y/y, and stocks rallied while yields fell.', verdict: 'Cooler than expected', tone: 'bull', confidence: 'high',
  figures: [
    { release: 'November CPI', label: 'Headline CPI y/y', actual: '2.7%', expected: '2.9%', prior: '3.0%', signal: 'bull', note: 'Lowest since March' },
    { release: 'November CPI', label: 'Core CPI y/y', actual: '3.0%', expected: '3.1%', prior: '3.1%', signal: 'bull', note: '' },
    { release: 'November CPI', label: 'Core CPI m/m', actual: '0.2%', expected: '0.2%', prior: '0.3%', signal: 'neutral', note: 'Shelter up 0.2%' },
    { release: 'Jobless claims', label: 'Initial claims', actual: '218K', expected: '224K', prior: '231K (revised from 229K)', signal: 'bull', note: '' },
    { release: 'Jobless claims', label: 'Continuing claims', actual: '', expected: '1.94M', prior: '1.95M', signal: 'neutral', note: 'Not published yet' }],
  reaction: [{ label: 'S&P 500', move: '+0.9%', dir: 'up', note: 'Futures, first hour' }, { label: 'Nasdaq', move: '+1.2%', dir: 'up', note: '' }, { label: '2-year yield', move: '-6 bps to 3.42%', dir: 'down', note: '' }, { label: 'Dollar', move: '-0.3%', dir: 'down', note: '' }],
  meaning: [{ title: 'Fed path', detail: 'January cut odds rose to 41% from 28% as core goods prices eased for a third month.', stance: 'bull' }, { title: 'Rates', detail: 'The front end led the rally, so the curve steepened.', stance: 'bull' }, { title: 'Risk', detail: 'One cool month does not settle shelter.', stance: 'neutral' }],
  next: [{ when: 'Tuesday, 8:30 AM', event: 'Q3 GDP, third estimate', why: 'Confirms whether demand is holding' }, { when: 'Dec 30, 2:00 PM', event: 'FOMC minutes', why: 'How split the committee is' }],
  levels: [{ label: 'S&P 500', value: '6,880' }, { label: '10-year yield', value: '4.05%' }],
  takeaway: 'Buyers have the edge while the 10-year holds under 4.10%; fade strength only if that breaks.',
};
const LONG = '# Debrief\n\n' + 'The release came out and the market moved on it. '.repeat(20);
// Orca, in the page: a list that outlives a reload (sessionStorage), runs that finish when the test says so.
const STUB = `(() => {
  const real = window.fetch, J = (x, s = 200) => Promise.resolve(new Response(JSON.stringify(x), { status: s }));
  window.__net = []; window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; };
  const load = () => JSON.parse(sessionStorage.getItem('__runs') || '[]'), save = (r) => sessionStorage.setItem('__runs', JSON.stringify(r));
  const U = ['chatgpt', 'gemini'].map((id) => ({ id, name: id === 'gemini' ? 'Gemini' : 'ChatGPT', state: 'working' }));
  const row = ({ q, run, answers, synthesis, ...r }) => r;
  const whole = (r) => ({ ...row(r), units: U.map((u) => ({ ...u, state: r.status === 'running' ? 'working' : 'answered' })), run: { id: r.id, question: r.q, created_at: r.created_at, ended_at: r.ended_at, total_ms: 183000 },
    answers: r.status === 'complete' ? U.map((u) => ({ provider_id: u.id, display_name: u.name, ok: true, answer_text: ${JSON.stringify(LONG)} })) : [], synthesis: r.status === 'complete' ? { chairman_provider: 'chatgpt', verdict_text: ${JSON.stringify(LONG)} } : null });
  window.__orca = { load, save, end(id, status) { save(load().map((r) => r.id === id ? { ...r, status: status || 'complete', ended_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...(status === 'failed' ? { error: 'Every unit was signed out.' } : {}) } : r)); } };
  window.fetch = function (url, opts) {
    const at = new URL(String((url && url.url) || url), location.href), m = (opts && opts.method) || 'GET';
    if (at.origin !== location.origin) window.__net.push(m + ' ' + at.host + at.pathname + at.search);
    if (/\\/v1\\/deliberations\\/units/.test(at.pathname)) return J({ units: [] });
    if (/\\/v1\\/deliberations$/.test(at.pathname)) {
      if (m === 'POST') { const b = JSON.parse(opts.body), runs = load(); (window.__sent = window.__sent || []).push(b);
        const t = new Date().toISOString(), r = { id: 'dl_' + Math.random().toString(36).slice(2, 10), kind: b.kind, title: b.title, tag: b.tag, status: 'running', phase: 'units', created_at: t, updated_at: t, q: b.prompt };
        save([r, ...runs]); return J(whole(r)); }
      const k = at.searchParams.get('kind'); return J({ deliberations: load().filter((r) => !k || r.kind === k).map(row) });
    }
    const one = /\\/v1\\/deliberations\\/([^/]+)$/.exec(at.pathname);
    if (one) { const r = load().find((x) => x.id === one[1]); return r ? J(whole(r)) : J({ error: { message: 'not found' } }, 404); }
    if (/tradehub\\/report$/.test(at.pathname)) return J({ ok: true, digest: ${JSON.stringify(DIGEST)}, model: 'stub', builtAt: Date.now() });
    if (/debrief\\/plan$/.test(at.pathname)) { if (m === 'POST') (window.__plans = window.__plans || []).push(JSON.parse(opts.body)); return J({ ok: true }); }
    if (/analysis-config|daily-reminder|watchlist$/.test(at.pathname)) return J({ ok: true });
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
  const key = (k) => c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: { Escape: 27 }[k] || 0 });
  const nav = (id) => js(`var t=document.querySelector('.tb-navtab[data-navid="${id}"]'); if(t&&t.offsetParent)t.click(); else window.dispatchEvent(new CustomEvent('tb-nav',{detail:{page:'${id}'}})); 1`);
  const open = async (page, hash = '') => {
    await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(250);
    await js(`localStorage.setItem('tb_last_page','${page}'); localStorage.setItem('tb_ana_sub','catalysts');
      var d=JSON.parse(sessionStorage.getItem('__fakefs_docs')||'{}'); d['dashboards/market_calendar']={events:${JSON.stringify(EVENTS)}, generatedAt: Date.now()}; sessionStorage.setItem('__fakefs_docs',JSON.stringify(d)); 1`);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' + hash });
    if (!(await until("window.tbAnalysis && window.__fakeFs && document.querySelector('.tb-navtab,[data-bnav]')", 25000))) return false;
    if (hash) return true; await sleep(300); await nav(page);
    return until(`document.querySelector('${R} .cat-play')`, 12000);
  };
  // The card that holds this release.
  const card = (name) => `[...document.querySelectorAll('${R} .cat-card')].find(x=>x.offsetParent&&x.textContent.includes(${JSON.stringify(name)}))`;
  const inside = (sel) => js(`var b=document.querySelector('${sel}').getBoundingClientRect(); return b.left>=0&&b.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1;`);
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });

  for (const [w, h, tag] of [[1440, 900, 'pc'], [880, 1180, 'tablet'], [390, 844, 'phone'], [2560, 1300, 'wide']].filter((x) => (process.env.ONLY ? x[2] === process.env.ONLY : x[2] !== 'wide'))) {
    console.log('\n' + tag);
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
    await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(300);
    const old = new Date(Date.now() - 20 * 3600e3).toISOString();
    await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); localStorage.setItem('tradehub.orcaKey','orca_sk_'+'a'.repeat(40));
      sessionStorage.setItem('__runs', JSON.stringify([{id:'dl_old',kind:'debrief',title:'NVDA, MU earnings',tag:'${YDAY}_abcdef.ghijkl',status:'complete',created_at:'${old}',updated_at:'${old}',ended_at:'${old}',q:'Debrief NVDA and MU'},
        // Today's reports are in, so nothing is looked for but debriefs.
        ...['daily','movers','weekly'].map(k=>({id:'dl_'+k,kind:k,title:k,tag:'${TODAY}',status:'complete',created_at:new Date().toISOString(),updated_at:new Date().toISOString(),ended_at:new Date().toISOString(),q:k}))])); 1`);
    if (!(await open('catalysts'))) { await shot(tag + '-failed'); ok('Catalysts opened with a ▶', false, errs.join(' | ') + await js(`return document.querySelector('${R}').innerText.slice(0,400)+' D:'+!!(window.A1Debrief&&A1Debrief.cardRuns)+' now '+new Date();`)); continue; }
    // Tony 2026-12-18: each week on its own card, apart from the next, no card behind them all and no rule beside the heading.
    ok('each week is its own card with a gap between, nothing behind them, no line beside the heading', await js(`var l=document.querySelector('${R} .cat-weeks'), w=[...l.querySelectorAll('.cat-wkbox')], s=getComputedStyle(l);
      return w.length>=3 && s.backgroundColor==='rgba(0, 0, 0, 0)' && parseFloat(s.borderTopWidth)===0 && parseFloat(s.paddingLeft)===0 && w.every((e,i)=>{ var c=getComputedStyle(e), r=e.getBoundingClientRect();
        return parseFloat(c.borderTopWidth)===1 && c.backgroundColor!=='rgba(0, 0, 0, 0)' && parseFloat(c.borderTopLeftRadius)>=8 && (!i || r.top-w[i-1].getBoundingClientRect().bottom>=12) && /none|normal/.test(getComputedStyle(e.querySelector('.cat-wk-l'),'::after').content); });`),
    await js(`return [...document.querySelectorAll('${R} .cat-wkbox')].map(e=>getComputedStyle(e).backgroundColor+' '+e.getBoundingClientRect().top).join(' | ');`));
    await sleep(700); await shot(tag + '-weeks');
    ok('▶ stands on every card that is out, and on none that is not', await js(`return document.querySelectorAll('${R} .cat-play').length;`) === 2 && await js(`return !(${card('Q3 GDP')}).querySelector('.cat-play');`));
    await sleep(300);
    const head = await js(`return [...document.querySelectorAll('${R} .cat-page .tbx-actions>*')].map(b=>(b.getAttribute('aria-label')||b.textContent)).join('|');`);
    ok('the header has Debrief and a settings gear beside it', /^Debrief\S*\|Debrief settings\|/.test(head), head);
    await shot(tag + '-cards');

    // ── ▶, the ring, Show ──
    await js(`(${card('November CPI')}).querySelector('.cat-play').click(); 1`);
    ok('▶ turns into a ring at once', await until(`(${card('November CPI')}).querySelector('.cat-play.is-busy .tb-ico-r.is-spin')`, 1500));
    ok('...one run goes to Orca, both releases in it, and no tab opens', await until(`(window.__sent||[]).length===1`) && await js(`var s=window.__sent[0]; return s.kind==='debrief'&&s.join===true&&/CPI Report/.test(s.prompt)&&/Jobless/.test(s.prompt)&&s.units.length>0&&window.__opened.length===0;`), await js(`return JSON.stringify(window.__sent)+JSON.stringify(window.__opened);`));
    ok('...its tag names the day and both releases', await js(`return /^${TODAY}_[a-z0-9]{6}\\.[a-z0-9]{6}$/.test(window.__sent[0].tag) && window.__sent[0].tag===A1Debrief.tag(${JSON.stringify(EVENTS.slice(0, 2))});`), await js('return window.__sent[0].tag;'));
    await sleep(500); await shot(tag + '-running');
    await js(`(${card('November CPI')}).querySelector('.cat-play').click(); 1`);
    ok('pressing the ring shows its progress, and starts nothing', await until(`document.querySelector('${R} .cdb-pop [data-orca-run]')`) && await js('return window.__sent.length;') === 1);
    ok('...without passing yesterday\'s debrief off as it', await js(`return /on its way/.test(document.querySelector('${R} .cdb-pop').textContent) && !document.querySelector('${R} .cdb-pick');`));
    await sleep(350); await shot(tag + '-pending');
    await js(`__orca.end(__orca.load()[0].id); window.tbAnalysis.feed.orca.look({force:true}); 1`);
    ok('the popup fills in by itself when Orca is done', await until(`document.querySelector('${R} .cdb-pop .rpd .rpd-verdict')`, 10000));
    ok('...each release has its own scorecard, above, below or in line', await js(`return [...document.querySelectorAll('${R} .rpd-card')].map(x=>x.querySelector('h4').textContent+':'+[...x.querySelectorAll('em')].map(e=>e.textContent).join(',')).join('|');`) === 'November CPI:Below,Below,In line|Jobless claims:Below', await js(`return document.querySelector('${R} .rpd-cards').textContent;`));
    ok('...when it was built is written out', await js(`return /^Built \\w+, \\w+ \\d+, \\d+:\\d\\d [AP]M/.test(document.querySelector('${R} .cdb-built').textContent);`), await js(`return document.querySelector('${R} .cdb-built').textContent;`));
    ok('...inside the screen, nothing cut sideways', await inside(`${R} .cdb-pop`) && await js(`var p=document.querySelector('${R} .cdb-pop'); return p.scrollWidth<=p.clientWidth+1 && [...p.querySelectorAll('.rpd *')].every(e=>e.getBoundingClientRect().right<=p.getBoundingClientRect().right+1);`));
    await sleep(600); await shot(tag + '-popup');
    ok('...the window itself never scrolls: the card does', await js(`var o=document.querySelector('${R} .cdb-overlay'); return o.scrollHeight<=o.clientHeight+1 && document.querySelector('${R} .cdb-pop').getBoundingClientRect().bottom<=innerHeight+1;`));
    await js(`var p=document.querySelector('${R} .cdb-body'), q=document.querySelector('${R} .cdb-pop'); p.scrollTop=1e5; q.scrollTop=1e5; 1`); await sleep(250); await shot(tag + '-popup-end');
    const opts = () => js(`return [...document.querySelectorAll('${R} .cdb-pick optgroup')].map(g=>g.label+'>'+[...g.children].map(o=>o.textContent).join(',')).join('|');`);
    const list = await opts();
    ok('the picker has a heading per day, newest first', /^Today · \w+.*>November CPI Report, Initial Jobless Claims\|\w+, .*>NVDA, MU earnings$/.test(list), list);

    // ── Again: it replaces ──
    await js(`document.querySelector('${R} .cdb-again').click(); 1`);
    ok('Debrief again runs the same card', await until(`(window.__sent||[]).length===2`) && await js('return window.__sent[1].tag===window.__sent[0].tag;'));
    ok('...the last one stays readable meanwhile', await js(`return !!document.querySelector('${R} .cdb-pop .rpd') && document.querySelector('${R} .cdb-again').disabled;`));
    await js(`window.__first=document.querySelector('${R} .cdb-pick').value; __orca.end(__orca.load()[0].id); window.tbAnalysis.feed.orca.look({force:true}); 1`);
    ok('...and is replaced: one entry for the card, showing the new one', await until(`document.querySelector('${R} .cdb-pick').value!==window.__first && !document.querySelector('${R} .cdb-again').disabled`, 10000) && await opts() === list, await opts());
    await js(`var s=document.querySelector('${R} .cdb-pick'); s.value='dl_old'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
    ok('picking another day\'s debrief reads it', await until(`document.querySelector('${R} .cdb-pick').value==='dl_old' && document.querySelector('${R} .cdb-pop .rpd')`));
    await key('Escape');
    ok('Escape closes the popup', await until(`!document.querySelector('${R} .cdb-pop')`, 2000));
    ok('the card has Show debrief beside ▶', await js(`return (${card('November CPI')}).querySelector('.cat-foot').textContent==='Show debrief' && !!(${card('November CPI')}).querySelector('.cat-foot .cat-play:not(.is-busy)');`));
    await sleep(300); await shot(tag + '-ready');
    ok('...both easy to press', await js(`var m=${w < 1100 ? 34 : 22}; return [...(${card('November CPI')}).querySelectorAll('.cat-foot button')].every(b=>{var r=b.getBoundingClientRect(); return r.height>=m&&r.width>=m;});`));
    ok('...the card keeps its words inside', await js(`var k=${card('November CPI')}; return k.scrollWidth<=k.clientWidth+1;`));
    await js(`(${card('November CPI')}).querySelector('.cat-show').click(); 1`);
    ok('Show opens that card\'s debrief', await until(`document.querySelector('${R} .cdb-pick') && document.querySelector('${R} .cdb-pick').value!=='dl_old'`));
    await js(`document.querySelector('${R} .cdb-pop .tb-x-close').click(); 1`); await sleep(200);

    // ── A failure says why ──
    await js(`(${card('Existing Home')}).querySelector('.cat-play').click(); 1`); await until(`window.__sent.length===3`);
    await js(`__orca.end(__orca.load()[0].id,'failed'); window.tbAnalysis.feed.orca.look({force:true}); 1`);
    ok('a failed debrief says why and offers another try', await until(`(${card('Existing Home')}).querySelector('.cat-play.is-failed')`) && await js(`return /signed out/.test((${card('Existing Home')}).querySelector('.cat-play').title);`));

    // ── The settings ──
    await js(`document.querySelector('${R} .cat-dgear').click(); 1`);
    ok('the gear opens Debrief settings', await until(`document.querySelector('${R} .dbf-modal')`)); await sleep(400); await shot(tag + '-settings');
    ok('...Tony answers in Orca, Veda in MAGI, with the real times', await js(`var t=document.querySelector('${R} .dbf-modal').textContent; return /Tony · Orca/.test(t)&&/Veda · MAGI/.test(t)&&!/Debrief in MAGI/.test(t);`));
    await js(`document.querySelector('${R} .dbf-auto input').click(); 1`);
    ok('...the automatic switch is saved beside Veda\'s own choices', await until(`(d=>d&&d.tony.auto===false&&d.tony.engine==='orca'&&d.veda.engine==='magi'&&d.veda.units.length)(__fakeFs.docs['dashboards/catalyst_debrief'])`, 4000), await js(`return JSON.stringify(__fakeFs.docs['dashboards/catalyst_debrief']);`));
    const plans = async () => JSON.parse(await js('return JSON.stringify((window.__plans||[]).map(p=>p.items.map(i=>[i.title,i.dueAt,i.units.length])));'));
    ok('...and Orca is told there is nothing to run by itself', await until(`(window.__plans||[]).some(p=>p.items.length===0)`, 12000), JSON.stringify(await plans()));
    await js(`document.querySelector('${R} .dbf-auto input').click(); 1`); await until(`__fakeFs.docs['dashboards/catalyst_debrief'].tony.auto===true`, 4000);
    ok('...switched back on, the plan is sent again: every Med and High card, 30 minutes after it', await until(`(window.__plans||[]).length && window.__plans[window.__plans.length-1].items.length===4`, 12000), JSON.stringify(await plans()));
    { const p = (await plans()).pop() || []; const cpi = p.find((x) => /November CPI Report, Initial Jobless Claims/.test(x[0]));
      ok('...the grouped card once, at 4:00 AM ET for a 3:30 release', cpi && new Date(cpi[1]).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) === '4:00 AM', JSON.stringify(p)); }
    await key('Escape'); await sleep(250);

    // ── Analysis ▸ Catalysts ──
    await nav('analysis'); await js(`window.tbAnalysis.show('catalysts'); 1`);
    ok('Analysis ▸ Catalysts shows the newest debrief under the cards', await until(`document.querySelector('${R} [data-ana-pane="catalysts"] .cdb .rpd-verdict')`, 10000) && await js(`var p=document.querySelector('${R} [data-ana-pane="catalysts"]'); return p.querySelector('.dbr-cats').getBoundingClientRect().bottom<p.querySelector('.cdb').getBoundingClientRect().top;`));
    await sleep(700); await shot(tag + '-analysis');
    ok('...inside the screen', await inside(`${R} [data-ana-pane="catalysts"]`));
    if (w >= 700) {
      const b = JSON.parse(await js(`var p=document.querySelector('${R} [data-ana-pane="catalysts"]'), k=p.querySelector('.ana-rep'); p.scrollTop=30;
        return new Promise(ok=>setTimeout(()=>{ var r=k.getBoundingClientRect(), t=[...document.querySelectorAll('.vc-rail.on .vc-thumb')].map(e=>e.getBoundingClientRect()).filter(x=>x.height>20&&Math.abs(x.x-r.right)<60);
          ok(JSON.stringify({right:r.right,thumb:t.map(x=>[x.x,x.right]),head:document.querySelector('${R} .ana-head').getBoundingClientRect().right,w:innerWidth,page:document.documentElement.scrollWidth})); p.scrollTop=0; },350));`));
      ok('...its scrollbar runs beside the cards, on the page, never over them', b.thumb.length > 0 && b.thumb.every((x) => x[0] >= b.right && x[1] <= b.w) && Math.abs(b.right - b.head) < 1.5 && b.page <= b.w, JSON.stringify(b));
    }
    ok('...its settings button is at the top right of the first card, not the page', await js(`return (g=>{ if(!g)return false; var k=g.closest('.ana-sec'), p=g.closest('[data-ana-pane]'); if(!k||k!==p.querySelector('.ana-sec')||document.querySelector('${R} .ana-head [data-ana-gear]'))return false;
      var a=g.getBoundingClientRect(), b=k.getBoundingClientRect(); return b.right-a.right<26&&b.right>a.right&&a.top-b.top<40; })(document.querySelector('${R} [data-ana-gear="catalysts"]'));`));
    await js(`document.querySelector('${R} [data-ana-gear="catalysts"]').click(); 1`);
    ok('...its gear opens the same Debrief settings', await until(`/Debrief settings/.test((document.querySelector('${R} .dbf-modal')||{}).textContent||'')`)); await sleep(400); await shot(tag + '-analysis-settings');
    await key('Escape'); await sleep(250);
    ok('...and closes back to the sub-tab', await js(`return !document.querySelector('${R} .dbf-modal') && !!document.querySelector('${R} [data-ana-pane="catalysts"]');`));
    await js(`document.querySelector('${R} [data-ana-pane="catalysts"] .cat-show').click(); 1`); await sleep(900);
    ok('...Show there scrolls to it, no popup', await js(`return !document.querySelector('${R} .cdb-pop') && document.querySelector('${R} .ana-cats-rep .cdb').getBoundingClientRect().top<innerHeight*.6;`));
    await shot(tag + '-analysis-debrief');

    // ── The link TaskHub uses ──
    const want = await js('return window.__sent[0].tag;');
    await open('portfolio', '#debrief=' + want);
    ok('#debrief=<tag> opens Catalysts and its popup', await until(`document.querySelector('${R} .cdb-pop .rpd')`, 12000), await js('return location.hash;'));
    ok('...and the address is clean again', await js(`return location.hash==='';`));
    await js(`document.querySelector('${R} .cdb-pop .tb-x-close').click(); location.hash='#debrief=dl_none'; 1`);
    ok('...also in a page already open; one it does not know shows the newest', await until(`document.querySelector('${R} .cdb-pop .rpd')`, 6000));
    await key('Escape'); await sleep(200);

    if (tag === 'pc') {
      // ── Memory ── (rulebook 22): opened and closed over and over, nothing stays behind.
      const turns = async (n) => { for (let i = 0; i < n; i++) {
        await js(`document.querySelector('${R} .cat-dbtn').click(); 1`); await until(`document.querySelector('${R} .cdb-pop .rpd')`, 3000); await js(`document.querySelector('${R} .cdb-pop .tb-x-close').click(); 1`); await sleep(60);
        await js(`document.querySelector('${R} .cat-dgear').click(); 1`); await until(`document.querySelector('${R} .dbf-modal')`, 3000); await key('Escape'); await sleep(60); } };
      const count = async () => { await sleep(1200); await c.send('HeapProfiler.collectGarbage'); await c.send('HeapProfiler.collectGarbage'); const m = Object.fromEntries((await c.send('Performance.getMetrics')).result.metrics.map((x) => [x.name, x.value])); return { nodes: m.Nodes, listeners: m.JSEventListeners, heap: Math.round(m.JSHeapUsedSize / 1e5) / 10 }; };
      await c.send('Performance.enable'); await turns(6); const m1 = await count(); await turns(20); const m2 = await count();
      ok('opening and closing the popups 20 times leaves nothing behind', m2.nodes - m1.nodes < 400 && m2.listeners - m1.listeners < 20 && m2.heap - m1.heap < 4, JSON.stringify([m1, m2]));

      // ── Usage ──
      await sleep(3000); await js('window.__net=[]; 1'); await sleep(20000);
      const idle = await js(`return JSON.stringify(window.__net.filter(x=>/orca|personal-ai|quant-api/.test(x)));`);
      ok('a page left alone asks Orca for nothing', idle === '[]', idle);
      await open('catalysts', ''); await sleep(12000);
      const sent = await js(`return JSON.stringify(window.__net.filter(x=>/^(POST|PUT|DELETE) /.test(x)&&!/quant-api[^/]*\\/(watchlist|alerts\\/catalysts)$/.test(x)));`);   // the page's own once-a-visit list and calendar
      ok('a reload writes nothing: no plan, no settings, no run', sent === '[]', sent);
    }
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n  screenshots: ${SHOTS}\n\n  ${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

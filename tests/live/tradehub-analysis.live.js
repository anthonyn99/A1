// TradeHub ▸ Analysis (2026-12-11 overhaul): the Debrief is no longer a popup; its tabs are Analysis'
// sub-tabs after Launch, in the real page against the fake Firestore. Checks: the pink new-info dot on
// the Analysis nav and on each sub-tab with something new, cleared by opening it; each report sub-tab
// draws its dashboard (personal-ai /tradehub/report, stubbed here) with the original responses folded
// under it (the full report in a dropdown, each unit's answer, MAGI's Brief / Text switch); a failed
// dashboard says so and keeps the report; the pinned header dates per sub-tab; Control has no prompts
// (they live in Launch); window.tbAnalysis.show opens a sub-tab; nothing scrolls the page sideways.
// The reports run in Orca (2026-12-15), stubbed here: Launch starts one and opens nothing, the indicator shows on
// Launch and on the report it becomes (units, verdict, stalled, Stop asks first), several go at once, a failed run
// says why and runs again, the PC off or the key missing is said plainly, and nothing is asked of Orca while nothing
// runs. Every report comes from Orca (MAGI's old reports are no longer read, 2026-12-23).
// Desktop, tablet and phone. Replaces tradehub-debrief.live.js (the popup it tested is gone).
//
// Run: node tests/live/tradehub-analysis.live.js
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const SHOTS = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'tradehub-analysis-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

const VERDICT = [
  'ANSWER',
  'Stocks rose as softer CPI revived December cut bets. The Nasdaq led and breadth was strong.',
  '',
  '### What moved the market',
  '- **CPI:** core rose 0.2% m/m, under the 0.3% expected',
  '- **Yields:** the 10-year fell 9 bp to 4.31%',
  '- **Breadth:** 80% of S&P members finished higher',
  '',
  '### Biggest movers',
  '1. **NVDA** +3.1% on data-center orders',
  '2. **TSLA** -2.4% after a delivery cut',
  '',
  '### Risks',
  '- A hot PPI tomorrow at 8:30 ET',
  '- Fed speakers pushing back on a December cut',
  '',
  'CONFIDENCE',
  'HIGH — the data and the tape agree.',
].join('\n');
const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const run = (id, h) => ({
  run: { id, created_at: at(h), ended_at: at(h - 0.02), total_ms: 84000 },
  synthesis: { verdict_text: VERDICT, chairman_provider: 'claude', model: 'claude-opus' },
  answers: [
    { provider_id: 'claude', display_name: 'Claude', ok: true, answer_text: '### Movers\n- **NVDA:** up 3%\n- **AMD:** up 2%\n\nCONFIDENCE\nMEDIUM — early read.' },
    { provider_id: 'chatgpt', display_name: 'ChatGPT', ok: true, answer_text: 'Markets were up.\n\n### Why\n1. CPI\n2. Yields' },
    { provider_id: 'gemini', display_name: 'Gemini', ok: false, error_detail: 'Timed out.' },
  ],
});
const MOVERS = run('movers-1', 3), WEEKLY = run('weekly-1', 5), DAILY = run('daily-1', 4);
const PROMPT = { id: 'daily-test', name: 'Daily Macro Report', text: 'Test prompt for the daily macro report' };
const AUTOS = [{ id: 'm-test', name: 'Today’s market movers', text: 'What moved the market?' }, { id: 'w-test', name: 'Next week’s catalysts', text: 'Weekly catalysts' }];
const QUICK = { id: 'quick-test', name: 'Fed check', text: 'What did the Fed say today?' };
// What every device has saved from before: MAGI and its units. They go on to Orca as they are.
const CFG = { aiSite: 'magi', magiUnits: ['chatgpt', 'gemini', 'grok'], magiMigrated: 1, analysisPromptId: PROMPT.id };
// Orca's side of a finished run: MAGI's shape, with its own head.
const orcaRun = (kind, m, h, extra = {}) => ({ ...m, id: 'dlb_' + m.run.id, kind, title: '', tag: '', status: 'complete', created_at: m.run.created_at,
  updated_at: m.run.ended_at, ended_at: m.run.ended_at, question: '', units: [], run: { ...m.run, id: 'dlb_' + m.run.id }, ...extra });
// The organizer: movers gets a dashboard (one tile whose change only repeats its value), the rest fail.
const DIGEST = {
  tone: 'bull', session: 'Regular session', headline: 'Softer CPI lifted every index.',
  indices: [{ label: 'S&P 500', value: '+1.2%', change: '+1.2%' }, { label: 'Nasdaq', value: '18,402', change: '+1.6%' }],
  drivers: [{ title: 'CPI', text: 'Core under forecast', dir: 'up' }], stocks: [], leading: ['Semis'], lagging: [], takeaway: 'PPI is next.',
};
const STUB = `(() => {
  const real = window.fetch;
  window.__digestCalls = [];
  // Orca: runs live in sessionStorage, so a reload finds them. window.__orca drives it.
  const O = window.__orca = { calls: [], get d() { return JSON.parse(sessionStorage.getItem('__orca') || '{"runs":[],"mode":""}'); }, set d(v) { sessionStorage.setItem('__orca', JSON.stringify(v)); },
    edit(f) { const d = O.d; f(d); O.d = d; } };
  const NAMES = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', deepseek: 'DeepSeek', perplexity: 'Perplexity', grok: 'Grok', 'claude-pro': 'Claude Paid' };
  const J = (x, status = 200) => Promise.resolve(new Response(JSON.stringify(x), { status }));
  const fail = (status, kind, message) => J({ error: { kind, message } }, status);
  const orca = (u, opts) => {
    const m = (opts && opts.method) || 'GET', p = u.pathname.split('/deliberations')[1], d = O.d, t = new Date().toISOString();
    O.calls.push(m + ' ' + p + u.search);
    if (d.mode === 'bad') return fail(401, 'unauthorized', 'no');
    if (p === '/units') return J({ units: Object.keys(NAMES).map((id) => ({ id, name: NAMES[id], ready: id !== 'grok', reason: id === 'grok' ? 'signed out' : '' })) });
    if (m === 'POST' && !p) {
      if (d.mode === 'offline') return fail(503, 'pc_offline', 'off');
      const b = JSON.parse(opts.body), same = d.runs.find((r) => r.client_id === b.client_id || (b.join && r.kind === b.kind && r.status === 'running'));
      if (same) return J(same, 202);
      const r = { id: 'dlb_new' + d.runs.length, client_id: b.client_id, kind: b.kind, title: b.title, tag: b.tag, status: 'running', phase: 'answers', created_at: t, updated_at: t, question: b.prompt, units: b.units.map((id) => ({ id, name: NAMES[id], state: 'working' })), run: { question: b.prompt } };
      O.edit((x) => x.runs.unshift(r)); return J(r, 202);
    }
    const id = p.split('/')[1], r = d.runs.find((x) => x.id === id);
    if (!id) { const k = u.searchParams.get('kind'); return J({ deliberations: d.runs.filter((x) => !k || x.kind === k).map(({ answers, synthesis, ...x }) => x) }); }
    if (!r) return fail(404, 'not_found', 'gone');
    if (p.endsWith('/stop')) { O.edit((x) => { const y = x.runs.find((z) => z.id === id); y.status = 'stopped'; y.ended_at = t; }); return J({ ok: true }); }
    return J(r);
  };
  window.__opened = []; const open0 = window.open; window.open = function (u) { window.__opened.push(String(u)); return open0 ? null : null; };
  window.fetch = function (url, opts) {
    const at = new URL(String((url && url.url) || url), location.href);
    if (/\\/v1\\/deliberations/.test(at.pathname)) return orca(at, opts);
    if (!String(url).includes('/tradehub/report')) return real.apply(this, arguments);
    const body = JSON.parse(opts.body); window.__digestCalls.push(body.kind);
    if (body.kind === 'movers') return Promise.resolve(new Response(JSON.stringify({ ok: true, digest: ${JSON.stringify(DIGEST)}, model: 'gemini' }), { status: 200 }));
    // 422, not 503: a 5xx is asked once more 45 seconds later before the card gives up (report-digest.js, covered by
    // A1-Priv tests/report-digest.test.js), and this checks only what the card says when it does.
    return Promise.resolve(new Response(JSON.stringify({ error: 'organizer down' }), { status: 422 }));
  };
})();`;

(async () => {
  const c = await connect({ mock: firebaseMock() });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 10000) / 250; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(250); } return false; };
  const size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  const shot = async (name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const R = '#tradeboard-root';
  const sub = (id) => js(`var b=document.querySelector('${R} [data-ana-sub="${id}"]'); if(b) b.click(); return !!b;`);
  const head = () => js(`var d=document.querySelector('${R} .ana-head .dbr-dates'); return d ? d.textContent : '';`);
  const sideways = () => js(`return document.documentElement.scrollWidth > innerWidth + 1;`);
  const goAnalysis = () => js(`
    var t=document.querySelector('.tb-navtab[data-navid="analysis"]');
    if(t && t.offsetParent){ t.click(); return 'nav'; }
    var b=document.querySelector('[data-bnav="analysis"]'); if(b){ b.click(); return 'bar'; }
    var m=document.querySelector('[data-bnav="more"]'); if(m){ m.click(); return 'more'; } return '';`);

  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); localStorage.setItem('tradehub.orcaKey', 'orca_sk_' + 'a'.repeat(40)); 1`);

  for (const [w, h, tag] of [[1280, 1000, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'mobile']]) {
    console.log(`\n${tag}`);
    await size(w, h);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    if (!(await until("document.querySelector('.tb-navtab') && window.tbAnalysis && window.__fakeFs", 25000))) { ok('TradeHub rendered with tbAnalysis', false); continue; }
    // Everything arrived after this device's first visit a day ago, so every report is new here.
    await js(`
      localStorage.setItem('tb_ana_seen', JSON.stringify({init: Date.now() - 86400e3}));
      localStorage.removeItem('tb_ana_sub'); localStorage.removeItem('tb_report_digest_v1');
      localStorage.setItem('td6_analysis_cfg', ${JSON.stringify(JSON.stringify(CFG))});
      localStorage.setItem('tradeboard_prompts_v2', JSON.stringify(${JSON.stringify([PROMPT, QUICK, ...AUTOS])}));
      __fakeFs.remote('dashboards/tradeboard_analysis', {cfg:${JSON.stringify(CFG)}});
      // A fresh device: what the last size opened is kept for every device (analysisSeen), so it starts empty here.
      __fakeFs.remote('dashboards/tradeboard_dashboard', {analysisSeen:{init: Date.now() - 86400e3}}, {merge:true});
      window.__orca.d = { mode: '', runs: ${JSON.stringify([orcaRun('movers', MOVERS), orcaRun('daily', DAILY, 0, { title: PROMPT.name }), orcaRun('weekly', WEEKLY)])} };
      window.MagiBrief && window.MagiBrief.setView('brief'); 1`);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    if (!(await until("document.querySelector('.tb-navtab') && window.tbAnalysis", 25000))) { ok('TradeHub reloaded', false); continue; }

    if (tag === 'desktop') {
      ok('the Analysis nav shows the new-info dot (no Debrief popup opens on its own)',
        await until(`document.querySelector('.tb-navtab[data-navid="analysis"] .tb-new-dot') && !document.querySelector('.dbr-overlay:not(.nhs-overlay)')`, 12000));
      ok('the dashboards were made (or already cached) as the reports landed', await until(`['daily','weekly'].every(k=>window.__digestCalls.includes(k)) && (window.__digestCalls.includes('movers') || (localStorage.getItem('tb_report_digest_v1')||'').includes('movers-1'))`, 8000),
        await js(`return JSON.stringify(window.__digestCalls);`));
    }
    let how = await goAnalysis();
    if (how === 'more') { await sleep(400); await js(`var t=[...document.querySelectorAll('[data-navid="analysis"],.tb-more button')].find(b=>/Analysis/.test(b.textContent)); if(t) t.click(); 1`); }
    ok('Analysis opens on Launch, the first sub-tab', await until(`document.querySelector('${R} .ana-page[data-ana-sub-on="launch"]') && document.querySelector('${R} [data-ana-pane="launch"]:not([hidden]) [data-ana-prompts]')`, 10000), how);
    const subs = await js(`return [...document.querySelectorAll('${R} [data-ana-sub]')].map(b=>b.getAttribute('data-ana-sub')).join(',');`);
    ok('the sub-tabs: Launch, then the Debrief\'s', /^launch,magi,movers,weekly,catalysts,summary,searches/.test(subs), subs);
    if (tag === 'desktop') ok('opening Analysis clears the nav dot', await until(`!document.querySelector('.tb-navtab[data-navid="analysis"] .tb-new-dot')`, 4000));
    ok('each sub-tab with a new report wears the pink dot', await until(`['magi','movers','weekly'].every(id=>document.querySelector('${R} [data-ana-sub="'+id+'"] .tb-new-dot'))`, 6000),
      await js(`return [...document.querySelectorAll('${R} [data-ana-sub] .tb-new-dot')].map(d=>d.closest('[data-ana-sub]').getAttribute('data-ana-sub')).join(',');`));
    ok('Launch dates: last sent (each report\'s next run is on its own sub-tab)', /Last sent /.test(await head()) && await js(`return !document.querySelector('${R} [data-ana-link]');`), await head());
    ok('Control no longer holds the prompts', await js(`return !document.querySelector('.ctl-pr-bar,.ctl-pr-list') && !(window.tbControlSubs||[]).includes?.('prompts');`));
    await shot(`analysis-${tag}-launch`);

    // Today's Movers: the dashboard, then the original responses folded.
    await sub('movers');
    ok('Today\'s Movers draws its dashboard', await until(`document.querySelector('${R} [data-ana-pane="movers"] .rp [data-rp="hero"]')`, 8000));
    ok('...its dot is cleared once opened', await until(`!document.querySelector('${R} [data-ana-sub="movers"] .tb-new-dot')`, 3000));
    ok('...a tile whose change repeats its value shows it once', await js(`
      var t=[...document.querySelectorAll('${R} .rp-tile')]; return t.length===2 && !t[0].querySelector('.rp-move') && !!t[1].querySelector('.rp-move');`));
    ok('...the header shows when it was built and the next run', /Built .*Next run /.test(await head()), await head());
    const o = JSON.parse(await js(`var p=document.querySelector('${R} [data-ana-pane="movers"]'), q=s=>p.querySelector(s);
      return JSON.stringify({orig:!!q('.ana-orig'), full:!!q('details.ana-full'), open:q('details.ana-full')&&q('details.ana-full').open,
        units:p.querySelectorAll('.ana-orig .dbr-unit:not(.ana-full)').length, seg:[...p.querySelectorAll('.br-seg-btn')].map(b=>b.textContent+(b.classList.contains('on')?'*':'')).join(',')});`));
    ok('...the full report is one closed dropdown, each unit\'s answer under it', o.orig && o.full && !o.open && o.units === 3, JSON.stringify(o));
    ok('...MAGI\'s Brief / Text switch sits with them, Brief chosen', o.seg === 'Brief*,Text', o.seg);
    await js(`document.querySelector('${R} [data-ana-pane="movers"] details.ana-full').open=true; 1`); await sleep(150);
    ok('...the full report opens in Brief', await js(`return !!document.querySelector('${R} [data-ana-pane="movers"] details.ana-full .verdict-body.brief');`));
    await js(`[...document.querySelectorAll('${R} [data-ana-pane="movers"] .br-seg-btn')].find(b=>b.textContent==='Text').click(); 1`); await sleep(300);
    ok('...Text redraws it and is remembered under MAGI\'s key', await js(`return !document.querySelector('${R} [data-ana-pane="movers"] .verdict-body.brief') && localStorage.getItem('magi.verdict.view')==='text';`));
    await js(`window.MagiBrief.setView('brief'); 1`);
    ok('...no sideways scroll', !(await sideways()));
    await shot(`analysis-${tag}-movers`);

    // Next Week: the organizer failed, so it says so, offers Retry, and the report is still there.
    await sub('weekly');
    ok('Next Week: a failed dashboard says so with Retry, the report below', await until(`document.querySelector('${R} [data-ana-pane="weekly"] .rp-err button') && document.querySelector('${R} [data-ana-pane="weekly"] .ana-orig')`, 8000));
    ok('...the sub-tab is remembered', await js(`return localStorage.getItem('tb_ana_sub')==='weekly';`));
    // Key days (Tony 2026-12-12: "Tuesday, Thursday and Friday" was cut off): short day names, and all seven days fit
    // the tile whole at this size, nothing cut or hidden.
    {
      const kd = await js(`return import(new URL('TradeHub/ui/report-brief.js', location.href).href).then(function(m){
        var box=document.createElement('div'); document.querySelector('${R} [data-ana-pane="weekly"]').prepend(box);
        box.append(m.weeklyView({ risk:'high', keyDays:'Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday', stance:'Defensive', dayRisk:[], headline:'x', week:'', top:[], calendar:[], bullish:[], bearish:[], takeaway:'' }));
        var v=box.querySelector('.rp-verdict-v.is-days'), t=v.closest('.rp-verdict'), r=v.getBoundingClientRect(), tr=t.getBoundingClientRect();
        var out={ text:v.textContent, fits: v.scrollWidth<=v.clientWidth+1 && r.right<=tr.right+0.5 && v.scrollHeight<=v.clientHeight+1, font:getComputedStyle(v).fontSize, lines:Math.round(r.height/(parseFloat(getComputedStyle(v).fontSize)*1.15)) };
        box.remove(); return out; });`);
      ok(`...Key days read short and all seven fit the tile whole: one line, or two at the 13px floor, never smaller (${tag})`, kd && kd.text === 'Mon, Tue, Wed, Thu, Fri, Sat and Sun' && kd.fits && parseFloat(kd.font) >= 13 && (kd.lines === 1 || (kd.lines === 2 && parseFloat(kd.font) < 13.5)), JSON.stringify(kd));
    }

    // The impact badges: Critical is a deeper red than Very high, never gray (Tony 2027-01-02).
    {
      await js(`if(!document.querySelector('link[href*="ui/report.css"]')){ var l=document.createElement('link'); l.rel='stylesheet'; l.href=new URL('TradeHub/ui/report.css', location.href).href; return new Promise(function(r){ l.onload=l.onerror=function(){ r(1); }; document.head.append(l); }); } return 1;`);
      const bd = await js(`return import(new URL('TradeHub/ui/report-brief.js', location.href).href).then(function(m){
        var box=document.createElement('div'); box.id='zz-impact'; box.className='rp'; document.querySelector('${R} [data-ana-pane="weekly"]').prepend(box);
        var one=function(i){ return { title:'An event', when:'Monday open', impact:i, watch:[], bull:[], bear:[], names:[] }; };
        box.append(m.weeklyView({ risk:'extreme', keyDays:'Monday', stance:'Defensive', dayRisk:[], headline:'x', week:'', top:['Critical','Extreme','Very high','High','Moderate'].map(one), calendar:[], bullish:[], bearish:[], takeaway:'' }));
        box.querySelector('.rp-prios').scrollIntoView({block:'center'});
        return [...box.querySelectorAll('.rp-prio .rp-pill')].map(function(p){ var s=getComputedStyle(p); return [p.textContent, p.className.split(' ').pop(), s.backgroundColor, s.color]; }); });`);
      await shot(`analysis-${tag}-impact`); await js(`document.getElementById('zz-impact').remove(); 1`);
      ok(`...Critical and Extreme wear the deep red, Very high the lighter one (${tag})`, bd && bd.map((x) => x[1]).join() === 'is-crit,is-crit,is-bear,is-warn,is-flat' && bd[0][2] === 'rgb(122, 38, 32)', JSON.stringify(bd));
    }

    // Daily Report: the starred prompt's run.
    await sub('magi');
    ok('Daily Report shows its prompt\'s run', await until(`(document.querySelector('${R} [data-ana-pane="magi"] .ana-orig')||{}).textContent?.includes('units responded')`, 8000));
    await js(`document.querySelector('${R} [data-ana-pane="magi"] details.ana-full').open=true; 1`);
    ok('...its full report holds MAGI\'s verdict', await until(`document.querySelector('${R} [data-ana-pane="magi"] details.ana-full').textContent.includes('softer CPI')`, 3000));
    ok('...dates: built and next run', /Built .*Next run /.test(await head()), await head());
    await shot(`analysis-${tag}-daily`);

    for (const [id, re] of [['catalysts', /Built |For /], ['summary', /^$|Built /]]) {
      await sub(id);
      ok(`${id}: its pane mounts with its header dates`, await until(`document.querySelector('${R} [data-ana-pane="${id}"]')`, 5000) && re.test(await head()), await head());
      ok(`...no sideways scroll`, !(await sideways()));
    }
    await js(`window.tbAnalysis.show('searches'); 1`);
    ok('tbAnalysis.show (Iris, the app) opens a sub-tab', await until(`document.querySelector('${R} .ana-page[data-ana-sub-on="searches"] [data-ana-pane="searches"]')`, 4000));
    const bar = await js(`var r=document.querySelector('${R} .ana-subs'); var b=r.getBoundingClientRect(); return JSON.stringify({w:Math.round(b.width), right:Math.round(b.right), vw:innerWidth});`);
    ok('the sub-tab bar stays inside the screen', JSON.parse(bar).right <= JSON.parse(bar).vw + 1, bar);
    await sub('launch');
    ok('back on Launch, its prompt manager kept its place', await until(`document.querySelector('${R} [data-ana-pane="launch"]:not([hidden]) [data-ana-prompts]')`, 3000));
  }

  // Launch runs the report in Orca, in the background. In the page already open: the waits let the seen dots sync.
  const O = (f) => js(`window.__orca.edit(${f}); return 1;`);
  const onLaunch = `${R} [data-ana-pane="launch"] .orun`, onDaily = `${R} [data-ana-pane="magi"] .orun`;
  const text = (q) => js(`var e=document.querySelector('${q}'); return e ? e.innerText.replace(/\\s+/g,' ') : '';`);
  const press = (q, word) => js(`var b=[...document.querySelectorAll('${q} button')].find(b=>b.textContent.trim()===${JSON.stringify(word)}); if(b) b.click(); return !!b;`);
  // Past the 10 s wait between two reads of a run, without waiting it: the tab coming back reads at once.
  const reread = () => js(`document.dispatchEvent(new Event('visibilitychange')); return 1;`).then(() => sleep(400));
  for (const [w, h, tag] of [[390, 844, 'mobile'], [820, 1180, 'tablet'], [1280, 1000, 'desktop']]) {
    console.log(`\nA run in Orca, ${tag}`);
    await size(w, h); await sleep(400);
    await O(`d=>{ d.mode=''; d.runs=${JSON.stringify([orcaRun('daily', DAILY, 0, { title: PROMPT.name })])}; }`);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    await until("document.querySelector('.tb-navtab') && window.tbAnalysis", 25000);
    await js(`localStorage.setItem('tb_ana_sub','launch'); 1`);
    if (await goAnalysis() === 'more') { await sleep(400); await js(`var t=[...document.querySelectorAll('[data-navid="analysis"],.tb-more button')].find(b=>/Analysis/.test(b.textContent)); if(t) t.click(); 1`); }
    await until(`document.querySelector('${R} [data-ana-pane="launch"]:not([hidden]) .ana-launch')`, 8000);
    if (tag === 'mobile') {   // the All tabs sheet stays up when the tab picked is the one already open
      await js(`var t=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='All tabs'&&e.offsetParent); var b=t&&[...t.parentElement.parentElement.querySelectorAll('button')].find(b=>/close/i.test(b.getAttribute('aria-label')||b.title||'')); if(b) b.click(); return !!b;`); await sleep(500);
    }
    await sub('launch');
    ok('nothing running: no indicator, the units Orca will ask are the ones saved for MAGI', !(await js(`return !!document.querySelector('${onLaunch}');`))
      && await js(`return [...document.querySelectorAll('${R} [data-ana-pane="launch"] [aria-pressed="true"],${R} [data-ana-pane="launch"] .ana-unit.on')].map(b=>b.textContent.trim()).filter(t=>/ChatGPT|Gemini|Grok|Claude|DeepSeek|Perplexity/.test(t)).length >= 3;`),
      await js(`return [...document.querySelectorAll('${R} [data-ana-pane="launch"] [aria-pressed="true"]')].map(b=>b.textContent.trim()).join('|');`));
    ok('...Send to names Orca, never MAGI', /Orca/.test(await text(`${R} [data-ana-pane="launch"]`)) && !/MAGI/.test(await text(`${R} [data-ana-pane="launch"]`)));
    ok('...a unit that cannot answer says why', await until(`/Grok[^.]*signed out/i.test(document.querySelector('${R} [data-ana-pane="launch"]').innerText.replace(/\\s+/g,' ')) || [...document.querySelectorAll('${R} [data-ana-pane="launch"] [title]')].some(e=>/signed out/.test(e.title))`, 4000));
    await js(`window.__orca.calls.length=0; window.__opened.length=0; var b=document.querySelector('${R} .ana-launch'); b.click(); b.click(); return 1;`);
    ok('Launch Analysis: the indicator shows on Launch', await until(`document.querySelector('${onLaunch}')`, 3000) && /Daily Macro Report.*0 of 3 units/.test(await text(onLaunch)), await text(onLaunch));
    ok('...one run from a double press, and nothing opened', await js(`return window.__orca.calls.filter(c=>c==='POST ').length===1 && !window.__opened.length;`), await js(`return JSON.stringify([window.__orca.calls,window.__opened]);`));
    ok('...it went out as the Daily Report with the ticked units', await js(`var r=window.__orca.d.runs[0]; return r.kind==='daily' && r.units.map(u=>u.id).join()==='chatgpt,gemini,grok' && /^\\d{4}-\\d\\d-\\d\\d$/.test(r.tag);`), await js(`return JSON.stringify(window.__orca.d.runs[0]);`));
    ok('...no sideways scroll', !(await sideways()));
    await shot(`orca-${tag}-launch`);
    await js(`[...document.querySelectorAll('${R} .ana-result button')].find(b=>/Daily Report/.test(b.textContent)).click(); 1`);
    ok('Daily Report shows the same indicator over the last report, still there', await until(`document.querySelector('${onDaily}') && document.querySelector('${R} [data-ana-pane="magi"] .ana-orig')`, 5000));
    await O(`d=>{ var r=d.runs[0]; r.updated_at=new Date().toISOString(); r.units[0].state='answered'; r.units[1].state='writing'; r.units[2].state='failed'; r.units[2].detail='signed out'; }`); await reread();
    ok('...it follows the units', /2 of 3 units/.test(await text(onDaily)) && await js(`return document.querySelector('${onDaily} .is-failed').title==='Grok: signed out';`), await text(onDaily));
    await shot(`orca-${tag}-daily`);
    ok('...the launch pane and the report scroll inside the screen', !(await sideways()));
    await O(`d=>{ var r=d.runs[0]; r.phase='verdict'; r.chair_name='ChatGPT'; }`); await reread();
    ok('...then the verdict', /ChatGPT is writing the verdict/.test(await text(onDaily)), await text(onDaily));
    await O(`d=>{ d.runs[0].updated_at=new Date(Date.now()-40*60e3).toISOString(); }`); await reread();
    ok('...and says so when Orca has gone quiet', /may be asleep/.test(await text(onDaily)) && await js(`return !!document.querySelector('${onDaily}.is-stalled');`), await text(onDaily));

    // A second prompt beside it: Orca runs several at once.
    await sub('launch');
    await js(`window.tbAnalysis.feed.send({text:${JSON.stringify(QUICK.text)},name:${JSON.stringify(QUICK.name)},units:['gemini']}); 1`);
    ok('a second prompt runs beside it, both shown', await until(`document.querySelectorAll('${onLaunch}').length===2`, 3000));
    await shot(`orca-${tag}-two`);
    await press(`${onLaunch}:first-child`, 'Stop');
    ok('Stop asks first', await until(`document.querySelector('${onLaunch} .orun-ask')`, 2000) && await js(`return !window.__orca.calls.some(c=>/stop/.test(c));`));
    ok('...no sideways scroll', !(await sideways()));
    await shot(`orca-${tag}-stop`);
    await press(`${onLaunch} .orun-ask`, 'Stop');
    ok('...then it stops, the other goes on', await until(`document.querySelectorAll('${onLaunch}').length===1`, 5000) && /Daily Macro/.test(await text(onLaunch)), await text(onLaunch));

    // The quick one again, answered: it is listed on Launch.
    await js(`window.tbAnalysis.feed.send({text:${JSON.stringify(QUICK.text)},name:${JSON.stringify(QUICK.name)},units:['gemini']}); 1`); await sleep(500);
    await O(`d=>{ var m=${JSON.stringify(orcaRun('launch', MOVERS))}, r=d.runs[0]; Object.assign(r,{status:'complete',ended_at:new Date().toISOString(),answers:m.answers,synthesis:m.synthesis,run:{...m.run,id:r.id}}); }`); await reread();
    ok('its answer is listed under Answers', await until(`document.querySelector('${R} .ana-answers .ana-ans')`, 3000) && /Fed check/.test(await text(`${R} .ana-answers`)));
    await js(`document.querySelector('${R} .ana-answers summary').click(); 1`);
    ok('...and opens whole', await until(`/softer CPI/.test((document.querySelector('${R} .ana-answers .ana-ans-b')||{}).innerText||'')`, 3000));
    ok('...no sideways scroll', !(await sideways()));
    await shot(`orca-${tag}-answer`);

    // The Daily Report fails: why, Run again, the last report kept.
    await O(`d=>{ var r=d.runs.find(x=>x.kind==='daily'&&x.status==='running'); r.status='failed'; r.error='No unit answered. ChatGPT: limit reached.'; r.ended_at=new Date().toISOString(); }`); await reread();
    await sub('magi');
    ok('a failed report says why, above the last one', await until(`document.querySelector('${R} [data-ana-pane="magi"] .orun-err')`, 3000) && /limit reached/.test(await text(`${R} [data-ana-pane="magi"] .orun-err`)) && await js(`return !!document.querySelector('${R} [data-ana-pane="magi"] .ana-orig');`), await text(`${R} [data-ana-pane="magi"]`));
    await shot(`orca-${tag}-failed`);
    const was = await head();
    await press(`${R} [data-ana-pane="magi"] .orun-err`, 'Run again');
    ok('...Run again starts the same prompt', await until(`document.querySelector('${onDaily}') && !document.querySelector('${R} [data-ana-pane="magi"] .orun-err')`, 4000) && await js(`return window.__orca.d.runs[0].question===${JSON.stringify(PROMPT.text)};`));
    await O(`d=>{ var m=${JSON.stringify(orcaRun('daily', DAILY))}, r=d.runs[0]; Object.assign(r,{status:'complete',ended_at:new Date().toISOString(),answers:m.answers,synthesis:m.synthesis,run:{...m.run,id:r.id,created_at:r.created_at,ended_at:new Date().toISOString()}}); }`); await reread();
    ok('...and becomes the report, the indicator gone', await until(`!document.querySelector('${onDaily}') && document.querySelector('${R} [data-ana-pane="magi"] .ana-orig')`, 4000) && (await head()) !== was, was + ' / ' + await head());

    // The PC off, the key refused: said plainly, nothing half sent.
    await sub('launch');
    for (const [mode, re] of [['offline', /Wake the PC/], ['bad', /refused this key/]]) {
      await O(`d=>{ d.mode='${mode}'; }`); await js(`document.querySelector('${R} .ana-launch').click(); 1`);
      ok(`Orca ${mode === 'bad' ? 'refusing the key' : 'on a PC that is off'}: Launch says so`, await until(`document.querySelector('${R} .ana-result.bad')`, 3000) && re.test(await text(`${R} .ana-results`)), await text(`${R} .ana-results`));
      if (mode === 'offline') await shot(`orca-${tag}-offline`);
    }
    await O(`d=>{ d.mode=''; }`);
    // Movers and Next Week missed their time (the PC was off): the page looks for them, and stops once they are there.
    await O(`d=>{ var t=new Date().toISOString(), m=${JSON.stringify(orcaRun('movers', DAILY))}; for(const k of ['movers','weekly'])d.runs.unshift({...m,id:'dlb_late_'+k,kind:k,created_at:t,ended_at:t,run:{...m.run,id:'dlb_late_'+k,created_at:t,ended_at:t}}); }`); await reread();
    await js(`return window.tbAnalysis.feed.orca.look({force:true}).then(()=>1);`); await sleep(1000);
    await js(`window.__orca.calls.length=0; 1`); await sleep(50000);
    ok('nothing running: nothing is asked of Orca', await js(`return !window.__orca.calls.length;`), await js(`return window.__orca.calls.join();`));
    if (tag === 'desktop') {
      await js(`document.querySelector('${R} .ana-launch').click(); 1`);
      ok('Launch confirms what it did', await until(`/Running in Orca/.test((document.querySelector('${R} .ana-result:not(.bad)')||{}).textContent||'')`, 3000));
      await sleep(9000);
      ok('...and the confirmation goes by itself', !(await js(`return !!document.querySelector('${R} .ana-result:not(.bad)');`)));
    }
  }

  const real = errs.filter((e) => !/firebase|gstatic|googleapis|Failed to fetch|NetworkError|recaptcha|appCheck|App Check|finnhub|workers\.dev/i.test(e));
  ok('no page errors', !real.length, real.join(' | '));
  console.log(`\n  screenshots: ${SHOTS}`);
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

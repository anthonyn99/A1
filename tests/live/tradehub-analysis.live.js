// TradeHub ▸ Analysis (2026-12-11 overhaul): the Debrief is no longer a popup; its tabs are Analysis'
// sub-tabs after Launch, in the real page against the fake Firestore. Checks: the pink new-info dot on
// the Analysis nav and on each sub-tab with something new, cleared by opening it; each report sub-tab
// draws its dashboard (personal-ai /tradehub/report, stubbed here) with the original responses folded
// under it (the full report in a dropdown, each unit's answer, MAGI's Brief / Text switch); a failed
// dashboard says so and keeps the report; the pinned header dates per sub-tab; Control has no prompts
// (they live in Launch); window.tbAnalysis.show opens a sub-tab; nothing scrolls the page sideways.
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
const CFG = { aiSite: 'magi', magiMigrated: 1, analysisPromptId: PROMPT.id };
// The organizer: movers gets a dashboard (one tile whose change only repeats its value), the rest fail.
const DIGEST = {
  tone: 'bull', session: 'Regular session', headline: 'Softer CPI lifted every index.',
  indices: [{ label: 'S&P 500', value: '+1.2%', change: '+1.2%' }, { label: 'Nasdaq', value: '18,402', change: '+1.6%' }],
  drivers: [{ title: 'CPI', text: 'Core under forecast', dir: 'up' }], stocks: [], leading: ['Semis'], lagging: [], takeaway: 'PPI is next.',
};
const STUB = `(() => {
  const real = window.fetch;
  window.__digestCalls = [];
  window.fetch = function (url, opts) {
    if (!String(url).includes('/tradehub/report')) return real.apply(this, arguments);
    const body = JSON.parse(opts.body); window.__digestCalls.push(body.kind);
    if (body.kind === 'movers') return Promise.resolve(new Response(JSON.stringify({ ok: true, digest: ${JSON.stringify(DIGEST)}, model: 'gemini' }), { status: 200 }));
    return Promise.resolve(new Response(JSON.stringify({ error: 'organizer down' }), { status: 503 }));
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
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); 1`);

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
      localStorage.setItem('tradeboard_prompts_v2', JSON.stringify([${JSON.stringify(PROMPT)}]));
      __fakeFs.remote('dashboards/tradeboard_analysis', {cfg:${JSON.stringify(CFG)}});
      __fakeFs.remote('dashboards/magi/runs/daily-1', ${JSON.stringify(DAILY)});
      __fakeFs.remote('dashboards/magi', {runs:[{id:'daily-1', question:${JSON.stringify(PROMPT.text)}, created_at:${JSON.stringify(DAILY.run.created_at)}, ended_at:${JSON.stringify(DAILY.run.ended_at)}}]});
      __fakeFs.remote('dashboards/tb_debrief_auto', {movers:${JSON.stringify(JSON.stringify(MOVERS))}, weekly:${JSON.stringify(JSON.stringify(WEEKLY))}});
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
    ok('Launch dates: last sent and next run', /Last sent .*Next run /.test(await head()), await head());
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

    // Daily Report: the starred prompt's MAGI run.
    await sub('magi');
    ok('Daily Report shows the starred prompt\'s run', await until(`(document.querySelector('${R} [data-ana-pane="magi"] .ana-orig')||{}).textContent?.includes('units responded')`, 8000));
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

  // Last, and in the page already open: these waits let the seen dots sync to the cloud, which would clear the next size's.
  for (const [w, h] of [[390, 844], [1280, 1000]]) {
    console.log(`\nLaunch's confirmations, ${w} wide`);
    await size(w, h); await sleep(500);
    // They fade out after a few seconds and the panes take the room back (Tony 2026-12-15).
    const paneH = () => js(`return Math.round(document.querySelector('${R} .ana-panes').getBoundingClientRect().top);`);
    const top0 = await paneH();
    await js(`window.__open=window.open; window.open=()=>({closed:false,close(){},focus(){},location:{href:'about:blank',replace(){}},document:{write(){},close(){}}}); document.querySelector('${R} .ana-launch').click(); 1`);
    ok('Launch confirms what it did', await until(`document.querySelector('${R} .ana-result:not(.bad)')`, 2000) && (await paneH()) > top0);
    await sleep(3000);
    ok('...still readable after 3 seconds', await js(`var r=document.querySelector('${R} .ana-result:not(.bad)'); return !!r && getComputedStyle(r).opacity==='1';`));
    await sleep(2200);
    const mid = await js(`var r=document.querySelector('${R} .ana-result:not(.bad)'); return r && getComputedStyle(r).opacity;`);
    ok('...then fades', mid !== null && Number(mid) < 1, mid);
    await sleep(1200);
    ok('...and is gone, the page back where it was', !(await js(`return !!document.querySelector('${R} .ana-result:not(.bad)');`)) && (await js(`return !!document.querySelector('${R} .ana-result.bad');`) || (await paneH()) === top0), `${top0} -> ${await paneH()}`);
    await js(`window.open=window.__open; 1`);
  }

  const real = errs.filter((e) => !/firebase|gstatic|googleapis|Failed to fetch|NetworkError|recaptcha|appCheck|App Check|finnhub|workers\.dev/i.test(e));
  ok('no page errors', !real.length, real.join(' | '));
  console.log(`\n  screenshots: ${SHOTS}`);
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

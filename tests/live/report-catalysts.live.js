// Catalysts from the reports (TradeHub Batch 30, A1-Priv docs/TradeHub/report-catalysts.md) in the real pages, against the
// fake Firestore, an Orca kept in the test and a made-up personal-ai answer:
//   TradeHub: a new Daily Report and Next Week put their events on the calendar in one write, the rest of it untouched; the
//   cards, the Est. tag, the Events view; nothing is asked or written again after a reload; no ▶ on an event;
//   both TaskHubs: the same events from the same doc, an event's own clock or none, and Veda's other cards unchanged.
//
// Run: CDP_PORT=9371 node tests/live/report-catalysts.live.js
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const SHOTS = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'report-catalysts-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 700) : '')); }
};
const ny = (off) => new Date(Date.now() + off * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const TODAY = ny(0), A = ny(1), B = ny(2), C2 = ny(4), iso = (m) => new Date(Date.now() - m * 60000).toISOString();
const CPI = { id: 'mc_macro_inflation_cpi_' + A, kind: 'macro', category: 'inflation', name: 'December CPI Report', date: A, time: '08:30', importance: 'high' };
const EARN = { id: 'mc_earnings_NVDA_' + B, kind: 'earnings', category: 'earnings', ticker: 'NVDA', name: 'NVDA Earnings', date: B, when: 'amc', confirmed: true };
const show = (x) => ({ name: 'CES 2027', type: 'conference', company: '', date: B, endDate: C2, time: '', tz: '', impact: 'high', tickers: ['NVDA', 'AMD'], ...x });
const DIGESTS = {
  // The older report: CES a day early, and only its word for it.
  dl_weekly: [show({ date: A, check: 'unknown' }), { name: 'TSMC December monthly revenue', type: 'company', company: 'TSM', date: B, endDate: '', time: '', tz: '', impact: 'medium', tickers: ['TSM'], check: 'unknown' }, { name: 'Nonfarm payrolls', type: 'other', company: '', date: B, impact: 'high', check: 'unknown' }],
  // The newer one: the official page's dates, and a keynote at the CPI's own time.
  dl_daily: [show({ check: 'confirmed', official: { date: B, endDate: C2, time: '', tz: '', source: 'ces.tech' } }), { name: 'AMD CES keynote', type: 'keynote', company: 'AMD', date: A, endDate: '', time: '', tz: '', impact: 'high', tickers: ['AMD'], check: 'confirmed', official: { date: A, time: '05:30', tz: 'PT', source: 'amd.com' } }],
};
const RUNS = [['daily', 20], ['weekly', 300], ['movers', 30]].map(([k, m]) => ({ id: 'dl_' + k, kind: k, title: k, tag: TODAY, status: 'complete', created_at: iso(m + 5), updated_at: iso(m), ended_at: iso(m), q: k }));
const TEXT = '# Report\n\n' + 'CES 2027 opens soon. [ces.tech](https://www.ces.tech/) has the days. '.repeat(12);
const STUB = `(() => {
  const real = window.fetch, J = (x, s = 200) => Promise.resolve(new Response(JSON.stringify(x), { status: s }));
  const RUNS = ${JSON.stringify(RUNS)}, DG = ${JSON.stringify(DIGESTS)}; window.__ev = [];
  const row = ({ q, ...r }) => r, whole = (r) => ({ ...row(r), units: [], run: { id: r.id, question: r.q, created_at: r.created_at, ended_at: r.ended_at }, answers: [{ provider_id: 'gemini', display_name: 'Gemini', ok: true, answer_text: ${JSON.stringify(TEXT)} }], synthesis: { chairman_provider: 'gemini', verdict_text: ${JSON.stringify(TEXT)} } });
  window.fetch = function (url, opts) {
    const at = new URL(String((url && url.url) || url), location.href);
    if (/\\/v1\\/deliberations\\/units/.test(at.pathname)) return J({ units: [] });
    if (/\\/v1\\/deliberations$/.test(at.pathname)) { const k = at.searchParams.get('kind'); return J({ deliberations: RUNS.filter((r) => !k || r.kind === k).map(row) }); }
    const one = /\\/v1\\/deliberations\\/([^/]+)$/.exec(at.pathname);
    if (one) { const r = RUNS.find((x) => x.id === one[1]); return r ? J(whole(r)) : J({ error: { message: 'not found' } }, 404); }
    if (/tradehub\\/report$/.test(at.pathname)) { const b = JSON.parse(opts.body);
      if (b.kind !== 'events') return J({ ok: true, digest: { headline: 'h', drivers: [{ title: 't', stance: 'bull', detail: 'd' }] }, model: 'stub', builtAt: Date.now() });
      window.__ev.push({ id: b.id, links: b.links, text: b.text.length }); return J({ ok: true, digest: { read: 'x', checked: true, events: DG[b.id] || [] }, model: 'stub', builtAt: Date.now() }); }
    if (/debrief\\/plan$/.test(at.pathname)) { (window.__plans = window.__plans || []).push(String(opts && opts.body)); return J({ ok: true }); }
    if (/analysis-config|daily-reminder|watchlist$/.test(at.pathname)) return J({ ok: true });
    return real.apply(this, arguments);
  };
})();`;

(async () => {
  const c = await connect({ mock: firebaseMock() });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const added = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms = 8000) => { for (let i = 0; i < ms / 200; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(200); } return false; };
  const shot = async (name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  const blank = async () => { await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(300); };
  const P = '#tradeboard-root .cat-page', CALDOC = "window.__fakeFs.docs['dashboards/market_calendar']", WRITES = "window.__fakeFs.log.filter(x=>x.path==='dashboards/market_calendar').length";
  const card = (name) => `[...document.querySelectorAll('${P} .cat-card')].find(x=>x.offsetParent&&x.textContent.includes(${JSON.stringify(name)}))`;

  console.log('\nTradeHub');
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await size(1440, 950); await blank();
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); localStorage.setItem('tradehub.orcaKey','orca_sk_'+'a'.repeat(40)); localStorage.setItem('tb_last_page','catalysts');
    sessionStorage.setItem('__fakefs_docs', JSON.stringify({'dashboards/tradeboard_watchlist':{tickers:['NVDA'],trash:[],savedAt:Date.now()},'dashboards/market_calendar':{events:${JSON.stringify([CPI, EARN])},generatedAt:Date.now()-60000,savedAt:Date.now()-60000,watchlist:['NVDA'],partial:false}})); 1`);
  const open = async () => { await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' }); if (!(await until("window.tbAnalysis && window.__fakeFs && document.querySelector('.tb-navtab,[data-bnav]')", 30000))) return false;
    await js(`window.dispatchEvent(new CustomEvent('tb-nav',{detail:{page:'catalysts'}})); 1`); return until(`document.querySelector('${P} .cat-card')`, 12000); };
  ok('Catalysts opens', await open(), errs.join(' | '));
  ok('both reports\' events reach the calendar by themselves', await until(`(${CALDOC}.events||[]).filter(e=>e.kind==='event').length===3`, 20000), await js(`return JSON.stringify(${CALDOC})+JSON.stringify(window.__ev);`));
  ok('...each report asked once, with the pages it links', await js(`return window.__ev.length===2 && window.__ev.every(x=>x.links.length===1&&x.links[0].url==='https://www.ces.tech/'&&x.text>200);`), await js('return JSON.stringify(window.__ev);'));
  ok('...in one write, the releases and earnings as they were, both reports noted', await js(`var d=${CALDOC}; return ${WRITES}===1 && ${JSON.stringify([CPI, EARN])}.every(e=>JSON.stringify(d.events.find(x=>x.id===e.id))===JSON.stringify(e)) && d.reportsRead.daily.id==='dl_daily' && d.reportsRead.weekly.id==='dl_weekly' && d.watchlist[0]==='NVDA';`), await js(`return ${WRITES}+JSON.stringify(${CALDOC});`));
  ok('CES is once, on the official days, not the older report\'s', await js(`var l=${CALDOC}.events.filter(e=>/CES 2027/.test(e.name)); return l.length===1 && l[0].date==='${B}' && !l[0].approx;`));
  ok('the payrolls the report named are left to the official calendar', await js(`return !${CALDOC}.events.some(e=>/payroll/i.test(e.name));`));
  ok('the cards: CES with no Est. and where its date is from, TSMC with Est., its name clean', await until(card('CES 2027')) && await js(`var k=${card('CES 2027')}, t=${card('TSMC')}; return !k.querySelector('.cat-est') && /Date checked on ces\\.tech/.test(k.querySelector('.cat-name').title) && !!t.querySelector('.cat-est') && /no official page/.test(t.querySelector('.cat-est').title) && !/approx/.test(t.textContent);`), await js(`return document.querySelector('${P}').innerText.slice(0,600);`));
  ok('the keynote stands on its own card at 8:30 AM ET, not inside the CPI card', await js(`var k=${card('AMD CES keynote')}, n=${card('December CPI')}; var t=new Date('${A}T08:30:00-0'+(new Date('${A}T12:00Z').toLocaleString('en-US',{timeZone:'America/New_York',timeZoneName:'short'}).includes('EDT')?4:5)+':00').toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}); return k!==n && k.querySelector('.cat-time').textContent.includes(t);`), await js(`return (${card('AMD CES keynote')}).textContent;`));
  await sleep(500); await shot('tradehub-all');
  const counts = await js(`return [...document.querySelectorAll('${P} .tbx-seg button')].map(b=>b.textContent).join('|');`);
  ok('the views count each kind on its own', counts === 'All5|Earnings1|Macro1|Events3', counts);
  await js(`[...document.querySelectorAll('${P} .tbx-seg button')].find(b=>/^Events/.test(b.textContent)).click(); 1`); await sleep(300);
  ok('Events shows the three and nothing else', await js(`return [...document.querySelectorAll('${P} .cat-card')].filter(x=>x.offsetParent).length;`) === 3); await shot('tradehub-events');
  await size(390, 844); await sleep(500);
  for (const w of [390, 360]) { await size(w, 844); await sleep(400);
    ok('the four views fit a ' + w + 'px phone, two-digit counts too', await js(`var s=document.querySelector('${P} .tbx-seg'), r=s.getBoundingClientRect(); s.querySelectorAll('.n').forEach(n=>{n.firstChild.nodeValue='28';}); return s.scrollWidth<=s.clientWidth+1 && r.right<=innerWidth && [...s.querySelectorAll('button')].every(b=>b.getBoundingClientRect().right<=r.right+.5&&b.scrollWidth<=b.clientWidth+1);`), await js(`var s=document.querySelector('${P} .tbx-seg'); return s.scrollWidth+'/'+s.clientWidth+' '+[...s.querySelectorAll('button')].map(b=>b.scrollWidth+'/'+b.clientWidth).join(' ');`)); } await shot('tradehub-phone'); await size(1440, 950);
  ok('no event is planned for a debrief', await js(`return !(window.__plans||[]).some(p=>/CES|TSMC/.test(p));`));
  ok('a reload asks and writes nothing', await open() && (await sleep(5000), await js(`return window.__ev.length===0 && ${CALDOC}.events.length===5;`)) && await js(`return ${WRITES};`) === 0, await js(`return window.__ev.length+' '+${WRITES};`));
  const docs = await js(`return JSON.stringify(${CALDOC});`);
  ok('no page error', !errs.length, errs.join(' | '));

  await c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.result.identifier });
  for (const who of ['tony', 'veda']) {
    console.log('\n' + who + "'s TaskHub"); errs.length = 0;
    await blank();
    await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('td6_mainDash','${who}'); localStorage.setItem('a1_sweep_day:index', new Date().toISOString().slice(0,10)); sessionStorage.setItem('__fakefs_docs', JSON.stringify({'dashboards/market_calendar':JSON.parse(${JSON.stringify(docs)})})); 1`);
    await c.send('Page.navigate', { url: ORIGIN + '/A1/index.html' });
    // The week the days fall in may be the next one: whatever is on screen must be right, and something must be.
    const all = `[...document.querySelectorAll('div')].filter(d=>d.offsetParent&&d.children.length>=2&&/^(Conference|Keynote|Company|Inflation)/.test(d.innerText||'')&&(d.innerText||'').length<120)`;
    const seen = await until(`${all}.length`, 25000);
    await sleep(600); await shot('taskhub-' + who);
    const text = await js(`return ${all}.map(d=>d.innerText.replace(/\\s+/g,' ')).join(' | ');`);
    ok('the events show', seen && /CES 2027|AMD CES keynote/.test(text), text);
    const local = await js(`return new Date(${Date.parse(B + 'T17:00:00Z')}).toLocaleDateString()?1:1;`);
    ok('the keynote has its clock; CES, a whole day, has none', local && (!/AMD CES keynote/.test(text) || /Keynote \d{1,2}:30 [AP]M/.test(text)) && (!/CES 2027/.test(text) || !/Conference \d/.test(text)), text);
    ok('an Est. date says so', !/TSMC/.test(text) || /\(approx\)/.test(text), text);
    ok('no page error', !errs.length, errs.join(' | '));
  }
  console.log(`\n${pass} passed, ${fail} failed · shots in ${SHOTS}`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

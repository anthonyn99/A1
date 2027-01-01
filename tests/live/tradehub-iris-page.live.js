// Iris reads the page Tony has open (read_page, A1-Priv TradeHub/iris/know/page.js, 2027-01-01): in the real TradeHub,
//   1. every tab gives its own words (not headings only), names its open view, and leaves out the sidebar and the dock
//   2. every Analysis sub-tab: the right name, its contents; the full report under its closed dropdown by name
//   3. News gives its stories, Catalysts its releases; an open popup is read first
//   4. reading presses and changes nothing, and is quick
// Run: node tests/live/tradehub-iris-page.live.js   (DUMP=<folder> writes what Iris reads, one file a page)
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9471';
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 700) : '')); }
};
const DUMP = process.env.DUMP || '';
const iso = (h) => new Date(CLOCK - h * 3600e3).toISOString(), ymd = (t) => new Date(t).toISOString().slice(0, 10);
const text = (name, lead) => ['ANSWER', lead, '', '### What matters most', '- **Fed minutes:** Wednesday, 2:00 PM ET', '- **Yields:** the 10-year sits near 5.02%', '', '### Risks', '- ' + name + ' risk: thin holiday liquidity', '', 'CONFIDENCE', 'HIGH, the data agree.'].join('\n');
const run = (kind, name, lead, h) => ({ id: 'dlb_' + kind, kind, title: name, tag: ymd(CLOCK), status: 'complete', created_at: iso(h), updated_at: iso(h - 0.1), ended_at: iso(h - 0.1), question: '', units: [],
  run: { id: 'dlb_' + kind, created_at: iso(h), ended_at: iso(h - 0.1), total_ms: 84000 }, synthesis: { verdict_text: text(name, lead), chairman_provider: 'claude', model: 'claude' },
  answers: [{ provider_id: 'chatgpt', display_name: 'ChatGPT', ok: true, answer_text: 'ChatGPT thinks ' + lead }, { provider_id: 'gemini', display_name: 'Gemini', ok: true, answer_text: 'Gemini thinks ' + lead }] });
const RUNS = [run('daily', 'Daily Report', 'Semis led the morning rebound.', 4), run('movers', 'Today’s Movers', 'Micron jumped on an HBM4 order.', 3), run('weekly', 'Next Week', 'A holiday-shortened week turns on the Fed minutes.', 5)];
const src = (h) => ({ headline: h, url: 'https://example.com/x', name: 'Reuters', ts: CLOCK - 3600e3 });
const EVENTS = [
  { id: 'n-mu', primaryTicker: 'MU', sectors: ['Semiconductors'], impact: { tier: 'critical', score: 92 }, sentiment: { label: 'bear', score: -0.5 }, eventType: 'analyst', aiAnalyzed: true, ts: CLOCK - 3000e3, summary: 'Micron cut at two brokers.', sources: [src('Micron cut to neutral')] },
  { id: 'n-nvda', primaryTicker: 'NVDA', sectors: ['Semiconductors'], impact: { tier: 'major', score: 70 }, sentiment: { label: 'bull', score: 0.6 }, eventType: 'earnings', aiAnalyzed: true, ts: CLOCK - 5400e3, summary: 'Nvidia guides above estimates.', sources: [src('Nvidia guides up')] }];
const DAY = ymd(CLOCK), NEXT = ymd(CLOCK + 86400000);
const CAL = [{ id: 'mc_macro_inflation_cpi_' + DAY, date: DAY, kind: 'macro', category: 'inflation', name: 'CPI Report', importance: 'high' },
  { id: 'mc_earnings_NVDA_' + NEXT, date: NEXT, kind: 'earnings', category: 'earnings', name: 'NVDA Earnings', ticker: 'NVDA', when: 'amc', confirmed: true }];
const STUB = `(() => { const real = window.fetch, RUNS = ${JSON.stringify(RUNS)}, J = (x, s = 200) => Promise.resolve(new Response(JSON.stringify(x), { status: s }));
  window.fetch = function (url, o) { const at = new URL(String((url && url.url) || url), location.href), p = at.pathname;
    if (/\\/v1\\/deliberations/.test(p)) { const q = p.split('/deliberations')[1]; if (q === '/units') return J({ units: [] }); const id = q.split('/')[1]; if (!id) { const k = at.searchParams.get('kind'); return J({ deliberations: RUNS.filter((r) => !k || r.kind === k).map(({ answers, synthesis, ...r }) => r) }); } const r = RUNS.find((x) => x.id === id); return r ? J(r) : J({ error: { message: 'gone' } }, 404); }
    if (/tradehub\\/report/.test(p)) return J({ error: 'organizer down' }, 422);
    if (/newshub-api/.test(at.host)) { if (p === '/news') return J({ events: ${JSON.stringify(EVENTS)}, generatedAt: ${CLOCK - 60000}, cached: true }); if (p === '/calendar') return J({ events: ${JSON.stringify(CAL)}, generatedAt: ${CLOCK - 60000} }); if (p === '/rate-status') return J({ used: 0, cooldownSec: 0 }); }
    return real.apply(this, arguments); }; })();`;
const TABS = ['portfolio', 'journal', 'playbook', 'prompt', 'catalysts', 'news', 'analysis', 'market', 'charts', 'scanner', 'trading', 'cortex'];

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const { js, until, size, boot, tab } = driver(c);
  const read = async (o = {}, name = '') => {
    const r = JSON.parse(await js(`const M = await import(new URL('TradeHub/iris/agent.js', location.href).href); const t0 = performance.now(); const r = M.readScreen(${JSON.stringify(o)}); return JSON.stringify({ ...r, ms: Math.round(performance.now() - t0) });`));
    if (DUMP && name) { fs.mkdirSync(DUMP, { recursive: true }); fs.writeFileSync(path.join(DUMP, name + '.txt'), r.text); }
    return r;
  };
  await size(1500, 1000); await boot({ quant: true }); await sleep(1500);

  console.log('\nEvery tab');
  for (const id of TABS) {
    await tab(id); await sleep(2500);
    const r = await read({}, id), body = r.text.split('\n\n').slice(1).join('\n\n');
    ok(`${id}: its words, ${body.length} characters in ${r.ms} ms`, !r.is_error && body.length > 120 && r.text.startsWith('On screen: ' + id) && r.ms < 1500 && !/Lock TradeHub|Display mode/.test(body), r.text.slice(0, 500));
  }

  console.log('\nAnalysis, every sub-tab');
  await tab('analysis'); await sleep(800);
  const subs = JSON.parse(await js(`return JSON.stringify([...document.querySelectorAll('[data-ana-sub]')].map(b=>[b.dataset.anaSub,(b.getAttribute('aria-label')||b.textContent).trim()]));`));
  ok('the sub-tabs are there', subs.length === 8, JSON.stringify(subs));
  const WANT = { launch: /Quick prompt/, magi: /Semis led|full report/i, movers: /Micron|full report/i, weekly: /holiday|full report/i, catalysts: /CPI/, summary: /summary|news/i, searches: /search/i, cortex: /Helios/ };
  for (const [id, name] of subs) {
    await js(`window.tbAnalysis.show('${id}'); 1`); await sleep(2000);
    const r = await read({}, 'analysis-' + id);
    ok(`${name}: named right, and its contents`, r.text.startsWith('On screen: analysis, showing ' + name) && WANT[id].test(r.text.split('\n\n').slice(1).join('\n\n')), r.text.slice(0, 600));
  }
  await js(`window.tbAnalysis.show('weekly'); 1`); await sleep(1200);
  const full = await read({ section: 'full report' });
  ok('Next Week: the full report, read by name while it stays closed', /holiday-shortened week turns on the Fed minutes/.test(full.text) && await js(`return ![...document.querySelectorAll('.ana-full')].some(d=>d.open);`), full.text.slice(0, 500));
  const rep = JSON.parse(await js(`const R=(await import(new URL('TradeHub/iris/reg/index.js', location.href).href)).Registry; return JSON.stringify(await R.reader('analysis.report').def.read({ name: 'daily report' }));`));
  ok('the Daily Report read while Next Week is open (analysis.report)', rep.report === 'Daily Report' && /Semis led/.test(rep.text) && !!rep.built, JSON.stringify(rep));

  console.log('\nNews, Catalysts, a popup');
  await tab('news'); await sleep(2000);
  let r = await read();
  ok('News: the stories and their words', /Micron cut at two brokers/.test(r.text) && /Nvidia guides above estimates/.test(r.text), r.text.slice(0, 700));
  await js(`window._tbOps.news.summary(); 1`); await sleep(900);
  r = await read({}, 'news-summary-popup');
  ok('an open popup is read first', /# Open popup:/.test(r.text) && r.text.indexOf('# Open popup:') < r.text.indexOf('# The page under it'), r.text.slice(0, 500));
  await js(`window._tbOps.news.closeSummary(); 1`); await sleep(500);
  await tab('catalysts'); await sleep(2000);
  r = await read();
  ok('Catalysts: the releases', /CPI/.test(r.text) && /NVDA/.test(r.text), r.text.slice(0, 700));

  ok('the page threw nothing', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

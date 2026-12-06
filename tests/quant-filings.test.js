// quant-api GET /filings (A1-Priv docs/TradeHub/quant-skills-upgrade.md, Q5): SEC 8-K catalysts from EDGAR's company
// Atom feed, tagged by item number (day-trader-skill trader-news's map). The parser on a feed in EDGAR's shape, the route
// on a REAL SQLite (node:sqlite) with fetch faked: the cache, the call budget, a ticker with no SEC filer, the 45-day cut.
//
// Run: node tests/quant-filings.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 600) : '')); }
};
const QA = path.join(__dirname, '..', 'workers2', 'quant-api');
const MIG = path.join(QA, 'migrations');

function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { for (const s of list) await s.run(); return []; } };
}

const entry = (form, date, time, items, acc) => `
    <entry>
      <category label="form type" scheme="https://www.sec.gov/" term="${form}" />
      <content type="text/xml">
        <accession-number>${acc}</accession-number>
        <filing-date>${date}</filing-date>
        <filing-href>https://www.sec.gov/Archives/edgar/data/320193/${acc.replace(/-/g, '')}/${acc}-index.htm</filing-href>
        <filing-type>${form}</filing-type>
        <form-name>Current report</form-name>
        ${items ? `<items-desc>${items}</items-desc>` : ''}
      </content>
      <title>${form} - Current report</title>
      <updated>${date}T${time}-05:00</updated>
    </entry>`;
const FEED = `<?xml version="1.0" encoding="ISO-8859-1" ?>
  <feed xmlns="http://www.w3.org/2005/Atom"><company-info><cik>0000320193</cik><conformed-name>Apple Inc.</conformed-name></company-info>
  ${entry('8-K', '2026-12-04', '16:05:31', 'items 2.02 and 9.01', '0000320193-26-000101')}
  ${entry('8-K/A', '2026-11-20', '08:30:00', 'item 5.02', '0001140361-26-000222')}
  ${entry('10-Q', '2026-11-01', '16:10:00', '', '0000320193-26-000090')}
  ${entry('8-K', '2026-09-01', '16:30:35', 'item 1.01', '0000320193-26-000050')}
  ${entry('8-K', '2026-11-30', '17:00:00', 'items 1.03, 3.01 and 4.02', '0000320193-26-000099')}
  </feed>`;

(async () => {
  const F = await import(pathToFileURL(path.join(QA, 'lib', 'filings.js')).href);

  console.log('the parser');
  const list = F.parseAtom(FEED);
  ok('8-K and 8-K/A only (the 10-Q left out), newest first', list.length === 4 && list.every((f) => /^8-K/.test(f.form)) && list[0].filed === '2026-12-04', list.map((f) => f.form + ' ' + f.filed));
  ok('items read from items-desc; 9.01 (exhibits) is not a tag', JSON.stringify(list[0].items) === '["2.02","9.01"]' && JSON.stringify(list[0].tags) === '["earnings results"]');
  ok('2.02 is important and of kind earnings; the time is EDGAR\'s acceptance', list[0].important && list[0].kind === 'earnings' && list[0].at === Date.parse('2026-12-04T16:05:31-05:00'));
  const distress = list.find((f) => f.filed === '2026-11-30');
  ok('bankruptcy + delisting + restatement → kind distress (it outranks the rest)', distress.kind === 'distress' && distress.tags.join() === 'bankruptcy,delisting notice,past financials no longer reliable');
  ok('5.02 → officers; 1.01 → deal (not important)', list.find((f) => f.form === '8-K/A').kind === 'officers' && !list.find((f) => f.filed === '2026-09-01').important);
  ok('the filing link is kept', /0000320193-26-000101-index\.htm$/.test(list[0].url));
  ok('nothing to parse → []', F.parseAtom('').length === 0 && F.parseAtom('<feed></feed>').length === 0);

  console.log('the route');
  const DB = realD1(), env = { DB };
  const now = Date.parse('2026-12-06T15:00:00Z');
  let atoms = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (/company_tickers\.json/.test(u)) return new Response(JSON.stringify({ 0: { cik_str: 320193, ticker: 'AAPL' }, 1: { cik_str: 1045810, ticker: 'NVDA' }, 2: { cik_str: 789019, ticker: 'MSFT' } }), { status: 200 });
    if (/output=atom/.test(u)) { atoms++; return new Response(FEED, { status: 200 }); }
    return new Response('{}', { status: 404 });
  };
  const later = async (c, p) => p;
  const get = async (q) => JSON.parse(await (await F.getFilings(env, new URL('https://q.test/filings?symbols=' + q), {}, later, { now })).text());
  const a = await get('AAPL,SPY');
  ok('AAPL: the 8-Ks inside 45 days (the September one cut), one EDGAR call', a.items.AAPL.length === 3 && a.calls === 1 && atoms === 1, a);
  ok('SPY (no SEC filer): failed with "no SEC filer", no call spent on a feed', /no SEC filer/.test(a.failed.SPY || ''), a.failed);
  const b = await get('AAPL');
  ok('asked again within 2 hours: from D1, no call', b.calls === 0 && atoms === 1 && b.items.AAPL.length === 3);
  const c = await get('SPY');
  ok('a ticker with no filer is not asked again for a day', c.calls === 0 && /no SEC filer/.test(c.failed.SPY || ''));
  let threw = null;
  try { await F.getFilings(env, new URL('https://q.test/filings?symbols=' + Array.from({ length: 13 }, (_, i) => 'S' + i).join(',')), {}, later, { now }); } catch (e) { threw = e; }
  ok('more than 12 symbols is refused', threw && /at most 12/.test(threw.message || String(threw)));
  const later2 = await F.getFilings(env, new URL('https://q.test/filings?symbols=AAPL'), {}, later, { now: now + 3 * 3600_000 });
  ok('after 2 hours it reads EDGAR again', JSON.parse(await later2.text()).calls === 1 && atoms === 2);
  globalThis.fetch = realFetch;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

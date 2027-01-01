// POST /tradehub/report (TradeHub Analysis ▸ Daily Report, Today's Movers, Next week):
// a long MAGI report in, a compact dashboard JSON out, ONE model call per report
// (KV keyed by the run id). The real fetch handler of worker.js against a fake
// Gemini, a fake Workers AI binding and an in-memory KV. No network.
//
// Run: node tests/personal-ai-report.test.mjs
import { withPass } from './pass-worker.mjs';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const SP = mkdtempSync(join(tmpdir(), 'reporttest-'));
const SRC = process.env.PAI_WORKER || new URL('../workers/personal-ai/worker.js', import.meta.url);
writeFileSync(SP + '/_w.mjs', readFileSync(SRC, 'utf8'));

const CALLS = [];
let GEMINI = null, CF = null, PAGES = null;
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (!u.startsWith('https://generativelanguage.googleapis.com/')) {
    if (!PAGES) throw new Error('unexpected fetch ' + u);
    CALLS.push({ to: 'page', url: u, ua: opts.headers['User-Agent'] });
    const pg = PAGES[u]; if (pg === undefined) throw new Error('no such page');
    return { ok: typeof pg === 'string', status: typeof pg === 'string' ? 200 : pg, headers: { get: () => 'text/html; charset=utf-8' }, text: async () => pg };
  }
  const model = u.split('/models/')[1].split(':')[0];
  const body = JSON.parse(opts.body);
  CALLS.push({ to: 'gemini', model, prompt: body.contents[0].parts[0].text, schema: body.generationConfig.responseSchema });
  const o = GEMINI(model, body);
  if (o.status && o.status !== 200) return resp(o.status, { error: { code: o.status } });
  return resp(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: o.text }] } }] });
};
const AI = { run: async (model, input) => { CALLS.push({ to: 'cf', model }); const o = CF(model, input); if (o.throws) throw new Error(o.throws); return { response: o.text }; } };
const kvStore = new Map();
const KV = {
  get: async (k) => (kvStore.has(k) ? kvStore.get(k) : null),
  put: async (k, v) => { kvStore.set(k, v); },
  delete: async (k) => { kvStore.delete(k); },
};
const W = await import(pathToFileURL(SP + '/_w.mjs').href);
const worker = withPass(W.default);
const ENV = { TONY_GEMINI_KEY: 'tony-key', VEDA_GEMINI_KEY: 'veda-key', AI, TOKEN_CACHE: KV };
const post = async (body, env = ENV, pass = true) => {
  const w = pass ? worker : W.default;
  const r = await w.fetch(new Request('https://personal-ai.av1.workers.dev/tradehub/report', { method: 'POST', body: JSON.stringify(body) }), env);
  return { status: r.status, body: await r.json(), cache: r.headers.get('X-Cache') };
};

let pass = 0, fail = 0;
const t = async (name, fn) => {
  CALLS.length = 0; GEMINI = CF = PAGES = null; kvStore.clear();
  try { await fn(); pass++; console.log('  ok  ', name); }
  catch (e) { fail++; console.log('  FAIL', name, '\n       ', e.message); }
};
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

const REPORT = '# **ANSWER**\n\n# Daily Macro & Long-Only Trading Report\n\n**Remain defensive.** Rates and AI financing lead. '
  + 'See [Kiplinger](https://www.kiplinger.com/x#:~:text=a(b)) and https://reuters.com/y.\n\n' + 'Market dashboard: S&P 500 -2.91%, VIX 26.23. '.repeat(10);
const DAILY = {
  headline: '**Remain defensive** 🔴 and avoid aggressive longs. Reuters+3', go: 'NO-GO', goNote: 'Reversal unconfirmed', bias: 'Bearish', regime: 'Risk-Off',
  regimeTone: 'risk_off', confidence: 'Medium',
  drivers: [{ title: 'Rates/Fed', stance: 'bearish', detail: 'A 25-bps hike pressures valuations.' }, { title: 'AI financing', stance: 'bear', detail: 'x' }, { title: 'Inflation', stance: 'bear', detail: 'y' }, { title: 'Extra', stance: 'bull', detail: 'z' }, { title: 'Fifth', stance: 'bull', detail: 'q' }],
  dashboard: [{ label: 'S&P 500', value: '-2.91%', change: '', dir: 'down', note: '' }, { label: 'VIX', value: '26.23', change: '+26.53%', dir: 'UP' }],
  macro: [{ factor: 'Inflation', signal: '🔴', reason: 'Persistent inflation.' }],
  premarket: [{ text: 'MU rises \\~3.5%', signal: 'bull' }], catalysts: [{ date: 'Dec 14 AH', event: 'ORCL earnings', expect: 'Strong cloud', bull: 'b', bear: 'c', names: ['NVDA', 'AMD'] }],
  movers: [{ name: 'SOX', move: '-4.69%', signal: 'bear', why: 'AI liquidation' }], leading: [{ name: 'Staples' }], lagging: [{ name: 'Tech' }],
  semiDrivers: [{ text: 'Financing', signal: 'bear' }], semiMoved: [], semiCatalysts: [], memory: [{ segment: 'DRAM', trend: 'bull', trendWord: 'Strong', inventory: 'Tight', pricing: 'Rising' }],
  setupVerdict: 'NO-GO until confirmation', setupSummary: 'Capital preservation.', plays: [{ ticker: 'MU', idea: 'conditional long' }], conditions: [{ label: 'US 10Y', value: 'below 4.90%' }],
};
const says = (o) => () => ({ text: JSON.stringify(o) });

console.log('\nTradeHub report digests');
await t('needs the Guardian pass', async () => {
  const r = await post({ kind: 'daily', id: 'abc123', text: REPORT }, ENV, false);
  eq(r.status, 401); eq(CALLS.length, 0);
});
await t('rejects an unknown kind, a bad id and a too-short report without a model call', async () => {
  eq((await post({ kind: 'x', id: 'abc123', text: REPORT })).status, 400);
  eq((await post({ kind: 'daily', id: 'a b', text: REPORT })).status, 400);
  eq((await post({ kind: 'daily', id: 'abc123', text: 'short' })).status, 400);
  eq(CALLS.length, 0);
});
await t('daily: one Gemini call on Tony\'s key, a clean normalized dashboard', async () => {
  GEMINI = says(DAILY);
  const r = await post({ kind: 'daily', id: '847196d10f39', text: REPORT });
  eq(r.status, 200); ok(r.body.ok); eq(CALLS.length, 1); eq(CALLS[0].model, 'gemini-3.5-flash-lite');
  const d = r.body.digest;
  eq(d.headline, 'Remain defensive and avoid aggressive longs.', 'markdown, emoji and citation stripped');
  eq([d.go, d.bias, d.regimeTone, d.confidence], ['nogo', 'bearish', 'risk-off', 'medium']);
  eq(d.drivers.length, 4, 'capped at maxItems');
  eq(d.drivers[0].stance, 'bear', 'bearish → bear');
  eq(d.dashboard[1].dir, 'up'); eq(d.dashboard[1].note, '', 'a missing field is an empty string');
  eq(d.macro[0].signal, 'neutral', 'an emoji is not a signal: falls back to neutral');
  eq(d.premarket[0].text, 'MU rises ~3.5%', 'markdown escape removed');
  eq(d.avoid, [], 'a missing list is empty'); eq(d.semiMoved, []);
});
await t('the model reads the report without links, URLs or the ANSWER heading', async () => {
  GEMINI = says(DAILY);
  await post({ kind: 'daily', id: 'abc123', text: REPORT });
  const p = CALLS[0].prompt;
  ok(!/https?:\/\//.test(p), 'a URL reached the model'); ok(p.includes('See Kiplinger and'), 'link text kept');
  ok(!/\bANSWER\b/.test(p), 'ANSWER heading kept');
  ok(CALLS[0].schema.properties.drivers.items && !CALLS[0].schema.properties.drivers.maxItems, 'Gemini gets the lite schema (no maxItems: "too many states")');
});
await t('a second ask (any device) is a KV hit: no second model call', async () => {
  GEMINI = says(DAILY);
  const a = await post({ kind: 'daily', id: 'run1', text: REPORT });
  const b = await post({ kind: 'daily', id: 'run1', text: REPORT });
  eq(a.cache, 'MISS'); eq(b.cache, 'HIT'); eq(CALLS.length, 1);
  eq(b.body.digest.headline, a.body.digest.headline);
  ok(!kvStore.has('thr:lock:daily:run1'), 'the lock is released');
});
await t('peek answers from the cache only', async () => {
  const r = await post({ kind: 'movers', id: 'run2', peek: true });
  eq(r.body.pending, true); eq(CALLS.length, 0);
});
await t('a held lock (another device writing it) answers 202 without a call', async () => {
  kvStore.set('thr:lock:weekly:run3', '1');
  const r = await post({ kind: 'weekly', id: 'run3', text: REPORT });
  eq(r.status, 202); eq(r.body.building, true); eq(CALLS.length, 0);
});
await t('Gemini capped: falls down the chain to Workers AI', async () => {
  GEMINI = () => ({ status: 429 });
  CF = says(DAILY);
  const r = await post({ kind: 'daily', id: 'run4', text: REPORT });
  eq(r.status, 200); ok(r.body.model.startsWith('@cf/'), r.body.model);
});
await t('the lead 503s (2026-12-23): another Gemini model answers next, schema-less, its id without the form', async () => {
  GEMINI = (m) => (m === 'gemini-3.5-flash-lite' ? { status: 503 } : { text: JSON.stringify(DAILY) });
  const r = await post({ kind: 'daily', id: 'run4b', text: REPORT });
  eq(r.status, 200); eq(r.body.model, 'gemini-3.1-flash-lite');
  const c = CALLS.find((x) => x.model === 'gemini-3.1-flash-lite');
  ok(c && !c.schema, 'schema sent to 3.1-flash-lite'); ok(/exactly this shape/.test(c.prompt), 'shape missing from the prompt');
  ok(CALLS.filter((x) => x.model === 'gemini-3.5-flash-lite').every((x) => x.schema), 'the lead lost its schema');
});
await t('an answer without drivers is not usable: the next model is asked', async () => {
  let n = 0;
  GEMINI = (m) => (n++ === 0 ? { text: JSON.stringify({ headline: 'x' }) } : { text: JSON.stringify(DAILY) });
  const r = await post({ kind: 'daily', id: 'run5', text: REPORT });
  eq(r.status, 200); ok(CALLS.length >= 2);
});
await t('a usable-looking answer that fails the check on every model is a 503, never a dashboard', async () => {
  GEMINI = () => ({ text: JSON.stringify({ headline: 'only a headline' }) }); CF = () => ({ text: JSON.stringify({ headline: 'x' }) });
  const r = await post({ kind: 'daily', id: 'run8', text: REPORT });
  eq(r.status, 503); ok(!r.body.ok); ok(!kvStore.has('thr:v1:daily:run8'));
});
await t('every model fails: 503, nothing cached, lock released', async () => {
  GEMINI = () => ({ status: 503 }); CF = () => ({ throws: 'capacity' });
  const r = await post({ kind: 'movers', id: 'run6', text: REPORT });
  eq(r.status, 503); ok(!kvStore.has('thr:v1:movers:run6')); ok(!kvStore.has('thr:lock:movers:run6'));
});
await t('a pinned model (comparison run) is never cached', async () => {
  GEMINI = says({ headline: 'Stocks fell.', tone: 'bear', session: 'Thu', indices: [], drivers: [{ title: 'Fed', stance: 'bear', detail: 'Hike.' }], stocks: [], takeaway: 'x' });
  const r = await post({ kind: 'movers', id: 'run7', text: REPORT, model: 'gemini-3.1-flash-lite' });
  eq(r.status, 200); eq(CALLS[0].model, 'gemini-3.1-flash-lite'); ok(!kvStore.has('thr:v1:movers:run7'));
});
await t('weekly and movers schemas carry their own fields', async () => {
  const s = (k) => { GEMINI = says({ headline: 'h', top: [{ title: 'FOMC', impact: 'Extreme', when: 'Wed', watch: ['dots'], bull: [], bear: [] }], drivers: [{ title: 'a', stance: 'bull', detail: 'b' }] }); return post({ kind: k, id: 'r' + k, text: REPORT }); };
  const w = await s('weekly'); eq(w.status, 200); eq(w.body.digest.risk, 'moderate', 'missing enum → its middle value'); eq(w.body.digest.top[0].title, 'FOMC');
  const m = await s('movers'); eq(m.status, 200); eq(m.body.digest.tone, 'mixed');
});
// Kind 'events' (Batch 30): the dated events a report names, each checked on the pages the report links.
const DAY_ = 86400000, isoDay = (n) => new Date(Date.now() + n * DAY_).toISOString().slice(0, 10), said = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' });
const D1 = isoDay(5), D2 = isoDay(6);
const EVENTS = { read: 'next week', events: [{ name: 'CES 2027', type: 'conference', company: '', date: D1, endDate: '', time: '', tz: '', impact: 'high', tickers: ['NVDA'] }] };
const LINKS = [{ url: 'https://www.ces.tech/', label: 'ces.tech', line: 'CES opens' }];
const evPost = (id, links = LINKS) => post({ kind: 'events', id, text: REPORT, links });
const twoSteps = (check) => (m, b) => ({ text: JSON.stringify(/CES 2027/.test(b.contents[0].parts[0].text) && /ces\.tech/.test(b.contents[0].parts[0].text) && /\bcheck\b/.test(b.contents[0].parts[0].text) ? check : EVENTS) });
await t('events: the page the report links corrects the date, and it is kept for two weeks', async () => {
  PAGES = { 'https://www.ces.tech/': `<html><body><h1>CES</h1><p>Join us in Las Vegas, ${said(D2)}, ${D2.slice(0, 4)}</p></body></html>` };
  GEMINI = twoSteps([{ n: 1, check: 'moved', date: D2, source: 'ces.tech' }]);
  const r = await evPost('ev1'); eq(r.status, 200); eq(r.body.digest.checked, true);
  const e = r.body.digest.events[0]; eq(e.check, 'moved'); eq(e.official.date, D2); eq(e.official.source, 'ces.tech');
  ok(CALLS.filter((c) => c.to === 'gemini').every((c) => !c.schema), 'a schema makes the models answer with an empty list');
  ok(CALLS.filter((c) => c.to === 'page').every((c) => !/@/.test(c.ua)), 'a generic client name, no address');
  const n = CALLS.length; await evPost('ev1'); eq(CALLS.length, n, 'asked once per report');
});
await t('events: a date the model claims but the page does not hold is not believed', async () => {
  PAGES = { 'https://www.ces.tech/': `<p>CES is on ${said(D1)}</p>` };
  GEMINI = twoSteps([{ n: 1, check: 'moved', date: D2, source: 'ces.tech' }]);
  const e = (await evPost('ev2')).body.digest.events[0]; eq(e.check, 'unknown'); ok(!e.official);
  GEMINI = twoSteps([{ n: 1, check: 'canceled', date: D1, source: 'ces.tech' }]);
  eq((await evPost('ev2b')).body.digest.events[0].check, 'unknown', 'nor a cancellation it does not mention');
});
await t('events: no links, or pages that refuse, leave the report\'s own date, unconfirmed', async () => {
  PAGES = { 'https://www.ces.tech/': 403 }; GEMINI = () => ({ text: JSON.stringify(EVENTS) });
  for (const [id, l] of [['ev3', []], ['ev4', LINKS]]) { const r = await evPost(id, l); eq(r.status, 200); eq(r.body.digest.events[0].check, 'unknown'); eq(r.body.digest.events[0].date, D1); eq(r.body.digest.checked, true); }
});
await t('events: only public web pages are opened', async () => {
  PAGES = {}; GEMINI = () => ({ text: JSON.stringify(EVENTS) });
  await evPost('ev5', ['http://127.0.0.1/ces', 'http://localhost/ces', 'https://10.0.0.1/ces', 'file:///ces', 'http://[::1]/ces', 'https://ces.local/ces'].map((url) => ({ url, label: 'CES 2027', line: 'CES' })));
  eq(CALLS.filter((c) => c.to === 'page').map((c) => c.url), []);
});
await t('/health lists the report chain', async () => {
  const r = await W.default.fetch(new Request('https://personal-ai.av1.workers.dev/health'), ENV);
  const j = await r.json(); ok(j.features.includes('tradehub-report')); ok(Array.isArray(j.reportModels) && j.reportModels.length >= 3);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

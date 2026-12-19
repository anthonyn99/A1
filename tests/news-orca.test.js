/* News on Orca (2026-12-17): the list Tony's PC sends to /orca-news, what a build does
   with it, and the free API models that answer what Gemini left.
   Contract: A1-Priv docs/TradeHub/news-orca.md. */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'workers', 'newshub-api', 'worker.js'), 'utf8');
const make = () => new Function(SRC.replace(/export default \{/, 'const WORKER = {') +
  '\nreturn { WORKER, cleanOrcaFeed, fetchOrcaFeed, fetchAllSources, clusterArticles, scoreImportance, backupVerdicts, runPipeline, newsQuery, ORCA_MAX, BUILD_SUBREQUEST_CAP };')();
const W = make();

let failed = 0, n = 0;
const check = (name, ok, d) => { n++; if (!ok) failed++; console.log('  ' + (ok ? 'PASS  ' : 'FAIL  ') + name + (d !== undefined ? '  [' + d + ']' : '')); };

const KEY = 'test-orca-key', URL_ = 'https://newshub.test/orca-news';
const now = Date.now(), H = 3600000;
function kv(start){
  const m = new Map(Object.entries(start || {})), puts = [];
  return { m, puts, get: async (k, t) => { const v = m.get(k) ?? null; return t === 'json' && v ? JSON.parse(v) : v; },
    put: async (k, v, o) => { puts.push([k, o]); m.set(k, v); }, delete: async k => { m.delete(k); }, list: async () => ({ keys: [] }) };
}
const story = (t, h, o) => ({ t, h, u: 'https://news.google.com/rss/articles/' + h.length, p: 'Reuters', ts: now - H, ...o });
const call = (env, init) => W.WORKER.fetch(new Request(URL_, init), env, { waitUntil(){} });
const post = (env, body, key) => call(env, { method: 'POST', headers: key ? { authorization: 'Bearer ' + key } : {}, body: JSON.stringify(body) });

const realFetch = globalThis.fetch;
(async () => {
  try {
    console.log('intake');
    let env = { NEWSHUB_CACHE: kv(), TONY_ORCA_KEY: KEY };
    const good = { articles: [story(['MU'], 'Micron wins a deal')], search: { at: now, units: [{ name: 'Grok', found: 5, kept: 4 }] } };
    check('no key is refused', (await post(env, good)).status === 403);
    check('a wrong key is refused', (await post(env, good, 'nope')).status === 403);
    check('with no secret set, nobody gets in', (await post({ NEWSHUB_CACHE: kv() }, good, 'undefined')).status === 403);
    check('and nothing was stored', env.NEWSHUB_CACHE.puts.length === 0);
    check('a body with no list is a 400', (await post(env, { hello: 1 }, KEY)).status === 400);
    let r = await post(env, good, KEY);
    check('the list is stored in ONE write that expires', r.status === 200 && env.NEWSHUB_CACHE.puts.length === 1 && env.NEWSHUB_CACHE.puts[0][1].expirationTtl > 0);
    let j = await (await call(env)).json();
    check('anyone can read when and how much', j.ok && j.articles === 1 && j.search.units[0].name === 'Grok');
    check('but not what Orca reads with', !j.tickers && !j.publishers);
    env.NEWSHUB_CACHE.m.set('stage:fetchstats', JSON.stringify({ at: 123 }));
    j = await (await call(env, { headers: { authorization: 'Bearer ' + KEY } })).json();
    check('Orca gets a search for every ticker, the publishers and the last build', j.tickers.length > 5 && j.tickers.every(t => t.t && t.name && t.q) && j.publishers.some(p => /^reuters$/i.test(p)) && j.builtAt === 123, j.tickers.length);

    console.log('bounds');
    const c = W.cleanOrcaFeed({ articles: [
      story(['mu', 'NVDA'], '  Two   spaces '), story([], 'no ticker'), story(['MU'], ''), story(['MU'], 'from the future', { ts: now + 5 * H }),
      story(['MU'], 'bad link', { u: 'javascript:alert(1)' }), story('MU', 'tickers not a list'), null, story(['MU'], 'x'.repeat(900)),
    ], search: { at: now, units: 'junk' } }, now);
    check('only whole stories are kept', c.articles.length === 3, c.articles.length);
    check('cleaned', c.articles[0].h === 'Two spaces' && c.articles[0].t.join() === 'MU,NVDA');
    check('a link that is not a web address is dropped', c.articles[1].u === '#');
    check('long headlines are cut', c.articles[2].h.length === 300);
    check('a huge list is cut', W.cleanOrcaFeed({ articles: Array.from({ length: 2000 }, (_, i) => story(['MU'], 'Micron ' + i)) }, now).articles.length === W.ORCA_MAX);

    console.log('the cloud adds to it while the PC is off');
    env = { NEWSHUB_CACHE: kv(), TONY_ORCA_KEY: KEY };
    await post(env, { articles: [story(['MU'], 'Micron wins a deal', { by: 'Grok' }), story(['MU'], 'Micron from last week', { ts: now - 80 * H })] }, KEY);
    const cloud = await (await post(env, { add: true, articles: [story(['MU', 'NVDA'], 'Nvidia sues a rival'), story(['MU', 'NVDA'], 'Weather today in Ohio'), story(['MU'], 'Micron wins a deal!')],
      search: { at: now, units: [{ name: 'Cloud search', found: 3 }] } }, KEY)).json();
    const kept = JSON.parse(env.NEWSHUB_CACHE.m.get('orca:feed'));
    check('the PC\'s recent stories stay, its old ones go, and nothing is there twice', cloud.articles === 2 && kept.articles.map(a => a.h).sort().join('|') === 'Micron wins a deal!|Nvidia sues a rival', kept.articles.map(a => a.h));
    check('each story is only about the companies its headline names', kept.articles.find(a => /Nvidia/.test(a.h)).t.join() === 'NVDA');
    check('what was kept is counted', kept.search.units[0].kept === 2 && kept.search.units[0].found === 3, kept.search);

    console.log('merge');
    const feed = { at: now, search: { at: now - H, units: [] }, articles: [
      story(['MU'], 'Micron wins a supply deal'), story(['MU'], 'Weather today in Ohio'), story(['MU'], 'Micron old news', { ts: now - 100 * H }),
      story(['ZZZZ'], 'Not on the list'), story(['NVDA', 'ZZZZ'], 'Chip probe opened in New York', { by: 'Grok' }) ] };
    env = { NEWSHUB_CACHE: kv({ 'orca:feed': JSON.stringify(feed) }) };
    const m = await W.fetchOrcaFeed(env, ['MU', 'NVDA'], now - 72 * H);
    check('a search result must name the company; a proved story need not', m.articles.map(a => a.feed + a.ticker).join() === 'gpMU,ouNVDA', m.articles.map(a => a.headline).join(' | '));
    check('the note counts them', m.note.stories === 2 && m.note.picks === 1 && m.note.searchAt === now - H);
    const off = await W.fetchOrcaFeed({ NEWSHUB_CACHE: kv() }, ['MU'], 0);
    check('the PC never sent anything: no articles, no note', off.articles.length === 0 && off.note === null);
    const torn = await W.fetchOrcaFeed({ NEWSHUB_CACHE: kv({ 'orca:feed': '{bad' }) }, ['MU'], 0);
    check('an unreadable list is the same as none', torn.articles.length === 0);

    const a = (feed, headline, o) => ({ feed, ticker: 'MU', headline, summary: '', url: 'https://x.com/' + feed + headline.length, source: 'Reuters', ts: now - H, ...o });
    const evs = W.clusterArticles([
      a('fh', 'Micron wins $8.5 billion Apple supply deal', { summary: 'The full story.' }), a('ou', 'Micron wins $8.5 billion Apple supply deal'),
      a('gp', 'Micron names a new finance chief') ], ['MU']);
    const deal = evs.find(e => /Apple/.test(e.sources[0].headline));
    check('the copy that has a summary is the one kept', deal.sources.some(s => s.summary === 'The full story.'));
    check('and the story is marked as a unit\'s pick', deal.sources.some(s => s.pick) && !evs.find(e => e !== deal).sources.some(s => s.pick));
    const plain = JSON.parse(JSON.stringify(deal)); plain.sources.forEach(s => delete s.pick);
    check('a pick scores higher than the same story without one', W.scoreImportance(deal) > W.scoreImportance(plain), W.scoreImportance(deal) - W.scoreImportance(plain));

    console.log('Gemini blocked: the free API models answer');
    const wl = ['MU', 'NVDA', 'AAPL'];
    const arts = Array.from({ length: 14 }, (_, i) => a('fh', ['Micron', 'Nvidia', 'Apple'][i % 3] + ' ' + ['opens plant', 'sues rival', 'cuts outlook', 'hires chief', 'wins contract', 'recalls phone', 'buys startup', 'raises dividend', 'halts exports', 'signs lease', 'expands Texas site', 'loses appeal', 'launches satellite', 'delays earnings'][i],
      { ticker: wl[i % 3], url: 'https://x.com/s' + i, ts: now - i * 60000 }));
    let asked = [], mode = 'ok', live = 0, most = 0;
    globalThis.fetch = async (u, init) => {
      live++; most = Math.max(most, live); await new Promise(r => setTimeout(r, 2)); live--;
      const b = JSON.parse(init.body); asked.push({ u: String(u), auth: init.headers.Authorization, b });
      if (mode === '429') return new Response('{}', { status: 429 });
      if (mode === 'junk') return new Response(JSON.stringify({ ok: true, text: 'sorry, I cannot' }));
      const ids = [...new Set(b.messages[0].content.match(/evt_\d+/g))];
      return new Response(JSON.stringify({ ok: true, provider: 'groq', model: 'm', text: '```json\n' + JSON.stringify(ids.map(id => ({ id, primaryTicker: 'MU', additionalTickers: [], sentiment: 'BULLISH', sentimentScore: 40, impactScore: 60, summary: 'Micron did a thing.', category: 'Other', timeHorizon: 'SHORT' }))) + '\n```' }));
    };
    const run = e => W.runPipeline({ NEWSHUB_CACHE: kv(), ...e }, { waitUntil(){} }, false, wl, {}, Object.assign([...arts], { fetchSpent: 20 }));
    let out = await run({ TONY_ORCA_KEY: KEY });
    check('every card is analyzed, none raw', out.events.length > 5 && out.events.every(e => !e.raw && e.summary === 'Micron did a thing.'), out.events.length + ' cards');
    check('asked through TradeHub\'s fast lane only, with the key', asked.length > 0 && asked.every(x => x.u === 'https://quant-api.av1-2.workers.dev/ai/chat' && x.auth === 'Bearer ' + KEY), asked.length + ' calls');
    check('six stories a call, four calls at a time at most', asked.every(x => new Set(x.b.messages[0].content.match(/evt_\d+/g)).size <= 6) && most <= 4);
    for (const bad of ['429', 'junk']) { mode = bad; asked = []; out = await run({ TONY_ORCA_KEY: KEY }); check(`${bad}: the build still finishes with its stories, one try each`, out.events.length > 5 && asked.length <= 10, asked.length); }
    mode = 'ok'; asked = []; out = await run({});
    check('no key: nothing is asked', asked.length === 0 && out.events.length > 5);
    const many = Array.from({ length: 80 }, (_, i) => ({ id: 'evt_' + i, candidateTickers: ['MU'], sourceCount: 1, ts: now, sources: [{ headline: 'Micron ' + i, summary: '', feed: 'fh', url: '#', name: 'x', ts: now }] }));
    asked = []; await W.backupVerdicts({ TONY_ORCA_KEY: KEY }, many, wl, {}, 3);
    check('never more calls than the build has requests left', asked.length === 3, asked.length);
    asked = []; await W.backupVerdicts({ TONY_ORCA_KEY: KEY }, many, wl, {}, -2);
    check('and none when it has none', asked.length === 0);
  } finally { globalThis.fetch = realFetch; }
  console.log(`\n${n - failed}/${n} passed`);
  process.exit(failed ? 1 : 0);
})();

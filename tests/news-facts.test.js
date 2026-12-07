/* TradeHub News: the AI must SEE a story's facts, and unrelated movers must not merge.

   2026-12-01: Bloom Energy closed +18% on SpaceX's Texas air-permit filing listing
   4.3 GW of Bloom fuel cells. The BE card said "SpaceX's power needs COULD lead to
   a major boost". Two causes, both tested here:

   1. The AI read only the 3 NEWEST sources, which were vague recaps ("SpaceX Gives
      Bloom a Major Boost") plus an unrelated Palo Alto headline. "Why Did Bloom
      Energy Stock Jump 18% On Monday?" and "SpaceX emerges as potential major
      customer" were further down and never sent.
   2. "Why Did Palo Alto Stock Jump 10% On Monday?" merged into BE's card because
      "monday" counted as a distinctive shared token. */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'workers', 'newshub-api', 'worker.js'), 'utf8');

const results = [];
const check = (n, p, d) => { results.push(p); console.log('  ' + (p ? 'PASS  ' : 'FAIL  ') + n + (d ? '  [' + d + ']' : '')); };
const body = SRC.replace(/export default \{[\s\S]*$/, '');
const W = new Function(`${body}\nreturn { mergeSimilarEvents, buildGeminiPrompt, buildNIMPrompt, promptSources, otherHeadlines, runPipeline };`)();

const T = Date.parse('2026-12-01T12:00:00Z');
const src = (headline, mins, summary) => ({ name: 'Yahoo', url: 'https://finnhub.io/api/news?id=' + headline.length + mins, headline, summary: summary || '', feed: 'fh', ts: T - mins * 60000 });

// The real BE event's sources, newest first, as they arrived.
const be = {
  id: 'evt_0', candidateTickers: ['BE', 'SPCX'], sourceCount: 6, ts: T,
  sources: [
    src('Why Bloom Energy Stock Jumps. SpaceX Gives the Fuel Cell Maker a Major Boost', 10),
    src("Elon Musk's SpaceX Gives Bloom Energy Stock Massive Boost", 20),
    src('Bloom Energy Stock Has Dropped at Least 10% in 4 of the Last 5 Decembers. History Says What Came Next.', 40),
    src('Why Did Bloom Energy Stock Jump 18% On Monday?', 300, 'Shares of Bloom Energy jumped 18% after SpaceX filed an air permit in Texas listing 4.3 GW of Bloom fuel cells for its Starbase data center.'),
    src('Bloom Energy soars 18% as SpaceX emerges as potential major customer', 400),
    src('Why Bloom Energy Stock Popped Today', 500),
  ],
};

console.log('news facts:');
const ps = W.promptSources(be);
check('fact-bearing sources lead (the 18% + permit one is sent with its summary)',
  ps.some(s => /18%/.test(s.headline) && /4\.3 GW/.test(s.summary)), ps.map(s => s.headline).join(' | '));
const all = ps.map(s => s.headline).concat(W.otherHeadlines(be));
check('every distinct headline reaches the AI', be.sources.every(s => all.includes(s.headline)), all.length + ' of ' + be.sources.length);
const gp = W.buildGeminiPrompt([be], ['BE', 'SPCX'], { BE: 'Energy', SPCX: 'Aerospace' });
check('Gemini prompt carries the 18% headline and the permit fact', /Jump 18%/.test(gp) && /4\.3 GW/.test(gp));
check('Gemini prompt has the FACTS rules (firmness, stated move, impact floor)',
  /FACTS/.test(gp) && /never inflate a filing/.test(gp) && /impactScore is at least 75/.test(gp));
const np = W.buildNIMPrompt([be], ['BE', 'SPCX'], { BE: 'Energy', SPCX: 'Aerospace' });
check('NIM prompt carries the other headlines + FACTS rules', /OTHER HEADLINES/.test(np) && /FACTS/.test(np) && /18%/.test(np));

// Merge: unrelated "Why did X jump on Monday" stories stay apart; rewordings still merge.
const ev = (id, tix, headlines, mins) => ({ id, candidateTickers: tix, sourceCount: headlines.length, ts: T - mins * 60000, sources: headlines.map((h, i) => src(h, mins + i)) });
const merged = W.mergeSimilarEvents([
  ev('a', ['BE', 'GOOGL'], ['Why Did Bloom Energy Stock Jump 18% On Monday?'], 0),
  ev('b', ['BE', 'GOOGL'], ['Why Did Palo Alto Stock Jump 10% On Monday?'], 5),
  ev('c', ['BE', 'GOOGL'], ['Why Did Alphabet Stock Jump 7% On Monday?'], 6),
  ev('d', ['BE', 'SPCX'], ['Bloom Energy soars 18% as SpaceX emerges as potential major customer'], 30),
]);
const beCard = merged.find(e => e.sources.some(s => /Bloom Energy Stock Jump 18%/.test(s.headline)));
check('Palo Alto / Alphabet movers no longer fold into the BE card',
  !beCard.sources.some(s => /Palo Alto|Alphabet/.test(s.headline)), beCard.sources.map(s => s.headline).join(' | '));
check('two takes on the same BE 18% story still merge',
  beCard.sources.some(s => /SpaceX emerges/.test(s.headline)));

async function testPipeline() {
  const titles = [
    'SpaceX and Tesla terminate merger talks',
    'Tesla slides 9.4% after officially ending talks with SpaceX over a merger',
    'Tesla ends talks to merge with SpaceX after failing to agree on terms',
  ];
  const tickers = Array.from({length: 34}, (_, i) => 'TEST' + i);
  const headlines = Array.from({length: 60}, (_, i) => `Company bulletin topic${i} notes${i} context${i}`);
  const articles = [...titles, ...headlines].map((headline, i) => ({
    feed: 'tt', headline, url: 'https://example.test/' + i, name: 'Fixture',
    ticker: i < titles.length ? 'TSLA' : tickers[i % tickers.length],
    ts: Date.now() - i * 60_000,
  }));
  const watched = ['TSLA', ...tickers];
  const kv = new Map(), calls = [];
  const env = {
    GEMINI_KEY: 'fixture',
    NEWSHUB_CACHE: {
      get: async k => kv.get(k),
      put: async (k, v) => kv.set(k, v),
    },
  };
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const model = new URL(url).pathname.split('/').pop().split(':')[0];
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const items = JSON.parse(prompt.split('\nEvents:\n')[1]);
    calls.push({ model, items });
    if (model === 'gemini-3.1-flash-lite'){
      return new Response('Quota exceeded: GenerateRequestsPerDay', {status: 429});
    }
    const verdicts = items.map(item => {
      const merger = item.sources.some(src => /merger/i.test(src.headline));
      return { id: item.id, primaryTicker: item.candidateTickers[0], summary: merger ? 'Tesla shares fell after merger talks ended.' : 'Company update.',
        sentiment: merger ? 'bear' : 'neutral', impactScore: merger ? 68 : 15 };
    });
    return Response.json({candidates: [{ content: {parts: [{ thought: true, text: 'Thinking' }, { text: JSON.stringify(verdicts) }]}}]});
  };
  try {
    const result = await W.runPipeline(env, {}, true, watched, {}, articles);
    const card = result.events.find(e => e.sources.some(s => s.headline === titles[0]));
    const mergerCalls = calls.filter(c => c.items.some(e => e.sources.some(s => s.headline === titles[0])));
    check('the merger goes first and is retried on a different model after the daily rate limit',
      calls[0].items[0].sources.some(s => s.headline === titles[0]) && mergerCalls.length === 2 &&
      mergerCalls[0].model !== mergerCalls[1].model);
    check('the recovered merger card is AI-analyzed, bearish and important',
      card?.aiAnalyzed && card.sentiment.label === 'bear' && card.impact.tier === 'important');
    check('the 35-ticker build stays within its existing 12-call budget', calls.length <= 12, calls.length);
    check('the healthy Lite fallback leaves the Summary model quota alone', !calls.some(c => c.model === 'gemini-2.5-flash'));
    check('a daily-limited model is skipped on the next build', await env.NEWSHUB_CACHE.get('quota_block:gemini-3.1-flash-lite') === '1');
    calls.length = 0;
    await W.runPipeline(env, {}, true, watched, {}, articles);
    check('the next build makes no calls to the cooled-down model', calls.length > 0 && !calls.some(c => c.model === 'gemini-3.1-flash-lite'));
  } finally {
    globalThis.fetch = fetch;
  }
}

testPipeline().then(() => {
  const failed = results.filter(r => !r).length;
  console.log(failed ? `\n${failed} FAILED` : `\nall ${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}).catch(err => { console.error(err); process.exitCode = 1; });

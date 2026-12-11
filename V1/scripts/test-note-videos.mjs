// Tests for a note's videos: js/modules/note-videos.js and the worker's
// YouTube search (workers/studyos-api/yt.js).
//
// The cases this file exists for:
//
//   "only videos the AI chose, from what YouTube returned"
//       The AI never invents a video: a pick is kept only when it names a
//       result of that concept's search. A concept with no good pick is left out.
//
//   "no Shorts, live streams or teasers"
//       Shorts and lives are dropped at the worker; under 2 minutes at the page.
//
//   "the general AI pick, not the notes model"
//       Two short asks with no files; Claude in the browser stays for notes.
//
// Every network call is stubbed at fetch. Run with:  node scripts/test-note-videos.mjs
let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => mem.delete(k),
};
globalThis.window = {
  STUDYOS_CONFIG: { cloudflare: { apiWorker: { baseUrl: 'https://api.test' } } },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
};
globalThis.CustomEvent = class { constructor(t, i) { this.type = t; this.detail = (i || {}).detail; } };

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const reply = (content) => json({ model: 'deepseek/free', choices: [{ message: { content }, finish_reason: 'stop' }] });
let calls = [];
let responder = () => json({});
globalThis.fetch = async (url, init = {}) => {
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  calls.push({ url: String(url), body });
  return responder({ url: String(url), body });
};

const yt = await import(new URL('../workers/studyos-api/yt.js', import.meta.url).href);
const ai = await import(new URL('../StudyOS/js/modules/ai.js', import.meta.url).href);
const nv = await import(new URL('../StudyOS/js/modules/note-videos.js', import.meta.url).href);
ai.setSleep(async () => {});
ai.saveSettings({ provider: 'orca', keys: { orca: 'orca_sk_x' }, baseUrl: { orca: 'https://orca.test/v1' },
  orcaPick: 'deepseek/free', orcaModels: { list: [
    { backend_key: 'deepseek/free', display_name: 'DeepSeek', provider_model_id: 'deepseek-web', routable: true, browser: true },
    { backend_key: 'claude/free', display_name: 'Claude', provider_model_id: 'claude-web', routable: true, browser: true },
  ], detectedAt: Date.now() } });

// ── The worker's parser ───────────────────────────────────────────────────
console.log('\nyt.parseResults');
const vr = (id, title, len, extra = {}) => ({ videoRenderer: {
  videoId: id, title: { runs: [{ text: title }] }, lengthText: len ? { simpleText: len } : undefined,
  viewCountText: { simpleText: '12,345 views' }, ownerText: { runs: [{ text: 'Prof X' }] },
  publishedTimeText: { simpleText: '2 years ago' },
  navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: extra.url || '/watch?v=' + id } } },
  detailedMetadataSnippets: [{ snippetText: { runs: [{ text: 'A ' }, { text: 'pipeline', bold: true }] } }],
  badges: extra.badges } });
const page = (items) => `<html><script>var ytInitialData = ${JSON.stringify({ contents: { a: { b: items } } })};</script></html>`;
const parsed = yt.parseResults(page([
  vr('AAAAAAAAAAA', 'Pipelining explained', '12:04'),
  vr('BBBBBBBBBBB', 'A short', '0:45', { url: '/shorts/BBBBBBBBBBB' }),
  vr('CCCCCCCCCCC', 'Live now', ''),
  vr('DDDDDDDDDDD', 'Live replay', '1:00:00', { badges: [{ metadataBadgeRenderer: { label: 'LIVE' } }] }),
  vr('AAAAAAAAAAA', 'Pipelining explained (dup)', '12:04'),
  vr('EEEEEEEEEEE', 'Hazards lecture', '1:02:03'),
]));
t('keeps real videos, in order', parsed.map((v) => v.id).join() === 'AAAAAAAAAAA,EEEEEEEEEEE', parsed.map((v) => v.id));
t('reads title, channel, duration, views, snippet', parsed[0].title === 'Pipelining explained' && parsed[0].channel === 'Prof X'
  && parsed[0].seconds === 724 && parsed[0].views === 12345 && parsed[0].snippet === 'A pipeline', parsed[0]);
t('h:mm:ss', parsed[1].seconds === 3723);
t('a page without data is no results', yt.parseResults('<html></html>').length === 0);

// ── findVideos ────────────────────────────────────────────────────────────
console.log('\nfindVideos');
const NOTE = '# Pipelining\nInstruction pipelining splits execution into stages. Hazards: data, control, structural. Forwarding fixes many data hazards.';
const results = {
  'cpu pipelining explained': [
    { id: 'P1xxxxxxxxx', title: 'Pipelining in CPUs', channel: 'Edu', seconds: 600, views: 1e6 },
    { id: 'P2xxxxxxxxx', title: 'Oil pipelines', channel: 'News', seconds: 300, views: 5e3 },
    { id: 'P3xxxxxxxxx', title: 'Pipelining in 30s', channel: 'Clip', seconds: 30, views: 9e6 },
  ],
  'pipeline hazards lecture': [
    { id: 'H1xxxxxxxxx', title: 'Pipeline hazards', channel: 'Uni', seconds: 3000, views: 2e5 },
  ],
};
responder = ({ url, body }) => {
  if (url.startsWith('https://api.test/yt/search')) {
    const q = new URL(url).searchParams.get('q');
    return json({ ok: true, videos: results[q] || [] });
  }
  const text = JSON.stringify(body.messages);
  if (text.includes('key concepts')) {
    return reply('```json\n' + JSON.stringify({ concepts: [
      { concept: 'Instruction pipelining', query: 'cpu pipelining explained' },
      { concept: 'Pipeline hazards', query: 'pipeline hazards lecture' },
      { concept: 'Forwarding', query: 'nothing matches this' },
    ] }) + '\n```');
  }
  return reply('```json\n' + JSON.stringify({ picks: [
    { concept: 'Instruction pipelining', ids: ['P1xxxxxxxxx', 'ZZZZZZZZZZZ'] },
    { concept: 'Pipeline hazards', ids: [] },
  ] }) + '\n```');
};
calls = [];
const status = [];
const out = await nv.findVideos({ text: NOTE, context: 'Computer Architecture', key: 'k', onStatus: (s) => status.push(s) });
const asks = calls.filter((c) => !c.url.includes('/yt/'));
t('two AI asks', asks.length === 2, asks.length);
t('the general pick, not Claude', asks.every((c) => c.body.model === 'deepseek/free'), asks.map((c) => c.body.model));
t('no files sent', !JSON.stringify(asks.map((c) => c.body.messages)).includes('"file"'));
t('the course name gives context', JSON.stringify(asks[0].body.messages).includes('Computer Architecture'));
t('one search per concept', calls.filter((c) => c.url.includes('/yt/search')).length === 3);
t('a teaser under 2 minutes is not offered', !JSON.stringify(asks[1].body.messages).includes('P3xxxxxxxxx'));
t('a concept with no results is not asked about', !JSON.stringify(asks[1].body.messages).includes('## Forwarding'));
t('only chosen, real videos are kept', JSON.stringify(out.concepts) === JSON.stringify([
  { concept: 'Instruction pipelining', videos: [{ id: 'P1xxxxxxxxx', title: 'Pipelining in CPUs', channel: 'Edu', seconds: 600 }] },
]), out.concepts);
t('says what it is doing', status.join('|').includes('YouTube'), status);

console.log('\nfindVideos: failures');
let e = await nv.findVideos({ text: 'short' }).catch((x) => x);
t('a note too short is refused before any ask', e instanceof Error && /too short/.test(e.message));
responder = ({ url, body }) => url.includes('/yt/') ? json({ ok: false, error: 'youtube 429' }, 502)
  : reply('```json\n{"concepts":[{"concept":"A","query":"a"}]}\n```');
e = await nv.findVideos({ text: NOTE }).catch((x) => x);
t('YouTube down: a clear error', e instanceof Error && /could not be searched/.test(e.message), e && e.message);
responder = ({ url, body }) => url.includes('/yt/') ? json({ ok: true, videos: results['cpu pipelining explained'] })
  : JSON.stringify(body.messages).includes('key concepts') ? reply('```json\n{"concepts":[{"concept":"A","query":"a"}]}\n```')
    : reply('```json\n{"picks":[{"concept":"A","ids":[]}]}\n```');
e = await nv.findVideos({ text: NOTE }).catch((x) => x);
t('nothing good enough: says so, saves nothing', e instanceof Error && /good match/.test(e.message), e && e.message);

console.log('\nfmtDuration');
t('m:ss and h:mm:ss', nv.fmtDuration(65) === '1:05' && nv.fmtDuration(3723) === '1:02:03');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

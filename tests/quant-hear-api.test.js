// quant-api, Phase 10 (A1-Priv docs/TradeHub/quant/phase-10.md): Iris's
// hearing, POST /ai/hear. A webm clip: Groq Whisper → Workers AI Whisper →
// Gemini audio; a WAV clip (the page's since 2026-12-22, MyList's way): Gemini
// first, Whisper after. Each rung failing in turn; all failing says what was
// tried; Gemini's context carries the watchlist, Whisper's prompt is one plain
// sentence; Whisper's silence and unsure segments dropped; noise made into
// words ("ATR, RSI, BRK, FB", "Tamara Keith, M.D.", "A.") taken as nobody
// speaking; a clip with too little voice asks nobody; the ledger counts
// each rung; bad bodies refused; the Orca key required. A REAL SQLite D1 with
// every migration, fake providers.
//
// Run: node tests/quant-hear-api.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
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
  return { sql, prepare: (q) => stmt(q), async batch(list) { sql.exec('BEGIN'); try { for (const s of list) await s.run(); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; } return []; } };
}

// Fake providers: P.plan[key] = answers used in order (the last repeats). key = host, or the Gemini model id.
const P = { calls: [], forms: [], bodies: [], plan: {}, reset() { this.calls.length = 0; this.forms.length = 0; this.bodies.length = 0; this.plan = {}; } };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), host = new URL(u).host, m = /models\/([\w.-]+):/.exec(u), key = m ? m[1] : host;
  P.calls.push(key);
  if (init.body instanceof FormData) P.forms.push(Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : { name: v.name, type: v.type, size: v.size }])));
  else if (init.body) P.bodies.push({ key, body: String(init.body) });
  const list = P.plan[key];
  if (!list || !list.length) return new Response('{"error":{"message":"unplanned ' + key + '"}}', { status: 500 });
  const a = list.length > 1 ? list.shift() : list[0];
  return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body || {}), { status: a.status || 200, headers: { 'content-type': 'application/json' } });
};
const GROQ = 'api.groq.com', FLASH = 'gemini-3.8-flash', LITE = 'gemini-3.5-flash-lite';

(async () => {
  const W = (await import(pathToFileURL(path.join(QA, 'worker.js')).href)).default;
  const H = await import(pathToFileURL(path.join(QA, 'lib', 'hear.js')).href);
  const KEY = 'orca_sk_test_hear_0123456789ab';
  const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');
  const NOW = Date.now();
  const mkEnv = async (keys = { GROQ_KEY: 'gk', GEMINI_KEY: 'gm' }) => {
    const env = { DB: realD1(), ALLOWED_KEYS: hash(KEY), ...keys };
    for (const [id, family, rank] of [[FLASH, 'flash', 0], [LITE, 'flash-lite', 0]]) {
      await env.DB.prepare('INSERT INTO models (provider, id, family, rank, caps, limits, spent, state, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('gemini', id, family, rank, JSON.stringify({ audio: null }), JSON.stringify({ rpd: 100 }), JSON.stringify({}), 'ok', NOW).run();
    }
    return env;
  };
  const call = async (env, body, { key = KEY } = {}) => {
    const r = await W.fetch(new Request('https://quant-api.test/ai/hear', { method: 'POST', headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, { waitUntil() {} });
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch (e) {}
    return { status: r.status, body: j };
  };
  const usage = async (env) => Object.fromEntries(((await env.DB.prepare('SELECT service, n FROM usage').all()).results || []).map((r) => [r.service, r.n]));
  const CLIP = { audio: Buffer.from('fake opus bytes, about a second of Tony').toString('base64'), mime: 'audio/webm;codecs=opus', watchlist: ['NVDA', 'AMD', 'pltr', 'bad sym!', 'SPY'] };
  const gemText = (t) => ({ candidates: [{ content: { parts: [{ text: t }], role: 'model' }, finishReason: 'STOP' }] });
  let env, r;

  console.log('\nThe pieces');
  ok('the hint lists the trading terms and the watchlist (cleaned, upper case)', /VWAP/.test(H.hint(CLIP.watchlist)) && /Tickers: NVDA, AMD, PLTR, SPY\./.test(H.hint(CLIP.watchlist)), H.hint(CLIP.watchlist));
  ok('the hint stays short (Whisper reads about 224 tokens of it)', H.hint(Array.from({ length: 200 }, (_, i) => 'T' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)))).length <= 700);
  ok('the clip type → the extension Groq reads the format from', H.extOf('audio/webm;codecs=opus') === 'webm' && H.extOf('audio/ogg') === 'ogg' && H.extOf('audio/mp4') === 'm4a' && H.extOf('audio/wav') === 'wav' && H.extOf('video/webm') === null && H.extOf('') === null);
  ok('Whisper: segments it is sure were silence are dropped ("Thank you." over silence)', H.whisperText({ text: 'Is NVDA a buy? Thank you.', segments: [{ text: ' Is NVDA a buy?', no_speech_prob: 0.02 }, { text: ' Thank you.', no_speech_prob: 0.93 }] }) === 'Is NVDA a buy?');
  ok('...a plain answer (no segments) is its text', H.whisperText({ text: '  Debrief me. ' }) === 'Debrief me.' && H.whisperText(null) === '');

  console.log('\nThe chain');
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: 'Is NVDA a buy here?', segments: [{ text: 'Is NVDA a buy here?', no_speech_prob: 0.01 }] } }];
  r = await call(env, CLIP);
  ok('Groq Whisper answers first', r.status === 200 && r.body.text === 'Is NVDA a buy here?' && r.body.provider === 'groq' && r.body.model === H.GROQ_MODEL && r.body.tried.length === 0, JSON.stringify(r.body));
  const f = P.forms[0] || {};
  ok('...sent as a file named for its format, English, the hint as the prompt', f.file && f.file.name === 'speech.webm' && f.file.type === 'audio/webm' && f.file.size > 10 && f.model === 'whisper-large-v3' && f.language === 'en' && f.response_format === 'verbose_json' && f.prompt === H.WHISPER_PROMPT && !/Terms:|Tickers:|AMD|SPY/.test(f.prompt), JSON.stringify(f));
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: 'Show me held catalysts.', segments: [{ text: 'Show me held catalysts.', no_speech_prob: 0.01 }] } }];
  r = await call(env, { ...CLIP, tab: 'catalysts' });
  ok('2026-12-23: the tab Tony is on leads the prompt as one sentence (no list), the full Whisper model', P.forms[0].prompt === 'I am on the Catalysts tab. ' + H.WHISPER_PROMPT && P.forms[0].model === 'whisper-large-v3' && r.body.text === 'Show me held catalysts.', JSON.stringify(P.forms[0].prompt));
  ok('...a tab id is cleaned (letters only, capped); none: the plain prompt', H.whisperPrompt('<b>x</b>"; DROP') === 'I am on the B X B DROP tab. ' + H.WHISPER_PROMPT && H.whisperPrompt('') === H.WHISPER_PROMPT && H.whisperPrompt('a'.repeat(99)).length < 30 + 30 + H.WHISPER_PROMPT.length);
  ok('...the prompt written back over noise is taken as nobody speaking; an ask using its words is kept',
    H.invented(H.whisperPrompt('catalysts'), { speechMs: 3000, prompt: H.whisperPrompt('catalysts') }) && H.invented(H.WHISPER_PROMPT, { speechMs: 4000 })
    && !H.invented('Show me the held catalysts.', { speechMs: 1200 }) && !H.invented('Iris, show me the held catalysts and the news.', { speechMs: 2000 }) && !H.invented('Put NVDA on the five minute chart with VWAP and the RSI.', { speechMs: 2600 }));
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: 'Is NVDA a buy here?', segments: [{ text: 'Is NVDA a buy here?', no_speech_prob: 0.01 }] } }];
  r = await call(env, CLIP);
  ok('...one call counted on its own ledger line (apart from Groq\'s chat)', (await usage(env))['whisper-groq'] === 1 && !(await usage(env)).groq);

  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ status: 429, body: { error: { message: 'rate limit' } } }];
  P.plan[FLASH] = [{ body: gemText('What changed?') }];
  r = await call(env, CLIP);
  ok('Groq refusing, Workers AI not set up: Gemini audio hears it', r.status === 200 && r.body.text === 'What changed?' && r.body.provider === 'gemini' && r.body.model === FLASH, JSON.stringify(r.body));
  ok('...what was tried says why each rung was passed', r.body.tried.map((t) => t.provider + ':' + t.why).join('|') === 'groq:HTTP 429|workersai:Workers AI hearing is not set up (HEAR_URL / HEAR_SECRET)', JSON.stringify(r.body.tried));
  const gb = JSON.parse((P.bodies.find((b) => b.key === FLASH) || {}).body || '{}');
  const parts = (gb.contents || [])[0] ? gb.contents[0].parts : [];
  ok('...Gemini got the audio inline (type without its codec) and the transcribe instruction', parts.some((p) => p.inline_data && p.inline_data.mime_type === 'audio/webm' && p.inline_data.data === CLIP.audio) && /Transcribe/.test(JSON.stringify(gb.systemInstruction)), JSON.stringify(gb).slice(0, 300));
  const row = await env.DB.prepare("SELECT caps FROM models WHERE provider = 'gemini' AND id = ?").bind(FLASH).first();
  ok('...and Gemini learned it can do audio (Phase 9\'s ladder bookkeeping)', JSON.parse(row.caps).audio === true, row.caps);

  env = await mkEnv({ GROQ_KEY: 'gk', GEMINI_KEY: 'gm', AI: { run: async (model, input) => { P.calls.push('ai:' + model); P.wai = input; return { text: 'Debrief me.', segments: [{ text: 'Debrief me.', no_speech_prob: 0.1 }] }; } } }); P.reset();
  P.plan[GROQ] = [{ status: 500 }];
  r = await call(env, CLIP);
  ok('Groq down, Workers AI bound: Workers AI Whisper hears it', r.status === 200 && r.body.text === 'Debrief me.' && r.body.provider === 'workersai' && P.calls.includes('ai:@cf/openai/whisper-large-v3-turbo') && P.wai.audio === CLIP.audio && /NVDA/.test(P.wai.initial_prompt), JSON.stringify(r.body));
  ok('...each rung counted', (await usage(env))['whisper-groq'] === 1 && (await usage(env))['whisper-workersai'] === 1, JSON.stringify(await usage(env)));

  // Account 3 (A1 workers3/quant-hear): quant-api has no AI binding; it calls the hearing worker with the shared key.
  const HEAR = 'quant-hear.test.workers.dev';
  env = await mkEnv({ GROQ_KEY: 'gk', GEMINI_KEY: 'gm', HEAR_URL: 'https://' + HEAR + '/', HEAR_SECRET: 'hs_test_123' }); P.reset();
  P.plan[GROQ] = [{ status: 500 }];
  P.plan[HEAR] = [{ body: { ok: true, text: 'What changed?', segments: [{ text: 'What changed?', no_speech_prob: 0.05 }] } }];
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { if (String(url).includes(HEAR)) seen.push({ url: String(url), key: new Headers(init.headers || {}).get('x-hear-key'), body: JSON.parse(init.body) }); return realFetch(url, init); };
  r = await call(env, CLIP);
  globalThis.fetch = realFetch;
  ok('Groq down: the account 3 hearing worker hears it (Workers AI there, not on quant-api)', r.status === 200 && r.body.text === 'What changed?' && r.body.provider === 'workersai' && !env.AI, JSON.stringify(r.body));
  ok('...asked at /whisper with the shared key, the clip and the hint (no trailing-slash doubling)', seen.length === 1 && seen[0].url === 'https://' + HEAR + '/whisper' && seen[0].key === 'hs_test_123' && seen[0].body.audio === CLIP.audio && /NVDA/.test(seen[0].body.initial_prompt));
  env = await mkEnv({ GROQ_KEY: 'gk', GEMINI_KEY: 'gm', HEAR_URL: 'https://' + HEAR, HEAR_SECRET: 'hs_test_123' }); P.reset();
  P.plan[GROQ] = [{ status: 500 }];
  P.plan[HEAR] = [{ status: 502, body: { ok: false, error: '4006: daily free allocation of neurons used up' } }];
  P.plan[FLASH] = [{ body: gemText('Debrief me.') }];
  r = await call(env, CLIP);
  ok('...account 3\'s allowance spent: its why is said, and Gemini hears it', r.status === 200 && r.body.provider === 'gemini' && /neurons used up \(HTTP 502\)/.test(r.body.tried[1].why), JSON.stringify(r.body.tried));

  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ status: 500 }]; P.plan[FLASH] = [{ status: 429, body: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }]; P.plan[LITE] = [{ status: 503 }];
  r = await call(env, CLIP);
  ok('every rung failing: 503, what was tried for each, never a made-up transcript', r.status === 503 && r.body.ok === false && /nothing could transcribe/.test(r.body.error) && r.body.tried.map((t) => t.provider).join() === 'groq,workersai,gemini' && /gemini-3\.8-flash/.test(r.body.tried[2].why) && !('text' in r.body), JSON.stringify(r.body));

  env = await mkEnv({}); P.reset();
  r = await call(env, CLIP);
  ok('no key for any rung: 503 that says so', r.status === 503 && r.body.tried.map((t) => t.why).join('|') === 'no GROQ_KEY|Workers AI hearing is not set up (HEAR_URL / HEAR_SECRET)|no GEMINI_KEY' && P.calls.length === 0, JSON.stringify(r.body));

  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: 'Thank you.', segments: [{ text: 'Thank you.', no_speech_prob: 0.95 }] } }];
  r = await call(env, CLIP);
  ok('nobody spoke: an empty transcript from the first rung (no other rung is spent on silence)', r.status === 200 && r.body.text === '' && r.body.provider === 'groq' && P.calls.length === 1);

  console.log('\nThe code review\'s findings (2026-11-15)');
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ status: 500 }];
  P.plan[FLASH] = [{ status: 400, body: '{"error":{"message":"Unsupported MIME type: audio/webm"}}' }];
  P.plan[LITE] = [{ body: gemText('Debrief me.') }];
  r = await call(env, CLIP);
  const capsAfter = JSON.parse((await env.DB.prepare("SELECT caps FROM models WHERE provider = 'gemini' AND id = ?").bind(FLASH).first()).caps);
  ok('a model refusing the clip\'s format does not lose its "can hear" for good (the next rung hears it)', r.status === 200 && r.body.text === 'Debrief me.' && capsAfter.audio !== false, JSON.stringify({ body: r.body, capsAfter }));
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ status: 500 }];
  P.plan[FLASH] = [{ body: { candidates: [{ content: { parts: [], role: 'model' }, finishReason: 'STOP' }] } }];
  r = await call(env, CLIP);
  const hFlash = await env.DB.prepare('SELECT ok, fails FROM provider_health WHERE provider = ?').bind('gemini:' + FLASH).first();
  ok('Gemini hearing silence: text "" (not a failure, not a 503, not counted against the model)', r.status === 200 && r.body.text === '' && r.body.provider === 'gemini' && hFlash && hFlash.ok === 1, JSON.stringify({ body: r.body, hFlash }));
  env = await mkEnv(); P.reset();
  await env.DB.prepare("DELETE FROM models WHERE provider = 'gemini'").run();
  P.plan[GROQ] = [{ status: 500 }];
  P.plan['generativelanguage.googleapis.com'] = [{ status: 500 }];
  r = await call(env, CLIP);
  ok('Google\'s model list failing: still a 503 listing every rung (Groq\'s why kept)', r.status === 503 && r.body.tried.map((t) => t.provider).join() === 'groq,workersai,gemini' && r.body.tried[0].why === 'HTTP 500' && /model list/.test(r.body.tried[2].why), JSON.stringify(r.body));

  console.log('\nHeard like MyList, and no invented words (2026-12-22)');
  const WAV = { ...CLIP, mime: 'audio/wav', speechMs: 1800 };
  ok('the order: Gemini first for WAV, Whisper first for webm', H.rungsFor('wav').map((x) => x[0]).join() === 'gemini,groq,workersai' && H.rungsFor('webm').map((x) => x[0]).join() === 'groq,workersai,gemini' && H.rungsFor('wav', 'fast').map((x) => x[0]).join() === 'groq,workersai,gemini');
  env = await mkEnv(); P.reset();
  P.plan[FLASH] = [{ body: gemText('Put TSLA in set two.') }];
  r = await call(env, WAV);
  const gw = JSON.parse((P.bodies.find((b) => b.key === FLASH) || {}).body || '{}'), sys = JSON.stringify(gw.systemInstruction || {});
  ok('a WAV clip: Gemini hears it first, no Whisper call', r.status === 200 && r.body.text === 'Put TSLA in set two.' && r.body.provider === 'gemini' && P.calls[0] === FLASH && !P.calls.includes(GROQ), JSON.stringify({ body: r.body, calls: P.calls }));
  ok('...told who speaks, the watchlist as context only, never to write a term not heard, and nothing for noise', /Tony speaking/.test(sys) && /NVDA, AMD, PLTR, SPY/.test(sys) && /Never write a term or ticker/.test(sys) && /write nothing at all/.test(sys) && (gw.contents[0].parts || []).some((x) => x.inline_data && x.inline_data.mime_type === 'audio/wav'), sys.slice(0, 400));
  env = await mkEnv(); P.reset();
  P.plan[FLASH] = [{ status: 429, body: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }]; P.plan[LITE] = [{ status: 503 }];
  P.plan[GROQ] = [{ body: { text: 'Debrief me.', segments: [{ text: 'Debrief me.', no_speech_prob: 0.02, avg_logprob: -0.2, compression_ratio: 1.1 }] } }];
  r = await call(env, WAV);
  ok('...Gemini spent: Groq Whisper hears the WAV', r.status === 200 && r.body.text === 'Debrief me.' && r.body.provider === 'groq' && P.forms[0].file.name === 'speech.wav', JSON.stringify(r.body));
  env = await mkEnv(); P.reset();
  r = await call(env, { ...WAV, speechMs: 120 });
  ok('a clip with too little voice (a click, a cough): text "", nobody asked, nothing counted', r.status === 200 && r.body.text === '' && P.calls.length === 0 && !Object.keys(await usage(env)).length, JSON.stringify(r.body));
  const junk = [['ATR, RSI, BRK, FB, WINTS.', 1800], ['TAMARA KEITH, M.D. TAMARA KEITH, M.D.', 1800], ['A.', 900], ['Thank you.', 400], ['Subtitles by the Amara.org community', 2000], ["Iris, show me today's VWAP for TSLA.", 400]];
  const keep = [['Add RSI and ATR to the chart.', 1800], ['NVDA and AMD', 900], ['NVDA', 500], ['Thank you.', 1200], ['Is NVDA a buy here?', 1600], ["Iris, show me today's VWAP for TSLA.", 1800], ['Put Tesla in set two, then add the RSI and the ATR to every chart in set two please.', 2600]];
  const wlj = ['NVDA', 'AMD', 'FB', 'BRK.B'];
  ok('noise made into words is caught: ' + junk.map((x) => x[0]).join(' | '), junk.every(([t, ms]) => H.invented(t, { watchlist: wlj, speechMs: ms })), junk.filter(([t, ms]) => !H.invented(t, { watchlist: wlj, speechMs: ms })).join(' | '));
  ok('...real asks are kept: ' + keep.map((x) => x[0]).join(' | '), keep.every(([t, ms]) => !H.invented(t, { watchlist: wlj, speechMs: ms })), keep.filter(([t, ms]) => H.invented(t, { watchlist: wlj, speechMs: ms })).join(' | '));
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: 'ATR, RSI, NVDA, AMD.', segments: [{ text: 'ATR, RSI, NVDA, AMD.', no_speech_prob: 0.3, avg_logprob: -0.4 }] } }];
  r = await call(env, { ...CLIP, speechMs: 900 });
  ok('Whisper writing its terms back: text "" (nobody spoke), what it wrote kept for the log', r.status === 200 && r.body.text === '' && /ATR, RSI/.test(r.body.dropped), JSON.stringify(r.body));
  ok('Whisper segments it is unsure of are dropped (low log-probability, repeating text, likely silence)', H.whisperText({ segments: [{ text: 'Chart NVDA.', no_speech_prob: 0.05, avg_logprob: -0.3, compression_ratio: 1.2 }, { text: 'Tamara Keith.', no_speech_prob: 0.6, avg_logprob: -0.9 }, { text: 'la la la la', avg_logprob: -0.3, compression_ratio: 3.1 }, { text: 'mumble', avg_logprob: -1.4 }] }) === 'Chart NVDA.');

  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: 'Debrief me.', segments: [{ text: 'Debrief me.', no_speech_prob: 0.02, avg_logprob: -0.2 }] } }];
  r = await call(env, { ...WAV, prefer: 'fast' });
  ok('Fast hearing chosen: a WAV goes to Whisper first, Gemini untouched', r.status === 200 && r.body.provider === 'groq' && !P.calls.includes(FLASH), JSON.stringify({ body: r.body, calls: P.calls }));

  // Voice the first engine made nothing of is asked of the next one, once (2026-12-24).
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: '', segments: [] } }];
  P.plan[FLASH] = [{ body: { candidates: [{ content: { parts: [{ text: 'Show me the VIX chart.' }] }, finishReason: 'STOP' }] } }];
  r = await call(env, { ...WAV, prefer: 'fast', speechMs: 1500 });
  ok('Whisper heard nothing over 1.5 s of voice: the next engine is asked', r.status === 200 && r.body.text === 'Show me the VIX chart.' && r.body.tried.some((x) => /heard no words/.test(x.why)), JSON.stringify({ body: r.body, calls: P.calls }));
  env = await mkEnv(); P.reset();
  P.plan[GROQ] = [{ body: { text: '', segments: [] } }];
  r = await call(env, { ...WAV, prefer: 'fast', speechMs: 300 });
  ok('...a short sound is believed: nobody else is asked', r.status === 200 && r.body.text === '' && P.calls.length === 1, JSON.stringify({ body: r.body, calls: P.calls }));

  env = await mkEnv(); env.HEAR_GEMINI_MS = '60'; P.reset();
  const realF = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes(FLASH) ? new Promise(() => {}) : realF(url, init));
  P.plan[GROQ] = [{ body: { text: 'Debrief me.', segments: [{ text: 'Debrief me.', no_speech_prob: 0.02, avg_logprob: -0.2 }] } }];
  r = await call(env, WAV);
  globalThis.fetch = realF;
  ok('Accurate hearing with Gemini slow: past its wait, Whisper answers (never 40 s)', r.status === 200 && r.body.provider === 'groq' && /no answer in/.test(r.body.tried[0].why), JSON.stringify(r.body));

  console.log('\nRefused');
  env = await mkEnv(); P.reset();
  ok('no Orca key → 401', (await call(env, CLIP, { key: null })).status === 401);
  ok('no audio → 400', (await call(env, { mime: 'audio/webm' })).status === 400);
  ok('not base64 → 400', (await call(env, { audio: 'not base64!!', mime: 'audio/webm' })).status === 400);
  ok('not an audio type → 400', (await call(env, { audio: CLIP.audio, mime: 'video/mp4' })).status === 400);
  ok('a clip past the cap → 413', (await call(env, { audio: 'A'.repeat(H.AUDIO_MAX + 10), mime: 'audio/webm' })).status === 413);
  ok('...none of them reached a provider', P.calls.length === 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

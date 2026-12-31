// Tony talks over Iris in the real page (2026-12-31): Chrome's real audio path, a microphone this test plays into, and a real
// sounding reply that also leaks back into it, as a speaker does. A1-Priv TradeHub/iris/barge.js, voice.js cutIn;
// docs/TradeHub/iris/README.md "Talking over Iris". Run: node tests/live/tradehub-iris-cut-in.live.js   (own CDP_PORT; about 45 s)
'use strict';
process.env.CDP_EXTRA_ARGS = ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'].join('\n');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? '  ok   ' : '  FAIL ') + n + (!c && x !== undefined ? '  -> ' + x : '')); };
// Eight seconds of a voice-like tone (syllables and gaps) as a WAV: every sentence of the reply sounds like this.
function wav(sec = 8, rate = 16000) {
  const n = sec * rate, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const t = i / rate, syl = Math.max(0, Math.sin(t * 2 * Math.PI * 3)); b.writeInt16LE(Math.round(Math.sin(t * 2 * Math.PI * 180) * syl * 14000), 44 + i * 2); }
  return b.toString('base64');
}
const MIC = `;(function(){ var md=navigator.mediaDevices; if(!md) return; window.__leak=0;
  md.getUserMedia=function(){ var c=new AudioContext(), d=c.createMediaStreamDestination(), o=c.createOscillator(), g=c.createGain(), l=c.createOscillator(), lg=c.createGain(), n=c.createBufferSource(), nb=c.createBuffer(1,c.sampleRate,c.sampleRate), ng=c.createGain(), i, x=nb.getChannelData(0);
    for(i=0;i<x.length;i++) x[i]=Math.random()*2-1; n.buffer=nb; n.loop=true; ng.gain.value=0.003; n.connect(ng); ng.connect(d); n.start();
    o.frequency.value=220; g.gain.value=0; o.connect(g); g.connect(d); o.start(); l.frequency.value=180; lg.gain.value=0; l.connect(lg); lg.connect(d); l.start();
    window.__me=function(v){ g.gain.setTargetAtTime(v*1.41,c.currentTime,0.01); };
    // What the speaker gives back: the reply's loudness now, times its volume, times the leak.
    var t=setInterval(function(){ var v=window.__voice; if(!v) return; lg.gain.setTargetAtTime(v.level()/4*1.41*window.__leak*(window.__vol==null?1:window.__vol),c.currentTime,0.005); },15);
    d.stream.getAudioTracks()[0].addEventListener('ended',function(){clearInterval(t);}); return Promise.resolve(d.stream); };
  var gp=AudioParam.prototype, st=gp.setTargetAtTime; gp.setTargetAtTime=function(v,at,tc){ if(tc===0.012){ window.__vol=v; (window.__ducks=window.__ducks||[]).push(v); } return st.apply(this,arguments); }; })();`;
(async () => {
  const api = quantApi(), base = api.mock.handle.bind(api.mock), sound = wav();
  api.state.iris.plan = []; api.state.ai.heard = ['read me my alerts'];
  const said = [];
  const c = await connect({ mock: { ...api.mock, handle: (r) => { if (r.url.includes('/v1/audio/speech') && r.method === 'POST') { const b = JSON.parse(r.postData || '{}'); said.push(b.input); return { json: { format: 'wav', engine: b.model === 'aura' ? 'aura' : 'edge', audio: sound, words: [[0, 0.3, 'x']] } }; } return base(r); } } });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + MIC });
  const { js, until, size, boot, tab } = driver(c);
  await size(1400, 950); await boot({ quant: true, watchlist: ['NVDA', 'AMD'] }); await tab('market');
  ok('the page is up with Iris on it', await until(`document.querySelector('[data-nq-mic]')`, 9000));
  await js(`import('./TradeHub/iris/voice.js').then(async function(m){ var a=(await import('./TradeHub/iris/app.js')).getNeoApp(); var v=m.getVoice(a); window.__v=v; window.__voice=v.speaker; v.settings.set({chimes:false}); }); return 1;`);
  await until(`!!window.__v`, 4000);
  const mode = () => js(`return window.__v.state().mode;`), is = (m, ms = 6000) => until(`window.__v.state().mode === ${JSON.stringify(m)}`, ms);
  const talk = async (ms = 1200, v = 0.05) => { await js(`window.__me(${v}); return 1;`); await sleep(ms); await js(`window.__me(0); return 1;`); };
  const asked = () => (api.posted.iris || []).filter((b) => b.manifest || api.state.iris.manifests).map((b) => String(b.text).split('\n').pop());
  const reply = (t) => [{ type: 'text', text: t }, { type: 'done', ok: true, text: t }];
  const LONG = 'Here is the first part of it. And here comes the second part of it.';
  api.state.iris.plan.push(reply(LONG), reply('All done now.'));
  await js(`window.__v.talk(); return 1;`); await is('listening'); await talk();
  ok('she answers aloud', await is('speaking', 12000), await mode());
  await js(`window.__leak=0.03; return 1;`);
  await sleep(3500);
  ok('her own voice in the microphone never stops her (3.5 s, a speaker that leaks)', (await mode()) === 'speaking', await mode());
  api.state.ai.heard = ['no, just the last one'];
  const t0 = Date.now(); await js(`window.__me(0.05); return 1;`);
  const cut = await until(`window.__v.state().mode === 'listening'`, 3000), took = Date.now() - t0;
  ok('talking over her: she stops and listens within a second', cut && took < 1000 && !(await js(`return window.__v.speaker.busy();`)), took + ' ms ' + (await mode()));
  console.log('       (' + took + ' ms, turned down first: ' + (await js(`return JSON.stringify(window.__ducks||[]);`)) + ')');
  await sleep(900); await js(`window.__me(0); return 1;`);
  for (let i = 0; i < 40 && !asked().includes('no, just the last one'); i++) await sleep(150);
  ok('...and what he said is asked', asked().includes('no, just the last one'), JSON.stringify(asked()));
  const note = String((api.posted.iris || []).slice(-1)[0].text);
  ok('...with a word that he cut in', /cut in while you were telling him/.test(note), note.slice(0, 300));
  ok('she answers that too', await is('speaking', 9000), await mode());
  await js(`window.__v.stop(); return 1;`); await sleep(300);
  ok('End: everything is off', (await mode()) === 'off' && !(await js(`return window.__v.state().micOn;`)));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Tony's Typewriter window inside the real TaskHub shell, with fake Firestore.
// Run with a fresh CDP_PORT: node tests/live/notebook-typewriter-taskhub.live.js
'use strict';
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');
const BASE = 'https://anthonyn99.github.io/A1/';
async function until(js, expr, tries = 80) {
  for (let i = 0; i < tries; i++) { if (await js(expr)) return true; await sleep(250); }
  return false;
}
async function main() {
  const c = await connect({ mock: firebaseMock() });
  const js = expr => evalJs(c, expr);
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: BASE + 'Shared/tni.js' }); await sleep(400);
    const t = Date.now() - 60000;
    const page = { id:'e_1_alpha', title:'Typewriter shell check', template:'page', created:t, updated:t,
      tags:[], data:{html:'<p>Writing in TaskHub.</p>',attachments:[]}, rev:1 };
    const seed = { 'dashboards/tony_journal': { _order:[page.id], activeId:page.id, savedAt:t, e_e_1_alpha:page } };
    await js(`localStorage.setItem('td6_mainDash','tony'); localStorage.setItem('a1b_disabled','1');
      sessionStorage.setItem('__fakefs_docs', ${JSON.stringify(JSON.stringify(seed))}); 1`);
    await c.send('Page.navigate', { url: BASE + 'index.html' });
    if (!(await until(js, '!!window._tonyNav', 120))) throw Error('TaskHub did not boot');
    await js("document.getElementById('th-boot-loader')?.remove(); window._tonyNav('brainstormjournal'); 1");
    if (!(await until(js, "!!document.querySelector('#tj-page-area') && !!window.Notebook?.typewriter && !!window._docxCtxs?.find(c => c.app === 'tj')", 120))) throw Error('Tony journal did not open');
    await js("window.Notebook.typewriter.set('tj', true); 1"); await sleep(400);
    await js("document.querySelector('#tj-page-area .nbtw-full').click(); 1"); await sleep(300);
    const hidden = await js("getComputedStyle(document.getElementById('tony-app-nav')).visibility === 'hidden'");
    if (!hidden) throw Error('TaskHub program buttons overlap the Typewriter controls');
    console.log('  ok   TaskHub program buttons hide in Typewriter full-window mode');
    await c.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
    await c.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
    const restored = await js("window.Notebook.typewriter.isOn('tj') && !document.querySelector('#tj-page-area.nbtw-window') && getComputedStyle(document.getElementById('tony-app-nav')).visibility !== 'hidden'");
    if (!restored) throw Error('Escape did not restore TaskHub while keeping Typewriter mode');
    console.log('  ok   Escape restores TaskHub controls and keeps Typewriter mode');
  } finally { c.ws.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

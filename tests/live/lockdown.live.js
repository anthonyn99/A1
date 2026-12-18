// lockdown.html in a real browser, over the real worker code (in-memory D1 and
// KV, tests/lockdown-db.mjs): set the passcode, lock, unlock, lock and unlock
// everything, wrong passcode, hint, reset, change, Windows Hello (a virtual
// authenticator with prf), rename, remove, the connector, the links Claude Code
// opens, the lock server down, and a phone-sized layout.
//
// Run: node tests/live/lockdown.live.js   (CDP_ALLOW_FONTS=1 for true screenshots)
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9391';   // its own browser, closed at the end
const fs = require('fs');
const { connect, evalJs, sleep, shotPath } = require('./cdp.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const URL_ = 'https://anthonyn99.github.io/A1/lockdown.html';
const HOST = 'https://taskhub-reminders.av1.workers.dev';
const PC = 'homepc-0001', LAP = 'laptop-0002', PW = 'correct horse 9', PW2 = 'another horse 7';

(async () => {
  const db = await import('../lockdown-db.mjs');
  const w = await db.makeWorker();
  const mails = [];
  globalThis.fetch = async (u, o) => { mails.push(JSON.parse((o && o.body) || '{}')); return new Response('{"messageId":"stub"}', { status: 201 }); };
  let down = false; const calls = [];
  const mock = {
    patterns: [HOST + '/*'],
    handle(q) {
      const path = q.url.slice(HOST.length);
      if (q.method === 'OPTIONS') return { status: 204, text: '' };
      calls.push(q.method + ' ' + path);
      if (down) return { status: 503, text: 'down' };
      const h = {}; for (const k in q.headers) if (/^(content-type|x-a1-pass|origin)$/i.test(k)) h[k] = q.headers[k];
      return w.raw(path, { method: q.method, headers: h, body: q.method === 'GET' ? undefined : q.postData }).then(async (r) => ({ status: r.status, text: await r.text() }));
    },
  };
  // Guardian's status call is answered synchronously by cdp.js, so hand it the records here.
  const { handle } = mock;
  let status = null;
  const refreshStatus = async () => { status = await (await w.raw('/auth/journal/status-many', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locks: [{ journal: 'applock', entryId: 'tony_claude' }] }) })).json(); };
  mock.handle = (q) => {
    if (!q.url.startsWith(HOST)) return null;
    if (q.url.includes('/auth/journal/status-many')) return { json: status };
    const r = handle(q);
    return r.then ? r.then(async (v) => { await refreshStatus(); return v; }) : r;
  };
  await refreshStatus();
  const pcPass = db.pass('tony', 'pc');
  await w.call('/lockdown/enroll', { id: PC, name: 'Home PC' }, pcPass);
  await w.call('/lockdown/enroll', { id: LAP, name: 'Laptop' }, pcPass);

  const c = await connect({ mock });
  const ev = (s) => evalJs(c, s);
  await c.send('Page.enable'); await c.send('Runtime.enable');
  const errors = [];
  c.ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(d.params.exceptionDetails).slice(0, 300)); });
  await c.send('WebAuthn.enable');
  await c.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{ if(!localStorage.getItem('gd.pass')) localStorage.setItem('gd.pass', ${JSON.stringify(db.pass('tony'))}); }catch(e){}` });

  const until = async (s, ms = 6000) => { const t = Date.now(); for (;;) { const v = await ev(s); if (v || Date.now() - t > ms) return v; await sleep(100); } };
  const go = async (hash = '') => { await c.send('Page.navigate', { url: 'about:blank' }); await sleep(150); await c.send('Page.navigate', { url: URL_ + hash }); return until(`!!document.querySelector('.sum,.empty button')`); };
  const text = () => ev(`document.getElementById('main') ? document.getElementById('main').innerText : ''`);
  const card = (id) => ev(`const e = document.querySelector('li[data-device="${id}"]'); return e ? e.innerText.replace(/\\s+/g, ' ') : '';`);
  const press = (t, scope = 'body') => ev(`const b = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button')].find(x => x.textContent.trim() === ${JSON.stringify(t)}); if (!b || b.disabled) return false; b.click(); return true;`);
  const SR = `(document.querySelector('guardian-lock') || {}).shadowRoot`;
  const gText = () => ev(`const s = ${SR}; return s ? s.querySelector('.ov') ? s.querySelector('.ov').innerText : '' : '';`);
  const gPress = async (re) => { const ok_ = await until(`const s = ${SR}; const b = s && [...s.querySelectorAll('button')].find(x => ${re}.test(x.textContent.trim())); if (!b || b.disabled) return false; b.click(); return true;`); await sleep(150); return ok_; };
  const gFill = (vals) => ev(`const i = [...${SR}.querySelectorAll('.ov input')]; ${JSON.stringify(vals)}.forEach((v, n) => { if (v !== null) i[n].value = v; }); return i.length;`);
  const gone = () => until(`const s = ${SR}; return !s || !s.querySelector('.ov');`);
  const toast = (re) => until(`const t = document.getElementById('toast'); return !t.hidden && ${re}.test(t.textContent);`);
  const shot = async (name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(shotPath(name), Buffer.from(r.result.data, 'base64')); console.log('  shot ' + shotPath(name)); };
  const st = async () => (await w.call('/lockdown/state', null, undefined, 'GET')).body;

  console.log('\nFirst visit');
  await go();
  ok('it asks for a passcode before anything else', /Set your passcode/.test(await text()), await text());
  ok('it lists both computers and phone + web', /Home PC/.test(await text()) && /Laptop/.test(await text()) && /Phone \+ web/.test(await text()));
  await shot('lockdown-first');
  await press('Set passcode'); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  ok('Guardian says what the password is for', /whenever a device is unlocked/.test(await gText()), await gText());
  await gFill(['short', 'short', '']); await gPress('/^Set password$/');
  ok('a short passcode is refused', /at least 8/.test(await gText()), await gText());
  await gFill([PW, PW, 'the horse']); await gPress('/^Set password$/');
  ok('the passcode is set on the server', await until(`window.Guardian.status('tony_claude').hasLock === true`) && (await st()).hasPasscode);
  ok('biometrics are offered', await gPress('/^Register Windows Hello$/'));
  ok('the unlock token is kept, encrypted', await until(`!!localStorage.getItem('a1.lockdown.bio')`) && !(await ev(`localStorage.getItem('a1.lockdown.bio')`)).includes('a1u.'));
  await gone();

  console.log('\nLock and unlock one');
  await press('Lock', `li[data-device="${PC}"]`); await toast('/Home PC is locked/');
  ok('the card says locked, with the time', /Locked \w+day, \w+ \d+, \d+:\d\d [AP]M \(just now\)/.test(await card(PC)), await card(PC));
  ok('only that device is locked', !(await st()).remote.locked && !(await st()).devices.find((x) => x.id === LAP).locked);
  await press('Unlock', `li[data-device="${PC}"]`);
  ok('Windows Hello alone unlocks it', await toast('/Home PC is unlocked/') && !(await st()).devices[0].locked);

  console.log('\nEverything');
  await press('Lock all'); await toast('/Everything is locked/');
  ok('every card is locked', (await ev(`document.querySelectorAll('li.on').length`)) === 3 && /Everything is locked/.test(await text()));
  await shot('lockdown-all');
  await ev(`localStorage.removeItem('a1.lockdown.bio'); return 1;`);
  await press('Unlock', `li[data-device="${LAP}"]`); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  ok('without the biometric it asks for the passcode', /Unlock Laptop/i.test(await gText()), await gText());
  await gFill(['wrong one']); await gPress('/^Continue$/');
  ok('a wrong passcode is refused', await until(`/Wrong password/.test(${SR}.querySelector('.ov').innerText)`) && (await st()).devices[1].locked);
  await shot('lockdown-card');
  await gFill([PW]); await gPress('/^Continue$/'); await toast('/Laptop is unlocked/');
  let s = await st();
  ok('only the laptop opened', !s.devices[1].locked && s.devices[0].locked && s.remote.locked);
  await press('Unlock', 'li[data-device="remote"]'); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  await gFill([PW]); await gPress('/^Continue$/'); await toast('/Phone \\+ web is unlocked/'); s = await st();
  ok('phone + web opens on its own', !s.remote.locked && s.devices[0].locked);
  await press('Unlock all'); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  await gFill([PW]); await gPress('/^Continue$/'); await toast('/Everything is unlocked/');
  ok('unlock all frees everything', /Nothing is locked/.test(await text()));

  console.log('\nSettings');
  await press('Settings'); ok('Settings opens a popup', await ev(`!!document.querySelector('.scrim .box')`));
  ok('the popup backdrop is A1\'s', await until(`getComputedStyle(document.querySelector('.scrim')).backdropFilter.includes('blur(7px)')`), await ev(`getComputedStyle(document.querySelector('.scrim')).backdropFilter`));
  await press('Passcode and biometrics', '.box'); await until(`!!(${SR} && ${SR}.querySelector('.ov .menu'))`);
  const menu = await gText();
  ok('the menu has no device lock or unlock', !/this device now|Unlock this device/i.test(menu) && /Change password/i.test(menu), menu);
  await gPress('/^Remove lock$/'); ok('the passcode cannot be removed, and it says why', /always has one/.test(await gText()), await gText());
  await gPress('/^OK$/'); await gPress('/^Change password$/');
  await gPress('/^Email me my hint$/'); await until(`/Hint sent/.test(${SR}.querySelector('.ov').innerText)`);
  ok('the hint is emailed', mails.some((m) => JSON.stringify(m).includes('the horse')));
  await gFill([PW, PW2, PW2, 'other']); await gPress('/^Change password$/');
  ok('the passcode changes', await until(`/Password changed/.test(${SR}.querySelector('.ov').innerText)`), await gText());
  ok('the old biometric is dropped', !(await ev(`window.Guardian.bio.isRegistered('tony_claude')`)) && !(await ev(`localStorage.getItem('a1.lockdown.bio')`)));
  await gPress('/^OK$/'); await gPress('/^Not now$/'); await gone();
  ok('the new passcode works and the old does not', (await w.call('/lockdown/unlock', { device: 'all', password: PW2 })).body.ok && !(await w.call('/lockdown/unlock', { device: 'all', password: PW })).body.ok);

  console.log('\nBiometrics from the menu, and reset by email');
  await press('Settings'); await press('Passcode and biometrics', '.box'); await gPress('/^Register Windows Hello$/');
  await until(`!!${SR}.querySelector('.ov input')`); await gFill([PW2]); await gPress('/^Unlock$/');
  ok('registering asks for the passcode first', await until(`!!localStorage.getItem('a1.lockdown.bio')`), await gText());
  await until(`/registered/.test((${SR}.querySelector('.ov') || {}).innerText || '')`); await gPress('/^OK$/'); await gone();
  // The passcode changes on another device: this one's biometric must stop working.
  await w.call('/auth/journal/set-lock', { journal: 'applock', entryId: 'tony_claude', password: PW, current: PW2, hint: '' });
  await w.call('/lockdown/lock', { device: PC }); await refreshStatus();
  await go(); await press('Unlock', `li[data-device="${PC}"]`); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  ok('an old biometric is refused after a change elsewhere', (await st()).devices[0].locked && /Unlock Home PC/i.test(await gText()), await gText());
  await gPress('/^Reset password$/'); mails.length = 0; await gPress('/^Email me a code$/'); await until(`/Check your email/i.test(${SR}.querySelector('.ov').innerText)`);
  const code = (/code[^A-Z0-9]*(?:<[^>]+>|\\n|\s)*([A-HJ-NP-Z2-9]{6})\b/i.exec(JSON.stringify(mails)) || JSON.stringify(mails).match(/\b([A-HJ-NP-Z2-9]{6})\b/) || [])[1];
  await gFill([code, PW2, PW2, '']); await gPress('/^Reset password$/');
  ok('reset by emailed code works', await until(`/Password reset/.test(${SR}.querySelector('.ov').innerText)`), (await gText()) + ' code=' + code);
  await gPress('/^OK$/'); await sleep(300); await ev('window.Guardian.close(); return 1;');

  console.log('\nRename and remove');
  await go();
  ok('a locked device cannot be removed', (await ev(`document.querySelector('li[data-device="${PC}"] .ico').click(); return 1;`)) && await press('Remove from the list', '.box') && await press('Remove', '.box') && await toast('/Unlock it first/'));
  await ev(`document.querySelector('li[data-device="${LAP}"] .ico').click(); return 1;`); await press('Rename', '.box');
  await ev(`document.querySelector('.box input').value = 'Home PC'; return 1;`); await press('Save', '.box');
  ok('a name already taken is refused', await until(`/already has that name/.test((document.querySelector('.box .e') || {}).textContent)`));
  await ev(`document.querySelector('.box input').value = '<b>Travel</b> laptop'; return 1;`); await press('Save', '.box');
  ok('a rename shows on the card, as text', await until(`!document.querySelector('.box') && /Travel/.test(document.querySelector('li[data-device="${LAP}"] b').textContent) && !document.querySelector('li b b')`), await card(LAP));
  await ev(`document.querySelector('li[data-device="${LAP}"] .ico').click(); return 1;`); await press('Remove from the list', '.box');
  ok('removing asks first', /Remove .*Travel/.test(await ev(`document.querySelector('.box').innerText`)));
  await press('Remove', '.box'); ok('then it is gone', await until(`!document.querySelector('li[data-device="${LAP}"]')`));

  console.log('\nLinks');
  await go('#unlock=' + PC); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  ok('an unlock link opens the card for that device', /Unlock Home PC/i.test(await gText()), await gText());
  ok('the link leaves the address bar', (await ev('location.hash')) === '');
  await gFill([PW2]); await gPress('/^Continue$/'); await toast('/is unlocked/');
  const reg = await (await w.raw('/lockdown/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json();
  const authz = await w.raw('/lockdown/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', state: 'xyz' }));
  await go(new URL(authz.headers.get('location')).hash);
  ok('the connector explains itself', await until(`/never unlock/.test((document.querySelector('.box') || {}).innerText || '')`));
  await shot('lockdown-connect');
  await press('Connect', '.box'); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
  const r0 = calls.length; await gFill([PW2]); await gPress('/^Continue$/'); await sleep(1200);
  ok('approving it asks the worker for a code', calls.slice(r0).includes('POST /lockdown/connector/approve'));

  console.log('\nOffline note, and the lock server down');
  await w.call('/lockdown/lock', { device: PC });
  const v = (await st()).devices[0].v;
  await w.call('/lockdown/offline-note', { device: PC, v, at: Date.now() }, pcPass);
  await go(); ok('an offline unlock shows with its time', /Unlocked offline \w+day/.test(await card(PC)), await card(PC));
  ok('Unlock all is still offered, to clear the server', await ev(`[...document.querySelectorAll('.sum button')].some(b => b.textContent.trim() === 'Unlock all')`));
  down = true; await go();
  ok('with the server down it says how to unlock at the PC', /type "unlock" in Claude Code/.test(await text()), await text());
  down = false; await press('Try again'); ok('Try again recovers', await until(`!!document.querySelector('li')`));

  console.log('\nThe offline card, served by this PC');
  {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'lockdown-'));
    const { serve } = await import('../../Guardian/claude/offline-unlock.mjs');
    const s2 = (await w.call('/lockdown/state?device=' + PC, null, pcPass, 'GET')).body;
    fs.writeFileSync(dir + '/lockdown.json', JSON.stringify({ v: s2.devices[0].v, verifier: s2.verifier }));
    const srv = await serve({ dir });
    await c.send('Page.navigate', { url: srv.url }); await until(`!!(${SR} && ${SR}.querySelector('.ov input'))`);
    ok('Guardian\'s card opens with no connection', /checks the passcode itself/.test(await gText()), await gText());
    await shot('lockdown-offline');
    await gFill(['nope nope']); await gPress('/^Continue$/');
    ok('a wrong passcode is refused there too', await until(`/Wrong password/.test(${SR}.querySelector('.ov').innerText)`));
    await gFill([PW2]); await gPress('/^Continue$/');
    ok('the passcode set on the page opens it', await until(`/This PC is unlocked/.test(document.body.innerText)`) && JSON.parse(fs.readFileSync(dir + '/lockdown-offline.json', 'utf8')).v === s2.devices[0].v);
    ok('and it closes itself', (await srv.done) === 'unlocked');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('\nPhone size');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 780, deviceScaleFactor: 2, mobile: true });
  await w.call('/lockdown/lock', { device: 'all' }); await go();
  ok('nothing spills sideways', await ev(`document.documentElement.scrollWidth <= innerWidth`));
  ok('buttons are finger-sized', await ev(`[...document.querySelectorAll('button')].filter(b => b.offsetWidth).every(b => b.offsetHeight >= 40)`));
  await shot('lockdown-phone');
  await ev(`localStorage.setItem('gd.pass', ${JSON.stringify(db.pass('veda'))}); sessionStorage.clear(); return 1;`); await go();
  ok('a device signed in as Veda gets no controls', /signed in as Veda/.test(await text()) && !(await ev(`document.querySelectorAll('li').length`)), await text());
  ok('no script errors', errors.length === 0, errors.join(' | '));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

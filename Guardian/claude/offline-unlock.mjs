#!/usr/bin/env node
// Unlock this PC while the lock server is down. Contract: docs/Guardian/lockdown.md
//
// The plugin runs it (register.ts) only when the worker gave no usable answer.
// It leaves a small server on this PC alone (127.0.0.1, random port, one-time
// address) that shows Guardian's card and checks the passcode against the salted
// hash the worker sent with the lock. It writes ~/.a1/lockdown-offline.json, which
// frees typed input here and nothing else, and closes itself on success or after
// 5 minutes. The passcode is never written, logged or sent anywhere.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARDIAN = fileURLToPath(new URL('../guardian.js', import.meta.url));
const MAX = 8, WINDOW = 15 * 60, LIFE = 5 * 60 * 1000;   // the worker's own guess limit

const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/* Guess limit, kept on disk. Waits are measured with the PC's uptime, never its
   clock, so changing the clock shortens nothing; after a restart only the time
   since that restart counts. */
export function throttle(file, uptime = os.uptime) {
  const past = () => {
    const g = read(file);
    if (!g) return { n: 0, up: uptime(), waited: 0 };
    const up = uptime(), waited = g.waited + (up >= g.up ? up - g.up : up);
    return waited >= WINDOW ? { n: 0, up, waited: 0 } : { n: g.n, up, waited };
  };
  return {
    wait() { const g = past(); return g.n >= MAX ? Math.max(1, Math.ceil(WINDOW - g.waited)) : 0; },
    // Counted before the passcode is checked, so stopping the check saves no guess.
    count() { const g = past(); fs.writeFileSync(file, JSON.stringify({ n: g.n + 1, up: g.up, waited: g.n ? g.waited : 0 })); },
    clear() { fs.rmSync(file, { force: true }); },
  };
}
export function check(password, rec) {
  return new Promise((res) => crypto.pbkdf2(String(password), Buffer.from(rec.salt, 'base64'), rec.iter, 32, 'sha256', (e, key) => {
    const want = Buffer.from(rec.hash, 'base64');
    res(!e && want.length === key.length && crypto.timingSafeEqual(want, key));
  }));
}

const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unlock this PC</title>
<style>html{background:#1a1a1d;color-scheme:dark}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;color:#f4f3f0;font:500 16px/1.5 Inter,system-ui,sans-serif;text-align:center}</style>
</head><body><p id="t"></p><script src="guardian.js"></script><script>
var G = window.Guardian, t = document.getElementById('t');
var off = function () { return Promise.resolve({ ok: false, error: 'offline' }); };
G.define('tony_claude_offline', { owner: 'tony', label: 'Lockdown', allowRemove: false, approve: 'Lockdown asks for it whenever a device is unlocked.',
  backend: {
    verify: function (d, pw) {
      return fetch('unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) })
        .then(function (r) { return r.json().then(function (b) { b._status = r.status; return b; }); });
    },
    hint: off, resetRequest: off, resetConfirm: off, set: off, remove: off, bio: { available: function () { return false; }, registered: function () { return false; } }
  } });
(function ask() {
  G.verify('tony_claude_offline', { title: 'Unlock this PC', message: 'The lock server can\\'t be reached, so this PC checks the passcode itself. Hints and resets need the connection.' })
    .then(function (v) { t.textContent = v === null ? 'Still locked. Type "unlock" in Claude Code to try again.' : 'This PC is unlocked. You can close this tab.'; });
})();
</script></body></html>`;

// dir: ~/.a1. → { url, done }: done settles 'unlocked', 'expired' or 'closed'.
export function serve({ dir, life = LIFE, uptime } = {}) {
  const known = path.join(dir, 'lockdown.json'), limit = throttle(path.join(dir, 'lockdown-guesses.json'), uptime);
  const key = crypto.randomBytes(24).toString('base64url');
  let host = '', shown = false, queue = Promise.resolve(), finish;
  const done = new Promise((r) => { finish = r; });
  const server = http.createServer((q, s) => {
    const send = (code, type, body) => { s.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', Connection: 'close' }); s.end(body); };
    const no = () => send(404, 'text/plain', 'Not here.');
    // Only this PC's own address, and only the address handed out: a web page pointed at 127.0.0.1 knows neither.
    if (q.headers.host !== host || !q.url.startsWith('/' + key + '/')) return no();
    const what = q.url.slice(key.length + 2);
    if (q.method === 'GET' && what === '') { if (shown) return no(); shown = true; return send(200, 'text/html; charset=utf-8', PAGE); }
    if (q.method === 'GET' && what === 'guardian.js') return send(200, 'text/javascript; charset=utf-8', fs.readFileSync(GUARDIAN));
    if (q.method !== 'POST' || what !== 'unlock' || q.headers.origin !== 'http://' + host) return no();
    let body = '';
    q.on('data', (d) => { body += d; if (body.length > 4000) q.destroy(); });
    q.on('end', () => { queue = queue.then(() => answer(body, send)).catch(() => { try { send(500, 'application/json', '{"ok":false}'); } catch {} }); });
  });
  async function answer(body, send) {
    const json = (b, code = 200) => send(code, 'application/json', JSON.stringify(b));
    const wait = limit.wait();
    if (wait) return json({ ok: false, error: 'throttled', retryAfter: wait }, 429);
    let password = ''; try { password = JSON.parse(body).password; } catch {}
    const k = read(known);
    if (!password || !k || !k.verifier) return json({ ok: false });
    limit.count();
    if (!(await check(password, k.verifier))) return json({ ok: false });
    limit.clear();
    // The locks this PC knows of now. A newer one, from anywhere, still applies.
    fs.writeFileSync(path.join(dir, 'lockdown-offline.json'), JSON.stringify({ v: k.v, at: Date.now() }));
    json({ ok: true });
    setTimeout(() => stop('unlocked'), 1500);
  }
  const timer = setTimeout(() => stop('expired'), life);
  function stop(why) { clearTimeout(timer); server.close(); server.closeAllConnections(); finish(why); }
  return new Promise((res, rej) => {
    server.on('error', rej);
    server.listen(0, '127.0.0.1', () => { host = '127.0.0.1:' + server.address().port; res({ url: `http://${host}/${key}/`, done, stop: () => stop('closed') }); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.join(os.homedir(), '.a1');
  if (process.argv[2] === '--serve') {
    const { url, done } = await serve({ dir });
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', windowsHide: true });
    await done;
    process.exit(0);
  }
  const k = read(path.join(dir, 'lockdown.json'));
  if (!k || !k.verifier) process.exit(2);
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

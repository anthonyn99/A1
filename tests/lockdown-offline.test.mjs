// The offline unlock (Guardian/claude/offline-unlock.mjs): the passcode checked
// on this PC while the lock server is down. When it is offered, and what it
// frees, is the plugin's side: Guardian/claude/hooks/register.test.ts.
// Run: node tests/lockdown-offline.test.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serve, throttle } from '../Guardian/claude/offline-unlock.mjs';
import { tally } from './lockdown-db.mjs';

const t = tally();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lockdown-'));
const at = (f) => path.join(dir, f), has = (f) => fs.existsSync(at(f));
const PW = 'a Very private phrase 42';
const salt = crypto.randomBytes(16);
const verifier = { salt: salt.toString('base64'), iter: 100000, hash: crypto.pbkdf2Sync(PW, salt, 100000, 32, 'sha256').toString('base64') };
const know = (v) => fs.writeFileSync(at('lockdown.json'), JSON.stringify({ v, verifier }));
know(500);

function ask(url, { method = 'GET', body, headers = {} } = {}) {
  const u = new URL(url);
  return new Promise((res) => {
    const q = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname, method, headers: { host: u.host, ...headers } }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res({ status: r.statusCode, body: b })); });
    q.on('error', (e) => res({ status: 0, body: e.code })); if (body !== undefined) q.write(body); q.end();
  });
}
const guess = async (s, password, headers) => { const r = await ask(s.url + 'unlock', { method: 'POST', body: JSON.stringify({ password }), headers: { origin: new URL(s.url).origin, ...headers } }); let j = {}; try { j = JSON.parse(r.body); } catch {} return { status: r.status, ...j }; };

console.log('\nWho it answers');
let s = await serve({ dir });
t('it listens on this PC only', new URL(s.url).hostname === '127.0.0.1');
t('the address cannot be guessed', new URL(s.url).pathname.length > 30);
t('another path gets nothing', (await ask(new URL('/', s.url).href)).status === 404);
t('another host name gets nothing (DNS rebinding)', (await ask(s.url, { headers: { host: 'evil.example:' + new URL(s.url).port } })).status === 404);
t('the page opens once', (await ask(s.url)).body.includes('<title>Unlock this PC'));
t('and never again at the same address', (await ask(s.url)).status === 404);
t('it brings Guardian itself', (await ask(s.url + 'guardian.js')).body.includes('window.Guardian'));
t('a post from another site is refused, even with the passcode', (await guess(s, PW, { origin: 'https://evil.example' })).status === 404 && !has('lockdown-offline.json'));

console.log('\nThe passcode');
t('a wrong one does not unlock', (await guess(s, 'wrong')).ok === false && !has('lockdown-offline.json'));
t('an empty one does not unlock, and costs no guess', (await guess(s, '')).ok === false && JSON.parse(fs.readFileSync(at('lockdown-guesses.json'))).n === 1);
t('the right one does', (await guess(s, PW)).ok === true);
const note = JSON.parse(fs.readFileSync(at('lockdown-offline.json')));
t('it covers the lock this PC knew of, and says when', note.v === 500 && Math.abs(Date.now() - note.at) < 5000);
t('the guesses are cleared', !has('lockdown-guesses.json'));
t('it closes itself', (await s.done) === 'unlocked' && (await ask(s.url)).status === 0);
t('the passcode is in no file', fs.readdirSync(dir).every((f) => !fs.readFileSync(at(f), 'utf8').includes(PW)));

console.log('\nThe guess limit');
fs.rmSync(at('lockdown-offline.json'));
let up = 10000;
s = await serve({ dir, uptime: () => up });
const all = []; for (let i = 0; i < 8; i++) all.push(await guess(s, 'no ' + i));
t('eight wrong tries are only wrong', all.every((r) => r.status === 200 && !r.ok));
t('the ninth is refused even when right', (await guess(s, PW)).error === 'throttled' && !has('lockdown-offline.json'));
s.stop(); await s.done;
s = await serve({ dir, uptime: () => up });
t('closing and starting again changes nothing', (await guess(s, PW)).status === 429);
const real = Date.now;
for (const [name, shift] of [['back', -864e5], ['forward', 864e5]]) {
  Date.now = () => real() + shift;
  t(`moving the clock ${name} changes nothing`, (await guess(s, PW)).status === 429);
}
Date.now = real;
up = 60;
t('restarting the PC does not end the wait', (await guess(s, PW)).status === 429);
up = 60 + 14 * 60; t('nor does 14 minutes', (await guess(s, PW)).status === 429);
up = 60 + 15 * 60 + 1; t('15 minutes does', (await guess(s, PW)).ok === true);
await s.done;
s = await serve({ dir });
const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => guess(s, 'burst ' + i)));
t('twenty at once still count as twenty', burst.filter((r) => r.status === 429).length === 12);
s.stop(); fs.rmSync(at('lockdown-guesses.json'));
{
  let u = 0; const l = throttle(at('g.json'), () => u);
  for (let i = 0; i < 7; i++) { l.count(); u += 60; }
  t('seven tries leave one', l.wait() === 0); l.count(); t('then it waits', l.wait() > 0); fs.rmSync(at('g.json'));
}

console.log('\nClosing, and nothing to check with');
s = await serve({ dir, life: 150 });
t('it closes after its time', (await s.done) === 'expired' && (await ask(s.url)).status === 0);
fs.writeFileSync(at('lockdown.json'), JSON.stringify({ v: 1, verifier: null }));
s = await serve({ dir }); fs.rmSync(at('lockdown-offline.json'), { force: true });
t('without a saved check nothing opens', (await guess(s, PW)).ok === false && !has('lockdown-offline.json'));
s.stop();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lockdown-home-'));
const run = spawnSync(process.execPath, [fileURLToPath(new URL('../Guardian/claude/offline-unlock.mjs', import.meta.url))], { env: { ...process.env, USERPROFILE: home, HOME: home } });
t('run by hand without one, it says so and starts nothing', run.status === 2);

for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
t.done();

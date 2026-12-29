// The live tests' watchdog (tests/live/cdp-reaper.js) must really run. On 2026-12-09 it was wrapped in
// `conhost --headless` to hide a console window; from a detached parent conhost exits at once without
// starting node, so no watchdog ran for a day. Killed runs left 8 headless browsers with TradeHub open on
// the quant fixture's watchlist, rebuilding News on the REAL newshub-api every 45 min (account 1's KV
// alert, 2026-12-10). This plays a killed run end to end: a stand-in "browser" on a test port, a parent
// that arms the watchdog and dies without an exit hook, and the browser must be gone soon after.
//
// Run: node tests/cdp-reaper.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

const SRC = fs.readFileSync(path.join(__dirname, 'live', 'cdp-reaper.js'), 'utf8');
ok('the watchdog is never started through conhost', !/spawn\(\s*conhost/.test(SRC) && !/'--headless',\s*process\.execPath/.test(SRC));
ok('the watchdog starts as a plain detached node', /spawn\(process\.execPath, args, \{ detached: true, stdio: 'ignore', windowsHide: true \}\)/.test(SRC));
ok('its console tools never open a window', (SRC.match(/execSync\(/g) || []).length === (SRC.match(/windowsHide: true \}\)/g) || []).length - 1);

for (const f of ['cdp.js', 'cdp-reaper.js']) ok(f + ' closes only its own browser, never a process tree (ids are reused)', !/taskkill[^`]*\/T/i.test(fs.readFileSync(path.join(__dirname, 'live', f), 'utf8')));

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

(async () => {
  if (!['win32', 'linux'].includes(process.platform)) { console.log('  skip the end-to-end run (Windows and Linux only)'); return done(); }
  const PORT = 9300 + Math.floor(Math.random() * 20);   // never a real test port
  // The stand-in browser: any process whose command line names the port is what the watchdog looks for.
  const fake = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)', '--', `--remote-debugging-port=${PORT}`], { detached: true, stdio: 'ignore', windowsHide: true });
  fake.unref();
  // The run: arms the watchdog for its own port, then is killed (process.exit skips nothing here, but no
  // exit hook is installed, which is what a killed run looks like to the watchdog).
  const run = spawn(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, 'live', 'cdp-reaper.js'))}).watch(${PORT}, true); setTimeout(()=>process.exit(0), 800);`], { stdio: 'ignore', windowsHide: true });
  await new Promise((r) => run.on('exit', r));
  ok('the stand-in browser is up when the run ends', alive(fake.pid));
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++) { await new Promise((r) => setTimeout(r, 500)); gone = !alive(fake.pid); }
  ok('the watchdog closes the browser after the run is gone', gone);
  if (!gone) { try { execSync(`taskkill /PID ${fake.pid} /F`, { stdio: 'ignore', windowsHide: true }); } catch (e) {} }
  done();
})();

function done() {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

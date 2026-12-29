// The live tests' watchdog (started detached by cdp.js armReaper). A run that is KILLED (a timeout, a
// stopped background task) never runs its exit hook, so its headless browser stayed open with its last
// page polling the REAL workers; on 2026-11-19 that is how Cloudflare account 2 ran out of its 100,000
// requests a day. This outlives the run: once the run's process is gone it kills the browser on the
// run's own port, or, on the shared 9333, closes that browser's pages (their timers go with them).
//
//   node cdp-reaper.js <run pid> <port> <own: 1|0>
// or, from any harness that starts its own browser: require('./cdp-reaper.js').watch(port)
// (A1/tests, V1/scripts/cdp.mjs, A1-Priv's riftiq-live: every test browser, 2026-11-19).
'use strict';
const http = require('http');
const { execSync, spawn } = require('child_process');

/** Start the watchdog for this process: once it is gone, the browser on `port` goes too (own) or
 *  just its pages (own = false: a browser shared with other runs). CDP_KEEP=1 skips it. */
function watch(port, own = true) {
  if (process.env.CDP_KEEP) return;
  // A plain detached node: on Windows that is DETACHED_PROCESS, no console at all, so no window. What showed
  // windows (2026-12-09) was the console tools it runs (powershell, taskkill) each getting a NEW console; every
  // execSync below passes windowsHide (CREATE_NO_WINDOW) for that. Never wrap this in `conhost --headless`: from
  // a detached parent conhost exits at once without starting node, so from 2026-12-09 to 12-10 no watchdog ran and
  // killed runs left their TradeHub pages polling the real newshub-api (account 1's KV alert). tests/cdp-reaper.test.js.
  const args = [__filename, String(process.pid), String(port), own ? '1' : '0'];
  try { spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (e) {}
}
module.exports = { watch };
const [parent, port, own] = require.main === module ? process.argv.slice(2).map(Number) : [];

const get = (u) => new Promise((res) => {
  http.get(u, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => res(b)); }).on('error', () => res('')).setTimeout(8000, () => res('slow'));   // slow = still there
});
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function browserPids() {
  if (process.platform !== 'win32') {
    try { return execSync(`pgrep -f -- "remote-debugging-port=${port}( |$)"`, { encoding: 'utf8', windowsHide: true }).split(/\s+/).map(Number).filter((n) => n > 0); } catch (e) { return []; }
  }
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'remote-debugging-port=${port}( |$)' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.ProcessId }`;
  try {
    const out = execSync(`powershell -NoProfile -Command "${ps}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, windowsHide: true });
    return out.split(/\s+/).map(Number).filter((n) => n > 0);
  } catch (e) { return []; }
}

async function reap() {
  if (own) {
    for (const pid of browserPids()) {
      if (process.platform !== 'win32') { try { process.kill(pid, 'SIGKILL'); } catch (e) {} continue; }
      // never /T: Windows reuses process ids, so "its children" can be a stranger (the A1-Priv auto-sync watcher, 2026-12-29); the browser's own processes end with it
      try { execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore', timeout: 10000, windowsHide: true }); } catch (e) {}
    }
  } else {
    let list = [];
    try { list = JSON.parse(await get(`http://127.0.0.1:${port}/json/list`)); } catch (e) {}
    for (const t of list) if (t.type === 'page') await get(`http://127.0.0.1:${port}/json/close/${t.id}`);
  }
}

if (require.main === module) {
  if (!parent || !port) process.exit(2);
  const timer = setInterval(async () => {
    if (alive(parent)) return;
    clearInterval(timer);
    // Until the browser is really gone: on a busy PC the lookup times out, and one try left browsers open for good (2026-12-29).
    for (let i = 0; i < 20; i++) {
      await reap();
      if (!own || !await get(`http://127.0.0.1:${port}/json/version`)) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
    process.exit(0);
  }, 3000);
}

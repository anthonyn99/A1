// Minimal CDP driver — recreated from .claude/skills/verify/SKILL.md
const { spawn } = require('child_process');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

// CDP_PORT gives a run its own browser, so two sessions running live tests at
// once do not close or navigate each other's pages.
const PORT = Number(process.env.CDP_PORT) || 9333;
const UDD = path.join(os.tmpdir(), 'magi-cdp-profile' + (PORT === 9333 ? '' : '-' + PORT));

function req(url, method) {
  return new Promise((res, rej) => {
    const u = new global.URL(url);
    const r = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: method || 'GET' },
      (resp) => {
        let b = '';
        resp.on('data', (c) => (b += c));
        resp.on('end', () => res(b));
      });
    r.on('error', rej);
    r.end();
  });
}
const get = (url) => req(url, 'GET');

async function portAlive() {
  try { await get(`http://127.0.0.1:${PORT}/json/version`); return true; }
  catch { return false; }
}

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/opt/pw-browsers/chromium', '/usr/bin/google-chrome',   // a cloud session
];
// A cloud session runs as root and has no mouse: without these Chrome will not start, and (hover: hover) never matches.
const LINUX_ARGS = process.platform === 'linux' ? ['--no-sandbox',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'] : [];

// A test browser left open after its run keeps its last page alive with no mocks in front of it (the
// Fetch interception ends with the run). A TradeHub page left like that went on polling the REAL workers
// every 5 s, headless (never "hidden"), and on 2026-11-19 Cloudflare account 2's 100,000 free requests a
// day ran out: quant-api, trade-dashboard (the Daily Reminder) and TaskHub's weather all answered 1027.
// So a run on its OWN port closes its browser when it exits. Port 9333 is shared with other sessions:
// its browser stays, but its pages are closed after the run (give a run its own CDP_PORT); CDP_KEEP=1
// keeps the browser and its page for a quick rerun.
let closeOnExit = false, child0 = null;   // child0: the browser this run started
function browserPids() {
  if (process.platform !== 'win32') return child0 ? [child0.pid] : [];
  try {
    const out = require('child_process').execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'remote-debugging-port=${PORT}( |$)' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.ProcessId }"`,
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
    return out.split(/\s+/).map(Number).filter((n) => n > 0);
  } catch (e) { return []; }
}
// The exit hook never runs when a run is KILLED (a timeout, a stopped background task), and that is how
// most leftovers happen, so a detached watchdog (cdp-reaper.js) outlives the run and cleans up after it.
const armReaper = () => require('./cdp-reaper.js').watch(PORT, PORT !== 9333);
function armClose() {
  if (closeOnExit || process.env.CDP_KEEP) return;
  closeOnExit = true;
  armReaper();
  if (PORT === 9333) return;
  process.on('exit', () => {
    for (const pid of browserPids()) {
      if (process.platform !== 'win32') { try { process.kill(-pid, 'SIGKILL'); } catch (e) {} continue; }   // its whole group
      // never /T: Windows reuses process ids, so "its children" can be a stranger (the A1-Priv auto-sync watcher, 2026-12-29); the browser's own processes end with it
      try { require('child_process').execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore', timeout: 10000 }); } catch (e) {}
    }
  });
}

async function launch() {
  armClose();
  if (await portAlive()) return;
  const exe = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('no Edge/Chrome found');
  const child = spawn(exe, [
    `--remote-debugging-port=${PORT}`, '--headless=new', '--disable-gpu',
    // Silent: a live test can play a real video (Tony heard one, 2026-10-12).
    '--mute-audio',
    '--window-size=1440,900', `--user-data-dir=${UDD}`, '--no-first-run',
    '--no-default-browser-check', ...LINUX_ARGS,
    // CDP_EXTRA_ARGS: extra flags, one per line (e.g. a fake microphone for
    // tests/live/neo-assistant.live.js). Use with its own CDP_PORT so the
    // browser is launched fresh with them.
    ...(process.env.CDP_EXTRA_ARGS ? process.env.CDP_EXTRA_ARGS.split('\n').filter(Boolean) : []),
    'about:blank',
  ], { detached: true, stdio: 'ignore' });
  child.unref(); child0 = child;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await portAlive()) return;
  }
  throw new Error('browser did not come up');
}

// connect({ mock }) answers matching requests itself, ahead of everything
// else: mock.patterns are Fetch url pattern STRINGS, mock.handle(request) returns
// { status, json }, { text, type } or null (null = refused like any other
// off-site request). A CORS preflight (OPTIONS) reaches handle() too.
// For a page whose own worker must be faked (tests/live/oneinbox-drag.live.js).
async function connect(opts) {
  await launch();
  // Close every stray page first. The console is ONE origin, so a page left over
  // from an earlier run shares this one's localStorage -- and MAGI reconnects
  // on a backoff timer, so that stale page keeps writing tokens underneath the
  // test. Cost an hour to find; never share the browser with a previous run.
  let list = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`));
  const pages = list.filter((t) => t.type === 'page');
  // Keep the first, close the rest, then park the keeper on about:blank. Every
  // closed page takes its timers with it, and the keeper gets navigated away
  // before the test starts, which does the same to its own.
  for (const t of pages.slice(1)) {
    try { await get(`http://127.0.0.1:${PORT}/json/close/${t.id}`); } catch {}
  }
  await new Promise((r) => setTimeout(r, 300));
  list = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`));
  if (!list.some((t) => t.type === 'page')) {
    // Every page was closed (by an earlier run, or by the loop above leaving
    // none). /json/new is a PUT on current Edge/Chrome, not a GET.
    try { await req(`http://127.0.0.1:${PORT}/json/new?about:blank`, 'PUT'); } catch {}
    await new Promise((r) => setTimeout(r, 500));
    list = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`));
  }
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  // The browser went away mid-run (another run's watchdog on the same port, a crash): its answers never come, and node
  // would then run out of work and exit 0, a false pass. Runs back to back need a CDP_PORT each.
  // A test that closes its own page has ended, whatever answer is still on its way.
  let ended = false; const shut = ws.close.bind(ws); ws.close = (...a) => { ended = true; shut(...a); };
  ws.onclose = () => { if (!ended && pending.size) { console.log('  FAIL the test browser closed before the run ended'); process.exit(1); } };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) =>
    new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await servePagesFromWorkingCopy(ws, send, opts && opts.mock);
  return { ws, send };
}

// The console the way it really runs -- on https://anthonyn99.github.io,
// talking to the engine on 127.0.0.1 -- but with THIS working copy's files.
// Every request under PAGES is answered from the repository on disk (when the
// file exists there), so the page is the one being tested, and its origin is
// the one the engine allows. Until Phase 14 the tests opened magi.html as
// file://; its Origin is "null", which the engine now refuses because any
// website can produce it too (see "Who may drive the engine" in docs/MAGI/magi.md).
const PAGES = 'https://anthonyn99.github.io/A1/';
const PAGES_URL = PAGES + 'magi.html';
// A1_ROOT serves a DIFFERENT checkout under the same origin -- e.g. a
// `git worktree` of an older tag, for a before/after comparison
// (tests/live/theme-shots.live.js).
const A1 = path.resolve(process.env.A1_ROOT || path.join(__dirname, '..', '..'));
// TradeHub/ = TradeHub Quant's modules (core/, data/, ui/), which the page imports.
const MOVED = /^(?:(?:tradehub|insight|vault|riftiq|everwell|oneinbox)\.html$|Vault\/|TradeHub\/)/;   // tests/moved.js
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg' };

// On the real origin, App Check could succeed where file:// never could, and a
// test must NEVER reach the real Firestore. So the Firebase SDK, every Google
// API and reCAPTCHA are refused at the network: the page sees a failed load,
// exactly as it did from file://. (magi-sync.live.js puts a fake Firestore
// behind the real listener itself.)
const BLOCK = ['https://www.gstatic.com/firebasejs/*', 'https://*.googleapis.com/*',
  'https://www.google.com/recaptcha/*', 'https://www.recaptcha.net/*',
  // newshub-api: a test watchlist (['NVDA','MU'], ['NVDA','MU','AMD']) that reached the
  // REAL worker started a real News build (AI calls, ~25 KV writes on account 1) and a
  // real summary and calendar; on 2026-11-16 those runs were a large part of account 1's
  // KV alert. Always caught now: a test's mock answers it, anything else is refused.
  // CDP_REAL_NEWSHUB=1 lets it through on purpose.
  ...(process.env.CDP_REAL_NEWSHUB ? [] : ['https://newshub-api.av1.workers.dev/*']),
  // quant-api (D1, Groq, Alpaca paper): a test's mock answers it, anything else is
  // refused, so a test never spends real allowances (Phase 15, 2026-11-17).
  'https://quant-api.av1-2.workers.dev/*',
  // quant-bot (Helios, account 3), the same way (D10, 2026-12-07): TradeHub tests without a bot mock polled the
  // real /today and /state from the fake clock's day, ~400-1,100 requests an hour on 2026-12-07.
  'https://quant-bot.anthony-account-3.workers.dev/*'];

// Guardian (Guardian/guardian.js) asks the lock worker which locks exist on
// every page load. A test must never depend on the REAL lock records, so that
// one call is always answered here: by the test's mock when it returns a
// status-many shaped reply ({ locks }), otherwise "no locks at all".
const STATUS_MANY = 'https://taskhub-reminders.av1.workers.dev/auth/journal/status-many';
function noLocksReply(request) {
  let body = {}; try { body = JSON.parse(request.postData || '{}'); } catch (e) {}
  const locks = {};
  (body.locks || []).forEach((l) => { locks[l.journal + ':' + l.entryId] = { hasLock: false, ver: null }; });
  return { json: { ok: true, locks } };
}

async function servePagesFromWorkingCopy(ws, send, mock) {
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    if (request.url.startsWith(STATUS_MANY)) {
      let r = request.method === 'OPTIONS' ? { status: 204, text: '' } : (mock && mock.handle ? mock.handle(request) : null);
      if (request.method !== 'OPTIONS' && !(r && r.json && r.json.locks)) r = noLocksReply(request);
      send('Fetch.fulfillRequest', {
        requestId, responseCode: r.status || 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Access-Control-Allow-Headers', value: '*' },
          { name: 'Access-Control-Allow-Methods', value: 'POST, GET, PUT, PATCH, DELETE, OPTIONS' },
        ],
        body: Buffer.from(r.text != null ? r.text : JSON.stringify(r.json)).toString('base64'),
      });
      return;
    }
    if (mock && !request.url.startsWith(PAGES) && !/^https:\/\/anthonyn99\.github\.io\/a1\/dm\//.test(request.url)) {
      let r = mock.handle(request);
      // A promise: a slow upstream (a test can catch the page mid-wait).
      if (r && typeof r.then === 'function') {
        r.then((v) => send('Fetch.fulfillRequest', {
          requestId, responseCode: (v && v.status) || 200,
          responseHeaders: [
            { name: 'Content-Type', value: (v && v.type) || 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
            { name: 'Access-Control-Allow-Headers', value: '*' },
            { name: 'Access-Control-Allow-Methods', value: 'POST, GET, PUT, PATCH, DELETE, OPTIONS' },
            { name: 'Access-Control-Expose-Headers', value: '*' },
            ...Object.entries((v && v.headers) || {}).map(([name, value]) => ({ name, value: String(value) })),
          ],
          body: Buffer.from(v && v.text != null ? v.text : v && v.json != null ? JSON.stringify(v.json) : '').toString('base64'),
        }));
        return;
      }
      if (r) {
        send('Fetch.fulfillRequest', {
          requestId, responseCode: r.status || 200,
          responseHeaders: [
            { name: 'Content-Type', value: r.type || 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
            { name: 'Access-Control-Allow-Headers', value: '*' },
            { name: 'Access-Control-Allow-Methods', value: 'POST, GET, PUT, PATCH, DELETE, OPTIONS' },
            { name: 'Access-Control-Expose-Headers', value: '*' },
            ...Object.entries(r.headers || {}).map(([name, value]) => ({ name, value: String(value) })),   // a test's own (an ETag)
          ],
          body: Buffer.from(r.text != null ? r.text : r.json == null ? '' : JSON.stringify(r.json)).toString('base64'),
        });
        return;
      }
    }
    // CDP_ALLOW_FONTS=1 lets Google Fonts through (fonts.googleapis.com is
    // caught by the *.googleapis.com block), for screenshots that must show the
    // real typefaces. Fonts are not an API: nothing reaches Firestore this way.
    if (process.env.CDP_ALLOW_FONTS && /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(request.url)) {
      send('Fetch.continueRequest', { requestId });
      return;
    }
    // TradeHub loads Beacon from its own site's root (/a1/dm/core.js); here that root is Pages' origin.
    const reqUrl = request.url.replace(/^(https:\/\/[^/]+)\/a1\/dm\//, (m, o) => (PAGES.startsWith(o) ? PAGES + 'a1/dm/' : m));
    if (!reqUrl.startsWith(PAGES)) {
      send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      return;
    }
    let rel = decodeURIComponent(new global.URL(reqUrl).pathname.slice('/A1/'.length)) || 'index.html';
    // TradeHub, Insight, Vault (+ Vault/), RiftIQ (and Everwell, built there) are in ../A1-Priv since 2026-10-10;
    // A1 has no copy. Serve the real pages from that checkout, still
    // under this origin, so their tests exercise the code that ships.
    // Its pages sit at its root, so the served path is the file's path (RiftIQ's riftiq-live/ is
    // in RiftIQ/).
    // A1-Priv's host passes A1's Beacon through at /a1/dm/ (host/worker.js: Brave blocks a third-party beacon.js).
    const bd = /^a1\/dm\/(core\.js|beacon-ui\.js)$/.exec(rel);
    if (bd) rel = 'Beacon/' + (bd[1] === 'core.js' ? 'beacon.js' : bd[1]);
    const priv = process.env.A1_PRIV ? path.resolve(process.env.A1_PRIV) : path.join(A1, '..', 'A1-Priv');
    let privRel = rel;
    if (/^riftiq-live\//.test(rel) && fs.existsSync(path.join(priv, 'RiftIQ', rel))) privRel = 'RiftIQ/' + rel;
    const moved = (MOVED.test(rel) || /^(riftiq-live|RiftIQ)\//.test(rel)) && fs.existsSync(path.join(priv, privRel));
    const base = moved ? priv : A1;
    const served = rel;
    if (moved) rel = privRel;
    // EW_PAGE_FILE / TH_PAGE_FILE / TB_PAGE_FILE: serve a work-in-progress copy
    // of everwell.html, tradehub.html or Veda's tradeboard.html (outside the
    // repos, so the auto-deploy never ships it half-built) in its place.
    const wip = (served === 'everwell.html' && process.env.EW_PAGE_FILE) || (served === 'tradehub.html' && process.env.TH_PAGE_FILE)
      || (rel === 'V1/tradeboard.html' && process.env.TB_PAGE_FILE)
      // CDP_WIP_DIR: a folder mirroring the served tree (A1-Priv paths, e.g. TradeHub/ui/x.js) whose files win.
      || (process.env.CDP_WIP_DIR && fs.existsSync(path.join(process.env.CDP_WIP_DIR, rel)) && path.join(process.env.CDP_WIP_DIR, rel));
    const file = wip ? path.resolve(wip) : path.resolve(base, rel);
    if (!wip && (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile())) {
      send('Fetch.continueRequest', { requestId });
      return;
    }
    // Range, as GitHub Pages answers it: audio and video can only seek with it.
    let all = fs.readFileSync(file);
    // TradeHub Quant is ON by default since Phase 15 (2026-11-17; no tradehub_quant key = on).
    // The pre-Quant TradeHub tests are the rollback drill's "old TradeHub" and must
    // run with it OFF, so a page that never set the key gets '0' before anything
    // runs; Quant tests set '1' themselves (quant-mock.js boot). CDP_QUANT_DEFAULT=1
    // leaves the key alone, to see the real default.
    if (served === 'tradehub.html' && !process.env.CDP_QUANT_DEFAULT) {
      all = Buffer.from(all.toString('utf8').replace('<head>', `<head><script>try{if(localStorage.getItem('tradehub_quant')===null)localStorage.setItem('tradehub_quant','0')}catch(e){}</script>`));
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec((request.headers && (request.headers.Range || request.headers.range)) || '');
    if (range) {
      const a = Number(range[1]), b = Math.min(all.length - 1, range[2] ? Number(range[2]) : all.length - 1);
      send('Fetch.fulfillRequest', {
        requestId, responseCode: 206,
        responseHeaders: [
          { name: 'Content-Type', value: TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' },
          { name: 'Content-Range', value: `bytes ${a}-${b}/${all.length}` },
          { name: 'Accept-Ranges', value: 'bytes' },
          { name: 'Cache-Control', value: 'no-store' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
        body: all.subarray(a, b + 1).toString('base64'),
      });
      return;
    }
    send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [
        { name: 'Accept-Ranges', value: 'bytes' },
        { name: 'Content-Type', value: (TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream') + '; charset=utf-8' },
        { name: 'Cache-Control', value: 'no-store' },
        // GitHub Pages sends this on every file. A1-Priv's pages fetch A1 files
        // cross-origin (sweep.js reads cleanup-rules.json), so without it they
        // fail here and nowhere else.
        { name: 'Access-Control-Allow-Origin', value: '*' },
      ],
      body: all.toString('base64'),
    });
  });
  await send('Fetch.enable', { patterns: [PAGES + '*', 'https://anthonyn99.github.io/a1/dm/*', STATUS_MANY, ...BLOCK, ...((mock && mock.patterns) || [])]
    .map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  // A public page reaching 127.0.0.1 needs Local Network Access -- a prompt
  // in a real browser (Tony allowed it once), refused outright when headless.
  // The permission's name has moved between versions; grant each one known.
  for (const p of ['localNetworkAccess', 'localNetwork', 'loopbackNetwork']) {
    await send('Browser.grantPermissions', { origin: 'https://anthonyn99.github.io', permissions: [p] });
  }
}

async function evalJs(c, expr) {
  // Every eval shares one global scope, so a bare `const x` in two separate
  // calls is a redeclaration SyntaxError. Wrapping gives each its own scope.
  const hasStatements = expr.indexOf(';') >= 0 || expr.indexOf('\n') >= 0;
  const r = await c.send('Runtime.evaluate', {
    expression: hasStatements
      ? `(async () => { ${expr} })()`
      : `(async () => { return (${expr}); })()`,
    returnByValue: true, awaitPromise: true,
  });
  if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  if (r.result && r.result.result && r.result.result.subtype === 'error') {
    throw new Error(r.result.result.description);
  }
  return r.result ? r.result.result.value : undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Screenshots land in the OS temp dir, never in the repo.
const SHOTS = path.join(os.tmpdir(), 'magi-live-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const shotPath = (name) => path.join(SHOTS, name + '.png');

module.exports = { connect, evalJs, sleep, PORT, shotPath, SHOTS, PAGES_URL };

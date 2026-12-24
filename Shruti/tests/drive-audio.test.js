/**
 * Re-recorded ready-made audio goes to Tony's Drive, never into git.
 *
 * Tony, 2026-12-24: "future re-recordings go to drive, so Git stops stacking
 * memory". Covered here:
 *  - the three recording tools hand their MP3 to tools/drive.py and never
 *    write one into books/<book>/media/;
 *  - the page plays an index entry from its Drive link (media.js shippedUrl),
 *    and every index entry is either a file in the repo or a permanent link;
 *  - the pre-commit hook leaves new or changed MP3s there out of a commit;
 *  - drive.py itself, against a local fake of the shruti-drive worker
 *    (upload, the old Drive copy deleted, refusals), when the MAGI Python is here.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const DIR = path.join(__dirname, '..');
const ROOT = path.join(DIR, '..');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) pass++; else { fail++; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); } };

(async () => {
  console.log('The recording tools');
  for (const [tool, kind] of [['narrate', 'read'], ['podcast', 'podcast'], ['video', 'video']]) {
    const src = read('tools/' + tool + '.py');
    ok(tool + '.py imports ship from drive.py', /^from drive import ship\b/m.test(src));
    ok(tool + '.py sends its MP3 through ship()', new RegExp('ship\\(bytes\\(mp3\\),[^\\n]*-' + kind + '\\.mp3"?, old\\)').test(src));
    ok(tool + '.py never writes an MP3 into the repo', !/write_bytes\(bytes\(mp3\)\)/.test(src) && !/\.mp3"\)\.write_bytes/.test(src));
    ok(tool + '.py passes the entry it replaces', /index\.get\(str\(n\)\)/.test(src));
  }

  console.log('The page');
  globalThis.window = globalThis.window || globalThis;
  let M = null;
  try { M = await import(pathToFileURL(path.join(DIR, 'app/media.js')).href); } catch (e) { /* needs a page */ }
  const fn = M ? M.shippedUrl : null;
  const body = /export const shippedUrl = \(book, name\) => ([^\n]+);/.exec(read('app/media.js'));
  const shippedUrl = fn || (body && new Function('book', 'name', 'return ' + body[1]));
  ok('media.js has shippedUrl', !!shippedUrl);
  if (shippedUrl) {
    ok('a name plays from the repo', shippedUrl('gita', 'ch01-read.mp3') === 'Shruti/books/gita/media/ch01-read.mp3');
    const link = 'https://shruti-drive.av1-2.workers.dev/f/abc?e=0&s=x';
    ok('a Drive link plays as it is', shippedUrl('gita', link) === link);
    ok('http:// is not taken as a link', shippedUrl('gita', 'http://x') === 'Shruti/books/gita/media/http://x');
  }
  for (const f of ['narrate', 'podcast', 'video']) {
    const src = read('app/' + f + '.js');
    ok(f + '.js plays ready-made files through shippedUrl', /mp3: M\.shippedUrl\(book, s\.mp3\)/.test(src) && !/'\/media\/' \+ s\.mp3/.test(src));
  }

  console.log('Every index entry');
  for (const idx of ['index.json', 'podcasts.json', 'videos.json']) {
    const index = JSON.parse(read('books/gita/media/' + idx));
    for (const [n, e] of Object.entries(index)) {
      if (/^https:\/\//.test(e.mp3)) {
        ok(idx + ' ' + n + ': a Drive entry is a permanent shruti-drive link', /^https:\/\/shruti-drive\.av1-2\.workers\.dev\/f\/[^?]+\?(?:.*&)?e=0&s=/.test(e.mp3), e.mp3);
        ok(idx + ' ' + n + ': it keeps its size, which matches its length', Number.isInteger(e.bytes) && Math.abs(e.bytes / 6000 - e.duration) < 0.05);
      } else {
        ok(idx + ' ' + n + ': the repo has ' + e.mp3, fs.existsSync(path.join(DIR, 'books/gita/media', e.mp3)));
      }
      ok(idx + ' ' + n + ': its transcript is in the repo', !/^https?:/.test(e.json) && fs.existsSync(path.join(DIR, 'books/gita/media', e.json)));
    }
  }

  console.log('The pre-commit hook');
  const hook = fs.readFileSync(path.join(ROOT, '.githooks', 'pre-commit'), 'utf8');
  ok('section 6 unstages new or changed Shruti MP3s', /--diff-filter=AM \| grep -E '\^Shruti\/books\/\[\^\/\]\+\/media\/\.\*\\\.mp3\$'/.test(hook) && /git reset -q -- "\$f"/.test(hook));
  const at = hook.indexOf('── 6.'), lastExit = hook.lastIndexOf('exit 0');
  ok('…and it never blocks (no exit inside it, before the final exit)', at > 0 && at < lastExit && !/exit 1/.test(hook.slice(at, hook.indexOf('if git diff --cached --name-only | grep -qE \'^(index', at))));

  console.log('drive.py against a fake worker');
  const py = path.join(ROOT, 'magi', '.venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(py)) { console.log('  (skipped: no MAGI Python on this PC)'); }
  else {
    const seen = [];
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const u = new URL(req.url, 'http://x');
        seen.push({ m: req.method, p: u.pathname, q: Object.fromEntries(u.searchParams), auth: req.headers.authorization, type: req.headers['content-type'], n: Buffer.concat(chunks).length });
        if (req.headers.authorization !== 'Bearer test-key') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"Orca rejected this key"}'); }
        if (req.method === 'PUT') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, id: 'NEW1', url: base + '/f/NEW1?e=0&s=sig' })); }
        if (req.method === 'DELETE') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + srv.address().port;
    const run = (code, key) => new Promise((resolve) => {
      const p = spawn(py, ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); from drive import ship\n' + code, path.join(DIR, 'tools')],
        { env: Object.assign({}, process.env, { SHRUTI_DRIVE: base, SHRUTI_ORCA_KEY: key, USERPROFILE: path.join(DIR, 'tests'), HOME: path.join(DIR, 'tests') }), windowsHide: true });
      let out = '', err = '';
      p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
      p.on('close', (c) => resolve({ c, out: out.trim(), err: err.trim() }));
    });
    const mp3 = 'bytes([0xFF, 0xF3]) + bytes(5998)';
    let r = await run('import json; print(json.dumps(ship(' + mp3 + ', "gita", "ch18", "ch18-read.mp3", {"mp3": "' + base + '/f/OLD9?e=0&s=x"})))', 'test-key');
    const got = (() => { try { return JSON.parse(r.out); } catch (e) { return null; } })();
    ok('an upload returns the permanent link and the size', got && got.mp3 === base + '/f/NEW1?e=0&s=sig' && got.bytes === 6000, r.out + r.err);
    const put = seen.find((s) => s.m === 'PUT');
    ok('…sent as Tony\'s, to Shruti/gita/ch18, with the key', put && put.q.book === 'gita' && put.q.chapter === 'ch18' && put.q.name === 'ch18-read.mp3' && put.q.owner === 'tony' && put.q.acct === 'tony' && put.type === 'audio/mpeg' && put.n === 6000);
    const del = seen.find((s) => s.m === 'DELETE');
    ok('…and the Drive copy it replaces is deleted afterward', del && del.p === '/f/OLD9' && seen.indexOf(del) > seen.indexOf(put));
    seen.length = 0;
    r = await run('ship(b"not audio", "gita", "ch1", "x.mp3")', 'test-key');
    ok('something that is not an MP3 is refused before any call', r.c !== 0 && /not an MP3/.test(r.err) && seen.length === 0);
    r = await run('ship(' + mp3 + ', "gita", "ch1", "x.mp3")', 'wrong');
    ok('a refused key stops the run with the worker\'s reason', r.c !== 0 && /Orca rejected this key/.test(r.err));
    r = await run('ship(' + mp3 + ', "gita", "ch1", "x.mp3")', '');
    ok('no key stops the run and says where the key goes', r.c !== 0 && /SHRUTI_ORCA_KEY/.test(r.out + r.err));
    srv.close();
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();

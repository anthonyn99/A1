// debriefruns.js: a TaskHub's catalyst debriefs in Orca (Batch 17). Runs the shipped file in a sandbox with a fake Orca
// and a fake clock: what it starts, what it knows, and that it asks for nothing while nothing happens (rulebook 20).
// Run: node tests/debriefruns.test.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); } };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function world({ kept, key = 'orca_sk_good' } = {}) {
  const W = { t: Date.UTC(2026, 11, 18, 15), timers: [], n: 0, asked: [], runs: [], ls: kept ? { a1_debrief_runs: JSON.stringify(kept) } : {}, changes: 0, hidden: false, seen: [], status: 200, key, off: false };
  const sb = { console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, isFinite, TextEncoder, btoa, CustomEvent: function () {}, dispatchEvent() {}, addEventListener() {},
    localStorage: { getItem: (k) => W.ls[k] ?? null, setItem: (k, v) => { W.ls[k] = String(v); } },
    setTimeout: (fn, ms) => { const id = ++W.n; W.timers.push({ id, at: W.t + ms, fn }); return id; }, clearTimeout: (id) => { W.timers = W.timers.filter((x) => x.id !== id); } };
  sb.window = sb;
  const doc = { get hidden() { return W.hidden; }, addEventListener: (n, f) => W.seen.push(f), removeEventListener: (n, f) => { W.seen = W.seen.filter((x) => x !== f); } };
  vm.createContext(sb);
  for (const f of ['catdebrief', 'debriefruns']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'Shared', f + '.js'), 'utf8'), sb);
  W.D = sb.A1Debrief;
  W.open = () => (W.api = sb.A1DebriefRuns.create({ key: () => W.key, onChange: () => W.changes++, now: () => W.t, doc, base: 'https://orca.test/v1',
    fetch: async (url, init = {}) => {
      W.asked.push((init.method || 'GET') + ' ' + url.replace('https://orca.test/v1', ''));
      if (W.off) throw new Error('offline');
      const J = (x, s = 200) => ({ ok: s < 400, status: s, json: async () => x });
      if (W.status !== 200) return J({ error: { message: 'no', kind: W.kind } }, W.status);
      if (init.method === 'POST') { const b = JSON.parse(init.body); W.body = b; const have = W.runs.find((r) => r.tag === b.tag && r.status === 'running'); if (have) return J(have);
        const r = { id: 'r' + (W.runs.length + 1), kind: 'debrief', tag: b.tag, title: b.title, status: 'running', created_at: new Date(W.t).toISOString(), updated_at: new Date(W.t).toISOString(), units: ['big'] }; W.runs.unshift(r); return J(r); }
      return J({ deliberations: W.runs });
    } }));
  W.go = async (ms) => { const end = W.t + ms; for (;;) { const x = W.timers.filter((y) => y.at <= end).sort((a, b) => a.at - b.at)[0]; if (!x) break; W.timers = W.timers.filter((y) => y !== x); W.t = Math.max(W.t, x.at); x.fn(); await flush(); } W.t = end; await flush(); };
  W.look = (hidden) => { W.hidden = hidden; W.seen.forEach((f) => f()); return flush(); };
  return W;
}
const CPI = { kind: 'macro', name: 'November CPI Report', date: '2026-12-18', importance: 'high', category: 'inflation' };
const at = () => ({ hh: 8, mm: 30 });

(async () => {
  console.log('Nothing happening, nothing asked');
  {
    const W = world(); W.open(); await W.go(8 * 3600e3);
    ok('a TaskHub with no debriefable card never calls Orca', W.asked.length === 0);
    W.api.need(); W.api.need(); await W.go(0);
    ok('the first such card reads the list once', W.asked.join() === 'GET /deliberations?kind=debrief&limit=40', W.asked);
    await W.go(8 * 3600e3);
    ok('…then eight idle hours ask nothing', W.asked.length === 1 && W.timers.length === 0);
    await W.look(true); await W.look(false);
    ok('coming back after five minutes reads it again', W.asked.length === 2);
    await W.look(true); await W.look(false);
    ok('…but not again at once', W.asked.length === 2);
    const B = world({ kept: JSON.parse(W.ls.a1_debrief_runs) }); B.t = W.t + 60e3; B.open(); B.api.need(); await B.go(0);
    ok('a reload within five minutes uses the copy on the device', B.asked.length === 0);
  }
  console.log('\nOne debrief, start to finish');
  {
    const W = world(); W.open();
    const p = W.api.start([CPI], 'tony', at), q = W.api.start([CPI], 'tony', at);
    ok('the card says so at once', W.api.isStarting([CPI]) && W.changes === 1);
    const r = await p; await q; await flush();
    ok('pressed twice, sent once', W.asked.length === 1 && r.id === 'r1');
    ok('…as a joined debrief with its tag, title, prompt and units', W.body.kind === 'debrief' && W.body.join === true && W.body.tag === W.D.tag(CPI) && W.body.title === 'November CPI Report' && /just came out/.test(W.body.prompt) && W.body.units.length === 4 && !!W.body.client_id);
    ok('…and its card is running', !W.api.isStarting([CPI]) && W.D.cardRuns([CPI], W.api.rows).live.id === 'r1' && !('units' in W.api.rows[0]));
    await W.go(44e3); ok('nothing is asked for 45 seconds', W.asked.length === 1);
    await W.go(2e3); ok('…then the list, every 15', W.asked.length === 2); await W.go(30e3); ok('…and only the list', W.asked.length === 4 && W.asked.slice(1).every((x) => /kind=debrief/.test(x)));
    await W.look(true); await W.go(600e3); ok('a hidden tab asks nothing', W.asked.length === 4);
    const was = W.changes; W.runs[0] = { ...W.runs[0], status: 'complete', ended_at: new Date(W.t).toISOString() };
    await W.look(false); ok('back on screen, it is ready', W.D.cardRuns([CPI], W.api.rows).done.id === 'r1' && W.changes === was + 1);
    await W.go(3600e3); ok('…and asking stops', W.asked.length === 5);
    W.api.close(); await W.look(true); await W.look(false); ok('closed, it lets go of everything', W.asked.length === 5 && W.seen.length === 0 && W.timers.length === 0);
  }
  {
    const W = world(); W.runs = [{ id: 's', tag: W.D.tag(CPI), status: 'running', created_at: new Date(W.t - 3600e3).toISOString(), updated_at: new Date(W.t - 3600e3).toISOString() }];
    W.open(); W.api.need(); await W.go(0); await W.go(300e3);
    ok('a run that stands still is looked at once a minute', W.asked.length === 6, W.asked.length);
  }
  console.log('\nAn automatic one');
  {
    const W = world(); W.open(); const due = W.t + 3600e3; W.api.due(due); W.api.due(due);
    await W.go(3599e3); ok('nothing before it is due', W.asked.length === 0);
    await W.go(2e3); ok('one look when it is', W.asked.length === 1); await W.go(601e3); ok('…one more ten minutes later', W.asked.length === 2); await W.go(6 * 3600e3); ok('…and no more', W.asked.length === 2);
  }
  console.log('\nWhen it goes wrong');
  {
    const W = world(); W.open(); W.status = 503; W.kind = 'pc_offline';
    const e = await W.api.start([CPI], 'tony', at).catch((x) => x.message); await flush();
    ok('a sleeping PC is named, and the card can be pressed again', /PC is not answering/.test(e) && !W.api.isStarting([CPI]));
    W.status = 401; await W.api.look(); const n = W.asked.length; await W.api.look();
    ok('a refused key is not tried again by itself', W.asked.length === n);
    W.status = 200; await W.api.start([CPI], 'tony', at); ok('…a press does try it', W.asked.length === n + 1);
    const N = world(); N.open(); N.off = true; const m = await N.api.start([CPI], 'tony', at).catch((x) => x.message);
    ok('offline: tried twice with one id, then said', N.asked.length === 2 && /could not be reached/.test(m));
    const K = world({ key: '' }); K.open(); const k = await K.api.start([CPI], 'tony', at).catch((x) => x.message);
    ok('no key: nothing sent', K.asked.length === 0 && /No Orca key/.test(k));
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

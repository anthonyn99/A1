// trade-dashboard's /analysis-config and /daily-reminder (workers2): which reports have no prompt linked (`off`, they
// do not run), and one KV write per real change: a page load's push of what is already there writes nothing.
//
// Run: node tests/trade-dashboard-config.test.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const dir = mkdtempSync(join(tmpdir(), 'tdcfg-'));
const src = readFileSync(new URL('../workers2/trade-dashboard/worker.js', import.meta.url), 'utf8');
writeFileSync(dir + '/w.mjs', src.replace('await requireAppCheck(request, cors(request))', 'null'));   // App Check is Google's, not under test
const W = (await import(pathToFileURL(dir + '/w.mjs').href)).default;
const store = new Map(); let writes = 0;
const env = { TD_KV: { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { writes++; store.set(k, v); } } };
const call = async (method, path, body) => { const r = await W.fetch(new Request('https://x' + path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), env, {}); return { status: r.status, ...(await r.json()) }; };
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + '  -> ' + JSON.stringify(extra)); } };
const BASE = { name: 'Daily', text: 'Write it.', searches: ['NVDA'], aiUrl: '', orcaUnits: ['chatgpt'], auto: { movers: { name: 'M', text: 'What moved?' } }, newsSearches: true };

await call('POST', '/analysis-config', BASE);
let g = await call('GET', '/analysis-config');
ok('an older TradeHub sends no `off`: nothing is off', g.ok && g.text === 'Write it.' && JSON.stringify(g.off) === '[]', g);
ok('...and a missing weekly is only missing', !g.auto.weekly && !g.off.includes('weekly'), g);
let r = await call('POST', '/analysis-config', { ...BASE, text: '' });
ok('no text and nothing off is refused, as before', r.status === 400, r);
r = await call('POST', '/analysis-config', { ...BASE, text: '', off: ['weekly', 'daily', 'junk'] });
g = await call('GET', '/analysis-config');
ok('the Daily Report off: accepted with no text', r.ok && g.ok && g.text === '' && g.off.join() === 'daily,weekly', g);
writes = 0;
const same = { ...BASE, text: '', off: ['daily', 'weekly'], check: true };
await call('POST', '/analysis-config', same); await call('POST', '/analysis-config', same);
ok('a page load pushing what is already there writes nothing', writes === 0, writes);
await call('POST', '/analysis-config', { ...same, off: ['weekly'], text: 'Back.' });
g = await call('GET', '/analysis-config');
ok('...and a different one is written', writes === 1 && g.text === 'Back.' && g.off.join() === 'weekly', g);
await call('POST', '/analysis-config', { ...same, check: undefined, off: ['weekly'], text: 'Back.' });
ok('a push that follows a change is always written (KV may answer with a minute ago)', writes === 2, writes);
writes = 0;
for (let i = 0; i < 3; i++) await call('POST', '/daily-reminder', { title: 'R', markdown: '# Read me', check: true });
g = await call('GET', '/daily-reminder');
ok('the Daily Reminder: written once', writes === 1 && g.markdown === '# Read me' && g.updatedAt > 0, { writes, g });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

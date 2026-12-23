// proview-api: league and tournament ids are LoL Esports' long numbers. Anything
// else is refused before it can become a KV key (account 2's 1,000 writes a
// day are shared with backups and weather) or part of the upstream query.
// Run: node tests/proview-ids.test.mjs
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const worker = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../workers2/proview-api/worker.js')).href)).default;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

let puts = 0, upstream = [];
const PV_CACHE = { getWithMetadata: async () => ({ value: null }), get: async () => null, put: async () => { puts++; } };
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u) => { upstream.push(String(u)); return new Response('{"data":{}}'); };
const call = (p) => worker.fetch(new Request('https://proview.test' + p), { PV_CACHE }, { waitUntil() {} });

for (const bad of ['/schedule?leagueId=abc', '/schedule?leagueId=1%26hl%3Dxx', '/tournaments?leagueId=' + '9'.repeat(30), '/standings?tournamentId=x1']) {
  const r = await call(bad);
  ok('refused: ' + bad, r.status === 400);
}
ok('a refused id writes nothing and asks no one', puts === 0 && upstream.length === 0, { puts, upstream });
const r = await call('/standings?tournamentId=115548147890329817');
ok('a real id is fetched and cached once', r.status === 200 && puts === 1 && upstream.length === 1 && upstream[0].endsWith('tournamentId=115548147890329817'), { puts, upstream });
ok('/leagues needs no id', (await call('/leagues')).status === 200);

globalThis.fetch = realFetch;
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

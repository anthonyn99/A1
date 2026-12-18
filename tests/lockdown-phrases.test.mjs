// Lockdown's plain words (Guardian/claude/hooks/phrases.ts): what must act, and
// the ordinary work that must never be mistaken for it.
// Run: node tests/lockdown-phrases.test.mjs
import { parse, matchDevice } from '../Guardian/claude/hooks/phrases.ts';
import { matchDevice as workerMatch } from '../workers/taskhub-reminders/lockdown.js';

let ok = 0, bad = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) ok++; else { bad++; console.log(`  FAIL ${name}\n       got ${g}\n      want ${w}`); }
};
const THIS = { do: 'lock', target: 'this' }, ALL = { do: 'lock', target: 'all' }, UN = { do: 'unlock', target: 'this' }, UNALL = { do: 'unlock', target: 'all' };
const name = (act, n) => ({ do: act, target: { name: n } });
const acts = [
  [THIS, ['lockdown this device', 'lock down my pc', 'lock this computer', 'Lockdown', 'lock down', 'Lock down this PC.', 'hey claude, lock down my pc please', 'lockdwon this device', 'lokdown my pc',
    'lock this pc down', 'can you lock down this computer?', 'put this pc on lockdown', 'put my computer in lockdown mode', 'go into lockdown', 'lockdown mode', 'turn on lockdown', 'activate lockdown',
    'LOCK DOWN THIS DEVICE NOW!!', 'lock-down this device', 'i want to lock down this pc', 'lock dwon my pc', '/lockdown', ' /lockdown ', 'lockdown now', 'ok lock my computer', 'lock the pc']],
  [ALL, ['lock down everything', 'lockdown all my devices', 'lock everything', 'lock down all devices', 'lock all', 'lockdown every device', 'lock all of my computers', 'put everything on lockdown', '/lockdownall', '/lockdown all', 'lock everything down', 'please lock down all my pcs']],
  [UN, ['unlock', 'unlock this device', 'unlock my pc', 'Unlock.', 'unlock this computer please', 'take this pc off lockdown', 'turn off lockdown', 'end lockdown', 'unlokc', 'unlcok my pc', 'un-lock', 'unlockdown', '/unlockdown', '/unlock', 'lift the lockdown', 'lockdown off', 'get my pc out of lockdown']],
  [UNALL, ['unlock everything', 'unlock all devices', 'unlock all', '/unlockall', 'unlock all my devices', 'take everything off lockdown']],
  [name('lock', 'my home pc'), ['lock down my home pc', 'put my home pc on lockdown']],
  [name('lock', 'the laptop'), ['lockdown the laptop', 'lock the laptop down']],
  [name('unlock', 'my home pc'), ['take my home pc off lockdown', 'unlock my home pc']],
  [name('lock', 'home pc'), ['/lockdown home pc']],
  [{ do: 'lock', target: 'remote' }, ['lock my phone']],
  [{ do: 'unlock', target: 'remote' }, ['unlock my phone', 'unlock phone and web']],
  [{ do: 'status' }, ['what\'s locked?', 'lockdown status', 'what is locked', 'whats locked', 'which devices are locked down?', 'is this pc locked?', 'are my devices locked', '/lockdown status', 'show me the lockdown status']],
  [{ do: 'open' }, ['open lockdown', 'open the lockdown page', 'show me lockdown', '/lockdown open', 'lockdown page']],
];
for (const [want, list] of acts) for (const s of list) t(s, parse(s), want);

// Ordinary work: no action, or a name no device has (then it goes to Claude).
const devices = [{ name: 'Home PC' }, { name: 'DESKTOP-7K2' }, { name: 'Veda laptop' }];
const work = ['lock down the API routes', 'lock the file before writing', 'lockdown.html needs a fix', 'unlock the row after the transaction', 'add a lock to insight', 'fix the lockdown page colors',
  'lock it down', 'lock this down', 'lock', 'lock down the home page', 'lock down my home pc firewall rules', 'unlock achievements for new users', 'lock all the tables in the migration', 'continue', 'yes',
  'can you lock down permissions on the bucket', 'lock down this device driver so it only loads once', 'why is this pc locked down every morning at nine', 'how does lockdown work', 'the pc is locked', 'package lock', 'lock the version to 1.2',
  'lock down everything in src except the tests', 'write a function called lockAll', 'lock in the design', 'block this device', 'clock down my pc', 'look down', 'unlocked', 'please continue and then lock down my pc when everything is finished and the tests pass ok',
  'lock down my pc\nand then fix the header', '/compact', '/clear', '/lock', ''];
for (const s of work) {
  const p = parse(s);
  const acted = p && !(typeof p.target === 'object' && !matchDevice(devices, p.target.name));
  t('stays work: ' + s.slice(0, 60), !!acted, false);
}

// One matcher, two homes: the plugin's and the worker's must agree.
for (const n of ['my home pc', 'home', 'the laptop', 'desktop', 'pc', 'veda\'s laptop', 'home page', '', 'computer', 'home pc', 'DESKTOP-7K2'])
  t('same match on both sides: ' + n, matchDevice(devices, n), workerMatch(devices, n));
t('a name two devices share matches neither', matchDevice([{ name: 'Home PC' }, { name: 'Home laptop' }], 'home'), null);

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);

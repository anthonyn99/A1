#!/usr/bin/env node
/**
 * D-1600: setting a repeat on one of Veda's existing tasks must create every
 * occurrence, not just mark the one row. Runs the real save() and savItem
 * lifted from Veda's half of index.html.
 *
 * Run: node tests/veda-repeat-edit.test.js
 *      TH_INDEX=<older index.html> node tests/veda-repeat-edit.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(process.env.TH_INDEX || path.join(__dirname, '..', 'index.html'), 'utf8');
const VEDA = SRC.slice(SRC.lastIndexOf('<script type="text/babel">'));
let fails = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FAIL  ') + m); if (!c) fails++; };
function cut(from, to, after) {
  const a = VEDA.indexOf(from, after ? VEDA.indexOf(after) : 0);
  const b = VEDA.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('not found in index.html: ' + from);
  return VEDA.slice(a, b + to.length);
}
const HELPERS = cut('function dimM(y,m)', 'function toMonIdx(jsd){return jsd===0?6:jsd-1;}') + '\n' + cut('function thSpanEndDate(', '\n}\n');
const SAVE = cut('const save=()=>{', '\n  };\n', 'function Modal({open');
const SAVITEM = cut('const savItem=useCallback(', '\n  },[]);');

// Opens `initial` on `day`, applies `form`, saves; returns the new calendar.
function edit(data, day, initial, form) {
  let state = data;
  const env = {
    window: {}, alert() {}, onClose() {}, useCallback: (f) => f, findSeriesNotifyIdFor: () => null,
    setData: (f) => { state = f(state); }, setMo() {}, setEi() {}, setTitleEditConfirm() {},
    initial, startDateKey: day, type: 'task', title: initial.title, cat: '', time: '',
    repeat: 'none', repeatDays: [], endDate: null, spanDays: 7,
    notifyDate: '', notifyTime: '', notifyRepeat: 'none', notifyRepeatDays: [],
    aiPrep: false, aiNote: '', aiSite: '', ...form,
  };
  new Function(...Object.keys(env), HELPERS + '\n' + SAVITEM + '\nconst onSave=savItem;\n' + SAVE + '\nsave();')(...Object.values(env));
  return state;
}
const D = '2027-01-04';   // a Monday
const row = (x) => ({ id: 't1', type: 'task', title: 'Water plants', category: '', done: false, repeat: 'none', ...x });
const other = { id: 'o1', type: 'task', title: 'Other', done: true };
const end = (year, month, day) => ({ year, month: month - 1, day });
const days = (s) => Object.keys(s).filter((k) => s[k].some((t) => t.title === 'Water plants')).sort();
const rows = (s) => Object.keys(s).sort().flatMap((k) => s[k].filter((t) => t.title === 'Water plants'));

console.log('An existing task starts repeating');
let s = edit({ [D]: [other, row()] }, D, row(), { repeat: 'daily', endDate: end(2027, 1, 18) });
ok(days(s).length === 15 && days(s)[1] === '2027-01-05' && days(s)[14] === '2027-01-18', 'every day: 15 dates through the end date');
ok(rows(s).length === 15 && rows(s)[0].id === 't1' && new Set(rows(s).map((t) => t.id)).size === 15, 'one row per date, the first keeps its id');
ok(rows(s)[0].repeatId && new Set(rows(s).map((t) => t.repeatId)).size === 1, 'all in one series');
ok(rows(s).every((t) => t._originalId === undefined), 'the helper field is not stored');
ok(s[D].some((t) => t.id === 'o1' && t.done), 'the other task that day is untouched');
s = edit({ [D]: [row()] }, D, row(), { repeat: 'weekly', repeatDays: [0, 2], endDate: end(2027, 1, 18) });
ok(days(s).join() === '2027-01-04,2027-01-06,2027-01-11,2027-01-13,2027-01-18', 'specific days: ' + days(s));
s = edit({ '2027-01-31': [row()] }, '2027-01-31', row(), { repeat: 'monthly', endDate: end(2027, 4, 30) });
ok(days(s).join() === '2027-01-31,2027-02-28,2027-03-31,2027-04-30', 'monthly: ' + days(s));
s = edit({ [D]: [row()] }, D, row(), { repeat: 'annually', endDate: end(2029, 1, 4) });
ok(days(s).join() === '2027-01-04,2028-01-04,2029-01-04', 'annually: ' + days(s));
s = edit({ [D]: [row()] }, D, row(), { repeat: 'daily', endDate: end(2027, 1, 6), notifyDate: D, notifyTime: '20:00' });
ok(rows(s).length === 3 && rows(s)[0].notifyRepeat === 'daily' && rows(s).slice(1).every((t) => t._notifyView && t.notifyAt), 'the reminder follows the series');

console.log('No date matches: the task is kept');
for (const [name, form] of [
  ['no weekday picked', { repeat: 'weekly', repeatDays: [], endDate: end(2027, 1, 18) }],
  ['ends before it starts', { repeat: 'daily', endDate: end(2027, 1, 1) }],
]) {
  s = edit({ [D]: [other, row()] }, D, row(), form);
  ok(s[D] && s[D].length === 2 && rows(s).length === 1 && rows(s)[0].id === 't1' && rows(s)[0].repeat === 'none', name);
}

console.log('Other edits behave as before');
s = edit({ [D]: [row()] }, D, row(), { cat: 'home' });
ok(rows(s).length === 1 && rows(s)[0].category === 'home', 'no repeat: one row edited');
const rep = { repeat: 'daily', repeatId: 'r1', repeatDays: [], repeatEndDate: end(2027, 1, 5) };
s = edit({ [D]: [row(rep)], '2027-01-05': [row({ ...rep, id: 't2' })] }, D, row(rep), { repeat: 'daily', endDate: end(2027, 1, 5), cat: 'home' });
ok(rows(s).length === 2 && rows(s)[0].category === 'home' && rows(s)[1].category === '', 'already repeating: no duplicates');
s = edit({ [D]: [row()] }, D, row(), { repeat: 'span', spanDays: 3 });
ok(rows(s).length === 3, 'Next X days: still three rows');

console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
process.exit(fails ? 1 : 0);

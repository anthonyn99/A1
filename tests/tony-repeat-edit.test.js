#!/usr/bin/env node
/**
 * Changing the repeat of something that already repeats must change the days,
 * not only the row that was open (Tony, 2027-01-01: "extending the repeat of
 * something doesn't actually extend it"). Runs the real save(), savItem and the
 * "all future" / "this day only" answers lifted from Tony's half of index.html.
 *
 * Run: node tests/tony-repeat-edit.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const TONY = SRC.slice(SRC.indexOf('function dimM(y,m)'), SRC.lastIndexOf('<script type="text/babel">'));
let fails = 0;
const ok = (c, m, x) => { console.log((c ? '  ok    ' : '  FAIL  ') + m + (c || x === undefined ? '' : '  -> ' + JSON.stringify(x))); if (!c) fails++; };
function cut(from, to, after) {
  const a = TONY.indexOf(from, after ? TONY.indexOf(after) : 0), b = TONY.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('not found in index.html: ' + from);
  return TONY.slice(a, b + to.length);
}
const HELPERS = cut('function dimM(y,m)', 'function thRepeatMaxYears(') .replace(/function thRepeatMaxYears\($/, '') + cut('function thSpanEndDate(', '\n}\n');
const SAVE = cut('const save=()=>{', '\n  };\n', 'function ItemModal(');
const SAVITEM = cut('const savItem=useCallback(', '\n  },[setData]);');
const THIS = cut('const titleEditThisOnly=useCallback(', '\n  },[titleEditConfirm,setData]);');
const ALL = cut('const titleEditAllFuture=useCallback(', '\n  },[titleEditConfirm,setData]);');
const end = (year, month, day) => ({ year, month: month - 1, day });

// Opens the series' row on `day`, applies `form`, saves, answers; returns { data, armed, shown }.
let n = 0;
function edit(data, day, form, answer) {
  const before = JSON.stringify(data), initial = data[day].find((t) => t.title === 'Charge car');
  let state = data, asked = null; const armed = [];
  const run = (code, extra) => {
    const env = {
      window: { thScheduleNotif: (x) => armed.push(x), thCancelNotif() {}, _thPrepRequest: null }, alert() {}, onClose() {},
      React: {}, localStorage: { getItem: () => JSON.stringify(data) }, useCallback: (f) => f, uid: () => 'new' + (++n),
      stateRef: { current: { data } }, setData: (f) => { state = f(state); }, setMo() {}, setEi() {}, setTitleEditConfirm: (x) => { if (x) asked = x; },
      titleEditConfirm: asked, ...extra,
    };
    return new Function(...Object.keys(env), HELPERS.replace(/^function uid\(.*$/m, '') + '\n' + code)(...Object.values(env));
  };
  const shown = run('return thSeriesEnd(data,initial);', { data, initial });
  const nd = initial.notifyAt ? new Date(initial.notifyAt) : null, p = (x) => String(x).padStart(2, '0');
  run(SAVITEM + '\nconst onSave=savItem;\n' + SAVE + '\nsave();', {
    initial, startDateKey: day, type: 'task', title: initial.title, cat: initial.category, time: '', openEnd: { current: shown },
    repeat: initial.repeat, repeatDays: initial.repeatDays || [], endDate: shown, spanDays: 7,
    notifyDate: nd ? nd.getFullYear() + '-' + p(nd.getMonth() + 1) + '-' + p(nd.getDate()) : '', notifyTime: nd ? p(nd.getHours()) + ':' + p(nd.getMinutes()) : '',
    notifyRepeat: initial.notifyRepeat || 'none', notifyRepeatDays: initial.notifyRepeatDays || [], aiPrep: false, aiNote: '', aiSite: '', ...form,
  });
  if (answer) run((answer === 'all' ? ALL + '\ntitleEditAllFuture();' : THIS + '\ntitleEditThisOnly();'));
  ok(JSON.stringify(data) === before, '(the old calendar object is not changed in place)');
  return { data: state, armed, shown, asked: !!asked };
}
const K = (d) => '2027-01-' + String(d).padStart(2, '0');
const at = (k, h) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, h).toISOString(); };
function series(keys, rule, ring) {
  const out = {};
  keys.forEach((k, i) => {
    out[k] = [{ id: 'o' + k, type: 'task', title: 'Other', done: false },
      { id: 's' + k, type: 'task', title: 'Charge car', category: 'urgent', done: i === 0, repeatId: 'R', repeatDays: [], ...rule,
        ...(ring ? { notifyAt: at(k, 20), notifyRepeat: i ? 'none' : rule.repeat, notifyRepeatDays: i ? [] : rule.repeatDays || [], notifyRepeatId: i ? null : 'N', ...(i ? { _notifyView: true } : {}) } : {}) }];
  });
  return out;
}
const mine = (d) => Object.keys(d).sort().flatMap((k) => d[k].filter((t) => t.title === 'Charge car').map((t) => ({ k, ...t })));
const days = (d) => mine(d).map((t) => +t.k.slice(8)).join();

console.log('A later end date');
const base = () => series([1, 2, 3, 4].map(K), { repeat: 'daily', repeatEndDate: end(2027, 1, 4) }, true);
let r = edit(base(), K(2), { endDate: end(2027, 1, 8) });
ok(days(r.data) === '1,2,3,4,5,6,7,8', 'the new days are there', days(r.data));
ok(mine(r.data).every((t) => t.repeatId === 'R') && new Set(mine(r.data).map((t) => t.id)).size === 8, 'one series, every row its own id');
ok(mine(r.data).slice(0, 4).every((t) => t.id === 's' + t.k) && mine(r.data)[0].done && !mine(r.data)[7].done, 'the days it had keep their rows; new ones are not done');
ok(mine(r.data).every((t) => new Date(t.notifyAt).getHours() === 20 && t.notifyAt.length && new Date(t.notifyAt).getDate() === +t.k.slice(8)), 'the 8:00 PM reminder shows on each of its days');
ok(mine(r.data).filter((t) => t.notifyRepeat !== 'none').length === 1 && r.armed.length === 1 && r.armed[0].notifyRepeatId === 'N', 'one row still rings for the whole series', r.armed);
ok(mine(r.data).slice(1).every((t) => t.repeatEndDate.day === 8), 'the later days know the new end');
ok(r.data[K(3)].some((t) => t.title === 'Other'), 'other tasks are untouched');
r = edit(base(), K(1), { endDate: end(2027, 1, 6) });
ok(days(r.data) === '1,2,3,4,5,6' && mine(r.data)[0].done, 'from a day that is done: it stays done');
let d = base(); d[K(3)] = d[K(3)].slice(0, 1);
r = edit(d, K(2), { endDate: end(2027, 1, 6) });
ok(days(r.data) === '1,2,4,5,6', 'a day deleted on purpose stays deleted', days(r.data));

console.log('A row whose stored end was never filled in (saved before the fix)');
d = base(); d[K(4)][1].repeatEndDate = end(2027, 1, 9);
r = edit(d, K(4), {});
ok(r.shown.day === 4, 'the editor shows the day it really ends', r.shown);
ok(days(r.data) === '1,2,3,4', 'saving without a change adds nothing');
ok(days(edit(d, K(4), { endDate: end(2027, 1, 9) }).data) === '1,2,3,4,5,6,7,8,9', 'picking the later date fills it in');

console.log('An earlier end date, and a new "how often"');
r = edit(base(), K(2), { endDate: end(2027, 1, 3) });
ok(days(r.data) === '1,2,3', 'the days past the new end go', days(r.data));
r = edit(base(), K(2), { repeat: 'weekly', repeatDays: [0, 2], endDate: end(2027, 1, 20) });
ok(days(r.data) === '1,2,4,6,11,13,18,20', 'every day → Mon and Wed: only those days from here on', days(r.data));
ok(r.armed.length === 1 && r.armed[0].notifyRepeat === 'weekly' && r.armed[0].notifyRepeatDays.join() === '0,2', 'and the reminder rings on those days', r.armed);
r = edit(series(['2027-01-31', '2027-02-28'], { repeat: 'monthly', repeatEndDate: end(2027, 2, 28) }), '2027-02-28', { endDate: end(2027, 4, 30) });
ok(mine(r.data).map((t) => t.k).join() === '2027-01-31,2027-02-28,2027-03-31,2027-04-30', 'monthly on the 31st stays on the 31st', mine(r.data).map((t) => t.k));
r = edit(series(['2026-01-04', '2027-01-04'], { repeat: 'annually', repeatEndDate: end(2027, 1, 4) }), '2027-01-04', { endDate: end(2029, 1, 4) });
ok(mine(r.data).map((t) => t.k).join() === '2026-01-04,2027-01-04,2028-01-04,2029-01-04', 'yearly', mine(r.data).map((t) => t.k));

console.log('With a new title or reminder time in the same save');
r = edit(base(), K(2), { title: 'Charge car tonight', endDate: end(2027, 1, 6) }, 'all');
const ren = Object.keys(r.data).sort().filter((k) => r.data[k].some((t) => t.title === 'Charge car tonight')).map((k) => +k.slice(8)).join();
ok(r.asked && ren === '2,3,4,5,6', 'all future: renamed and extended', ren);
r = edit(base(), K(2), { title: 'Charge car tonight', endDate: end(2027, 1, 6) }, 'this');
ok(days(r.data) === '1,3,4,5,6' && r.data[K(2)].some((t) => t.title === 'Charge car tonight' && !t.repeatId), 'this day only: that day is renamed, the rest is extended', days(r.data));
r = edit(base(), K(2), { notifyTime: '21:30', endDate: end(2027, 1, 6) }, 'all');
ok(days(r.data) === '1,2,3,4,5,6' && mine(r.data).slice(1).every((t) => new Date(t.notifyAt).getHours() === 21 && !t._rule), 'a new reminder time reaches the added days', mine(r.data));
r = edit(base(), K(2), { cat: 'work' });
ok(days(r.data) === '1,2,3,4' && r.data[K(2)][1].category === 'work' && r.data[K(3)][1].category === 'urgent', 'no repeat change: only this day is saved, as before');

console.log(fails ? '\n' + fails + ' failed' : '\nall passed');
process.exit(fails ? 1 : 0);

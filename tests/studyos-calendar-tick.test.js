#!/usr/bin/env node
/**
 * D-1280: ticking a task in StudyOS's month grid must refresh Upcoming and the
 * stats, like every other tick box.
 *
 * Run: node tests/studyos-calendar-tick.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const src = fs.readFileSync(path.join(__dirname, '..', 'V1/StudyOS/js/studyos.js'), 'utf8').replace(/\r\n/g, '\n');
let fail = 0;
const ok = (name, cond) => { console.log((cond ? '  ok   ' : '  FAIL ') + name); if (!cond) fail++; };
const fn = (name) => {
  const m = new RegExp('^function ' + name + '\\([^)]*\\) \\{\\n[\\s\\S]*?^\\}', 'm').exec(src);
  if (!m) throw new Error('studyos.js no longer defines ' + name);
  return m[0];
};

function setup(phone) {
  const { document } = new JSDOM('<div id="cal-month-label"></div><div id="cal-cells"></div><div id="upcoming-list"></div>').window;
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const today = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
  const task = { id: 'a', name: 'Essay', dueDate: today, done: false };
  const calls = { saves: 0, stats: 0, mirror: [], days: [] };
  const window = { _vedaTogTask: (id, done) => calls.mirror.push([id, done]) };
  new Function('document', 'window', 'tasks', 'calls', 'phone', `
    const events = [], classes = [], currentClassId = null, calDate = new Date(), _sosDayOpen = null;
    const EVENT_COLORS = {}, PRIORITY_COLORS = {}, SOI = { checkBold: '<svg></svg>' };
    const _sosEl = (id) => document.getElementById(id);
    const _sosCalLinesOnly = () => phone;
    const sosOpenDay = (d) => calls.days.push(d);
    const persistTasks = () => { calls.saves++; };
    const updateStats = () => { calls.stats++; };
    const escHtml = String, formatDate = String, _sosFmtTime = String;
    const sosPastel = String, sosClassName = String;
    const openEditTask = () => {}, openAddEvent = () => {}, renderClassTasks = () => {}, _sosRenderDay = () => {};
    ${fn('renderCalendar')}
    ${fn('renderUpcoming')}
    ${fn('toggleTaskDone')}
    renderCalendar();
  `)(document, window, [task], calls, phone);
  return {
    task, calls, today,
    box: () => document.querySelector('#cal-cells .task-tick'),
    row: () => document.querySelector('#cal-cells .cal-event.task'),
    upcoming: () => document.getElementById('upcoming-list').textContent,
  };
}

const d = setup(false);
ok('an open task starts in Upcoming', d.upcoming().includes('Essay'));
d.box().click();
ok('the tick finishes the task', d.task.done === true);
ok('it leaves Upcoming', !d.upcoming().includes('Essay'));
ok('the stats are redrawn', d.calls.stats === 1);
ok('the grid shows it done', d.row().classList.contains('done') && d.box().classList.contains('on'));
ok('it is saved once', d.calls.saves === 1);
ok('TaskHub is told once', JSON.stringify(d.calls.mirror) === '[["t_a",true]]');
d.box().click();
ok('a second tick reopens it and it returns to Upcoming', d.task.done === false && d.upcoming().includes('Essay'));

const m = setup(true);
m.box().click();
ok('on a phone the tap opens the day and changes nothing',
  m.calls.days.join() === m.today && m.task.done === false && m.calls.saves === 0);

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);

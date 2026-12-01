// Tests for js/modules/lesson-video.js — Watch mode's script (a lesson as
// a narrated video).
//
//   "the video is the lesson"   every step is a scene, in order; walkthrough
//       frames and code annotations each get their own beat, so the stage
//       moves in time with the voice.
//   "a check waits, then answers"   question, a pause to think, the answer.
//   "a voice never reads markup"   no **, backticks, code, undefined.
// Run with:  node scripts/test-lesson-video.mjs
import * as v2 from '../StudyOS/js/modules/lesson-v2.js';
import * as vid from '../StudyOS/js/modules/lesson-video.js';
import { TREENODE, BST_SEARCH } from './fixtures/lesson-v2.mjs';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const lessonOf = (fx) => v2.validateLessonV2(clone(fx)).value.lesson;
const allSaid = (scenes) => scenes.flatMap((s) => s.beats.map((b) => b.say));
const clean = (s) => !/\*\*|`|undefined|```|<\/?\w|\{\{|⟪|⟦/.test(s);

const CARDS = [
  { q: 'What does a BST keep to the left of a node?', a: 'Smaller keys.' },
  { q: 'Search in a balanced BST is {{1::O(log n)}}.', a: '' },
];

for (const [name, fx] of [['TREENODE', TREENODE], ['BST_SEARCH', BST_SEARCH]]) {
  console.log(`\nscriptOf — ${name}`);
  const L = lessonOf(fx);
  const topic = { id: 't1', title: 'Topic', summary: 'A summary.', lesson: L };
  const scenes = vid.scriptOf(topic, CARDS);
  t('one scene per step, then the cards', scenes.length === L.steps.length + 1, scenes.map((s) => s.kind));
  t('scenes follow the steps in order', scenes.slice(0, -1).every((s, i) => s.block === i && s.kind === L.steps[i].type));
  t('every scene says something', scenes.every((s) => s.beats.some((b) => b.say)));
  t('the first beat opens with the lesson title', scenes[0].beats[0].say.startsWith(vid.speakable(L.title)), scenes[0].beats[0]);
  const said = allSaid(scenes);
  t('no markup, code or "undefined" is ever read', said.every(clean), said.filter((s) => !clean(s)));
  L.steps.forEach((st, i) => {
    const beats = scenes[i].beats;
    if (st.type === 'walkthrough') {
      const frames = beats.filter((b) => b.show.frame != null && b !== beats[0]);
      t(`walkthrough: a beat per frame (${st.diagram.frames.length})`, frames.length === st.diagram.frames.length && frames.every((b, k) => b.show.frame === k), beats);
    }
    if (st.type === 'code') {
      const n = (st.code.annotations || []).length;
      const lines = beats.filter((b) => b.show.line != null);
      t(`code: a beat per annotation (${n})`, lines.length === n && lines.every((b) => /^Line \d+:/.test(b.say)), lines);
    }
    if (st.check) {
      const q = beats.findIndex((b) => b.pauseMs >= 3000);
      const r = beats.findIndex((b) => b.show.reveal === true);
      t(`${st.type} "${st.heading}": asks, pauses, then reveals`, q >= 0 && r === q + 1, beats);
      const ans = Array.isArray(st.check.answer) ? st.check.answer[0] : st.check.answer;
      t(`${st.type} "${st.heading}": the reveal says the answer`, beats[r] && beats[r].say.includes(vid.speakable(String(ans)).split(' ')[0]), [ans, beats[r]]);
    }
    if (st.type === 'recap') t('recap: a beat per takeaway', beats.length >= (st.takeaways || []).length);
  });
  const last = scenes[scenes.length - 1];
  t('the key cards come last, front then back', last.kind === 'cards' && last.block === L.steps.length
    && last.beats.slice(1).map((b) => b.show.side).join() === 'front,back,front,back', last.beats.map((b) => b.show));
  t('a card front pauses before its back', last.beats[1].pauseMs >= 2000);
}

console.log('\nscriptOf — v1 lessons, gaps, no cards');
{
  const topic = { id: 't2', title: 'Hashing', summary: 'Keys to slots.', gaps: [{ page: 3, text: 'Load factor is n / m.' }], lesson: { blocks: [
    { kind: 'read', title: 'What a hash does', markdown: 'A **hash** maps a key to a slot.\n\n- fast\n- usually O(1)' },
    { kind: 'steps', title: 'Insert', steps: [{ title: 'Hash', body: 'Compute `h(k)`.' }, { title: 'Place', body: 'Put it in slot h(k).' }] },
    { kind: 'check', title: 'Check yourself', questions: [{ q: 'Average lookup?', choices: ['O(1)', 'O(n)'], answer: 'O(1)', explanation: 'Few collisions.' }] },
    { kind: 'recap', points: ['Hash, then place.', 'Collisions chain.'] },
  ] } };
  const scenes = vid.scriptOf(topic, []);
  t('a scene per block plus the document lines, no cards scene', scenes.map((s) => s.kind).join() === 'read,steps,check,recap,source', scenes.map((s) => s.kind));
  t('steps reveal one at a time', scenes[1].beats.filter((b) => b.show.shown).map((b) => b.show.shown).join() === '1,1,2', scenes[1].beats);
  const chk = scenes[2].beats;
  t('v1 check: question with a think pause, then the answer', chk[1].pauseMs >= 3000 && chk[2].show.reveal === 0 && /answer is: O of 1/.test(chk[2].say), chk);
  t('the document lines are read', scenes[4].beats.some((b) => b.say.includes('Load factor')));
  t('nothing is read as markup', allSaid(scenes).every(clean), allSaid(scenes).filter((s) => !clean(s)));
  t('no lesson, no video', vid.scriptOf({ id: 'x' }).length === 0);
}

console.log('\nspeakable / sentences / cardSpeech');
{
  const s = vid.speakable('Use **`root.left`** first.\n\n```java\nint x = 1;\n```\nThen O(n log n), a -> b, x != y, i.e. done.');
  t('markdown and code are dropped', !/[*`]|int x/.test(s), s);
  t('the code is mentioned instead', s.includes('Here’s the code'), s);
  t('symbols become words', /O of n log n/.test(s) && / to b/.test(s) && /not equal to/.test(s) && /that is/.test(s), s);
  t('empty / missing text is empty', vid.speakable(undefined) === '' && vid.speakable(null) === '' && vid.speakable('') === '');
  t('a blank is said "blank"', /blank/.test(vid.speakable('107 > 100 → ___.')));
  t('O(n^2) reads as squared', /O of n squared/.test(vid.speakable('O(n^2)')));
  const long = 'One clause, ' + 'and another clause, '.repeat(20) + 'the end.';
  const parts = vid.sentences(`First sentence. Second one! ${long}`);
  t('sentences split at . ! ?', parts[0] === 'First sentence.' && parts[1] === 'Second one!', parts);
  t('a long sentence is cut under the limit', parts.every((p) => p.length <= 220), parts.map((p) => p.length));
  t('cutting loses no words', parts.join(' ').replace(/\s+/g, ' ') === `First sentence. Second one! ${long}`.replace(/\s+/g, ' ').trim());
  const cz = vid.cardSpeech({ q: 'Search is {{1::O(log n)}} when balanced.', a: '' });
  t('cloze front says blank, back says the answer', /blank/.test(cz.front) && !/log/.test(cz.front) && /O of log n/.test(cz.back), cz);
  const basic = vid.cardSpeech({ q: 'What is **h(k)**?', a: 'The slot for `k`.' });
  t('basic card: front is the question, back the answer', basic.front === 'What is h(k)?' && basic.back === 'The slot for k.', basic);
  t('estimateSeconds scales with speed', vid.estimateSeconds('one two three four five six', 2) < vid.estimateSeconds('one two three four five six', 1));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

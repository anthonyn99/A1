// Tests for js/modules/lesson-video.js — the explainer video's script and
// timeline (Watch).
//
//   "the explainer teaches THIS lesson"   every step covered, every visual
//       cue pointing at the lesson's own data — or a repair ask.
//   "a bad cue loses a highlight, not the video"   a frame, id or code line
//       that does not exist is dropped.
//   "the picture never drifts from the voice"   the timeline comes from the
//       voice's own timings; a question's answer waits after a think gap.
// Run with:  node scripts/test-lesson-video.mjs
import * as v2 from '../StudyOS/js/modules/lesson-v2.js';
import * as vid from '../StudyOS/js/modules/lesson-video.js';
import { TREENODE, BST_SEARCH } from './fixtures/lesson-v2.mjs';
import { explainerFor } from './fixtures/explainer.mjs';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const lessonOf = (fx) => v2.validateLessonV2(clone(fx)).value.lesson;

for (const [name, fx] of [['TREENODE', TREENODE], ['BST_SEARCH', BST_SEARCH]]) {
  console.log(`\nvalidateExplainer — ${name}`);
  const L = lessonOf(fx);
  const r = vid.validateExplainer(explainerFor(L), L);
  t('a script that teaches every step validates', !!r.value, r.error);
  const S = r.value;
  t('every lesson step has a scene', L.steps.every((_, i) => S.scenes.some((s) => s.step === i)));
  t('no markup survives in a line', S.scenes.every((s) => s.lines.every((l) => !/[*`#]/.test(l.say))));
  const q = S.scenes.find((s) => s.kind === 'question');
  t('a question answers on its last line', q && q.lines.findIndex((l) => l.reveal) === q.lines.length - 1, q);
  t('empty cues are not stored', S.scenes.every((s) => s.lines.every((l) => !('frame' in l) || l.frame >= 0)));
}

console.log('\nvalidateExplainer — repairs and drops');
{
  const L = lessonOf(BST_SEARCH);
  const walk = L.steps.findIndex((s) => s.type === 'walkthrough');
  const code = L.steps.findIndex((s) => s.code);
  const raw = explainerFor(L);
  const ws = raw.scenes.find((s) => s.step === walk);
  ws.lines[0].frame = 99; ws.lines[0].highlight = ['ghost', ws.lines[1].highlight[0]];
  const cs = raw.scenes.find((s) => s.step === code);
  cs.lines[1].line = 999;
  cs.lines[0].say = 'Look at **this** `code`:\n```java\nint x;\n```';
  const r = vid.validateExplainer(raw, L);
  const W = r.value.scenes.find((s) => s.step === walk), C = r.value.scenes.find((s) => s.step === code);
  t('a frame that does not exist is dropped', !('frame' in W.lines[0]), W.lines[0]);
  t('an id that does not exist is dropped, a real one kept', W.lines[0].highlight.length === 1 && W.lines[0].highlight[0] !== 'ghost', W.lines[0]);
  t('a code line past the end is dropped', !('line' in C.lines[1]), C.lines[1]);
  t('markup is spoken, not read', C.lines[0].say === 'Look at this code: Here’s the code.', C.lines[0].say);

  const bad = explainerFor(L);
  bad.scenes.find((s) => s.step === code).kind = 'figure';
  const r2 = vid.validateExplainer(bad, L);
  t('a visual the step cannot show is a repair reason', r2.error && /cannot be shown as "figure"/.test(r2.error), r2.error);

  const thin = explainerFor(L);
  thin.scenes = thin.scenes.filter((s) => s.step < 0 || s.step < 3);
  const r3 = vid.validateExplainer(thin, L);
  t('steps left untaught are a repair reason', r3.error && /not taught: 3, 4, 5, 6/.test(r3.error), r3.error);

  const short = { title: 'x', scenes: L.steps.map((_, i) => ({ kind: 'keyterms', step: i, terms: ['a'], items: [], lines: [{ say: 'Short.' }] })) };
  const r4 = vid.validateExplainer(short, L);
  t('too little narration is a repair reason', r4.error && /should be about 700-1000/.test(r4.error), r4.error);

  const noReveal = explainerFor(L);
  noReveal.scenes.forEach((s) => s.lines.forEach((l) => { l.reveal = false; }));
  const r5 = vid.validateExplainer(noReveal, L);
  t('a question with no reveal answers on its last line', r5.value && r5.value.scenes.filter((s) => s.kind === 'question').every((s) => s.lines[s.lines.length - 1].reveal));
  t('not JSON-shaped is an error', !!vid.validateExplainer(null, L).error && !!vid.validateExplainer({ scenes: 3 }, L).error);
  t('the running example can be a diagram scene (step -1)', !!vid.validateExplainer({ ...explainerFor(L), scenes: [{ kind: 'diagram', step: -1, terms: [], items: [], lines: [{ say: 'The example.' }] }, ...explainerFor(L).scenes] }, L).value);
}

console.log('\nthe prompt');
{
  const L = lessonOf(BST_SEARCH);
  const p = vid.explainerPrompt({ title: 'BST search', lesson: L, gaps: [{ page: 2, text: 'Height is the longest path.' }] }, 'more examples');
  const walk = L.steps.find((s) => s.type === 'walkthrough');
  t('it carries every step of the lesson', L.steps.every((s) => !s.heading || p.includes(JSON.stringify(s.heading).slice(1, -1))));
  t('it carries the diagram ids and frame notes to cue', [...v2.idsOf(walk.diagram)].every((id) => p.includes(`"${id}"`)) && p.includes(walk.diagram.frames[0].note.slice(0, 20)));
  t('it carries the document lines no lesson teaches', p.includes('Height is the longest path.'));
  t('it carries her note', p.includes('more examples'));
  t('it asks for spoken words, not a reading', /Do NOT read headings/.test(p));
}

console.log('\ntimeline');
{
  const L = lessonOf(BST_SEARCH);
  const S = vid.validateExplainer(explainerFor(L), L).value;
  const lines = vid.linesOf(S);
  let a = 0;
  const voice = lines.map((x, k) => { const v = { start: a, dur: 1000 + k, words: x.split(' ').map((w, j) => ({ t: j * 100, d: 90, text: w })) }; a += v.dur; return v; });
  const tl = vid.timelineOf(S, voice);
  const reveals = S.scenes.reduce((n, s) => n + s.lines.filter((l) => l.reveal).length, 0);
  t('one speech segment per line', tl.segs.filter((s) => s.kind === 'speech').length === lines.length);
  t('a think gap before each answer', tl.segs.filter((s) => s.kind === 'think').length === reveals
    && tl.segs.every((s, i) => s.kind !== 'think' || (tl.segs[i + 1].kind === 'speech' && S.scenes[tl.segs[i + 1].scene].lines[tl.segs[i + 1].line].reveal)));
  t('the total is the voice plus the gaps', tl.total === a + reveals * vid.THINK_MS, [tl.total, a]);
  t('speech keeps its place in the MP3', tl.segs.filter((s) => s.kind === 'speech').every((s, k) => s.aStart === voice[k].start));
  const mid = tl.segs[5];
  const p = vid.at(tl, mid.at + 10);
  t('at() finds the segment and how far in', p.seg === mid && p.into === 10, p);
  t('at() clamps past the end', vid.at(tl, tl.total + 999).seg === tl.segs[tl.segs.length - 1]);
  const s3 = vid.sceneStart(tl, 3);
  t('sceneStart is the scene’s first segment', vid.at(tl, s3).seg.scene === 3 && vid.at(tl, s3 - 1).seg.scene === 2);
  const bi = S.scenes.findIndex((s) => s.kind === 'bullets');
  const times = vid.revealTimes(tl, bi, S.scenes[bi].items);
  t('points appear in order, inside their scene', times.every((x, k) => k === 0 || x >= times[k - 1]) && times[0] >= vid.sceneStart(tl, bi), times);
  const packed = vid.packLines(voice);
  t('the voice timings pack and unpack unchanged', JSON.stringify(vid.unpackLines(packed)) === JSON.stringify(voice));
  t('packing makes them smaller', JSON.stringify(packed).length < JSON.stringify(voice).length * 0.75);
  t('fmt shows m:ss', vid.fmt(65400) === '1:05' && vid.fmt(0) === '0:00');
}

console.log('\nspeakable');
{
  const s = vid.speakable('Use **`root.left`** first.\n\n```java\nint x = 1;\n```\nThen O(n log n), a -> b, x != y, i.e. done.');
  t('markdown and code are dropped', !/[*`]|int x/.test(s), s);
  t('symbols become words', /O of n log n/.test(s) && / to b/.test(s) && /not equal to/.test(s) && /that is/.test(s), s);
  t('"null" is kept, "undefined" is not', vid.speakable('reach null') === 'reach null' && vid.speakable(undefined) === '');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// A model-shaped explainer script for a v2 lesson (lesson-video.js), as the
// AI would send it: every field present, unused ones empty. Each step gets a
// scene of a kind it allows, so it passes validateExplainer as is.
import { idsOf } from '../../StudyOS/js/modules/lesson-v2.js';

const FILL = 'Take it slowly and picture it as I go, because this is the part that makes the rest of the lesson click.';
const L = (say, o = {}) => ({ say, frame: -1, highlight: [], line: 0, reveal: false, ...o });

export function explainerFor(lesson) {
  const scenes = [{ kind: 'title', step: -1, terms: [lesson.title, 'An explainer'], items: [],
    lines: [L(`Hey, let's talk about ${lesson.title}. ${FILL}`)] }];
  lesson.steps.forEach((s, i) => {
    const d = s.diagram || (s.check && s.check.diagram);
    const base = { step: i, terms: [], items: [] };
    if (s.check) {
      scenes.push({ ...base, kind: 'question', lines: [L(`Quick question for you: ${s.check.prompt} ${FILL}`), L('Take a second and think about it.'),
        L(`The answer is ${Array.isArray(s.check.answer) ? s.check.answer.join(', then ') : s.check.answer}. ${s.check.explanation || FILL}`, { reveal: true })] });
    } else if (s.code) {
      const anns = s.code.annotations || [];
      scenes.push({ ...base, kind: 'code', lines: [L(`Now look at the code. ${FILL}`), ...anns.map((a) => L(`On this line, ${a.note} ${FILL}`, { line: a.line }))] });
    } else if (d) {
      const ids = [...idsOf(d)];
      const frames = d.frames || [];
      scenes.push({ ...base, kind: 'diagram', lines: frames.length
        ? frames.map((f, k) => L(`${f.note || 'Next frame.'} ${FILL}`, { frame: k, highlight: ids.slice(0, 1) }))
        : [L(`Here is the picture. ${FILL}`, { highlight: ids.slice(0, 1) }), L(`Notice how it fits together. ${FILL}`)] });
    } else if (s.type === 'compare') {
      scenes.push({ ...base, kind: 'compare', lines: [L(`On the left, ${s.compare.left.label}. ${FILL}`), L(`And on the right, ${s.compare.right.label}. ${FILL}`)] });
    } else if (s.type === 'recap') {
      scenes.push({ ...base, kind: 'bullets', items: (s.takeaways || []).slice(0, 6).map((x) => x.replace(/[`*]/g, '').slice(0, 80)),
        lines: (s.takeaways || ['Recap.']).slice(0, 6).map((x) => L(`${x} ${FILL}`)) });
    } else {
      scenes.push({ ...base, kind: 'keyterms', terms: [(s.heading || 'Idea').split(' ').slice(0, 3).join(' ')],
        lines: [L(`${s.heading || 'Here is an idea'}. ${FILL}`), L(`So remember this one. ${FILL}`)] });
    }
  });
  return { title: lesson.title, scenes };
}

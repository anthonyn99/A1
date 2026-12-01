/* ============================================================================
 * StudyOS — Watch mode: a lesson as a narrated video  (pure, no DOM)
 * ============================================================================
 * scriptOf(topic, cards) turns a lesson (v1 or v2) and its key cards into
 * SCENES, one per lesson screen, each a list of BEATS the player speaks in
 * order:
 *   { say, show, pauseMs }
 *   say      plain speech text ('' = a silent beat)
 *   show     what the stage draws while it is said:
 *              {}                 the step as it opens
 *              {frame: n}         walkthrough frame n
 *              {line: n}          code line n (its linked diagram lights up)
 *              {reveal: true}     a v2 check with its answer shown
 *              {reveal: q}        a v1 check with questions 0..q answered
 *              {shown: n}         a v1 step-by-step block with n steps shown
 *              {card: k, side}    key card k, 'front' or 'back'
 *   pauseMs  silence after it (a check's "think" pause, a card's front)
 *
 * Nothing is generated or stored: the script is rebuilt from the lesson each
 * time, so the video always matches the lesson and its cards exactly.
 * ------------------------------------------------------------------------- */

const THINK_MS = 4000;      // after a question, before the answer
const CARD_MS = 2500;       // a card's front, before its back
const FRAME_MS = 600;       // a beat between walkthrough frames

const LEAD = { key: 'Key point:', trap: 'Watch out:', analogy: 'Think of it like this:', exam: 'Exam tip:', tip: 'Tip:' };

/** Markdown / model text → what a voice should read. Never throws, never
 *  returns markup or "undefined" ("null" is a real word in these lessons). */
export function speakable(text) {
  if (text == null) return '';
  let t = String(text);
  t = t.replace(/```[\s\S]*?(```|$)/g, ' Here’s the code. ');
  t = t.replace(/\{\{(?:c?\d+::)?([^}]*?)(?:::[^}]*)?\}\}/g, '$1');      // a cloze (cards.js CLOZE_RE)
  t = t.replace(/_{3,}|\{\{blank\}\}/g, ' blank ');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');                          // images
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');                        // links
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');                             // headings
  t = t.replace(/^\s*>\s?/gm, '');                                      // quotes
  t = t.replace(/^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/gm, (_, s) => /[.!?:;]$/.test(s.trim()) ? s : s + '.');   // list items read as sentences
  t = t.replace(/^\s*\|?\s*:?-{2,}.*$/gm, '');                          // table rules
  t = t.replace(/\s*\|\s*/g, ', ');                                     // table cells
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2');
  t = t.replace(/[*_~]{2,}/g, '');
  t = t.replace(/\bO\(\s*([^)]+?)\s*\)/g, (_, x) => 'O of ' + x.replace(/\^2/g, ' squared').replace(/\^(\w+)/g, ' to the $1'));
  t = t.replace(/\be\.g\.,?/gi, 'for example,').replace(/\bi\.e\.,?/gi, 'that is,').replace(/\betc\./gi, 'and so on.');
  t = t
    .replace(/\s*(<=|≤)\s*/g, ' less than or equal to ').replace(/\s*(>=|≥)\s*/g, ' greater than or equal to ')
    .replace(/\s*(!==|!=|≠)\s*/g, ' not equal to ').replace(/\s*(===|==)\s*/g, ' equals ')
    .replace(/\s*(=>|⇒)\s*/g, ' gives ').replace(/\s*(->|→|⟶)\s*/g, ' to ').replace(/\s*(<-|←)\s*/g, ' from ')
    .replace(/\s+>\s+/g, ' greater than ').replace(/\s+<\s+/g, ' less than ')
    .replace(/\s*≈\s*/g, ' about ').replace(/\s*&&\s*/g, ' and ').replace(/\s*\|\|\s*/g, ' or ');
  t = t.replace(/[⟪⟫⟦⟧<>{}\\]/g, ' ');
  t = t.replace(/\bundefined\b/g, '');
  return t.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])\1+/g, '$1').replace(/^[\s,.;:]+/, '').trim();
}

/** Text → sentences, each short enough to speak in one utterance (Chrome
 *  cuts long utterances off). A long sentence splits at a comma/semicolon. */
export function sentences(text, max = 220) {
  const s = String(text || '').trim();
  if (!s) return [];
  const out = [];
  for (const part of s.split(/(?<=[.!?])\s+(?=["'(\[]?[A-Z0-9])/)) {
    let rest = part.trim();
    while (rest.length > max) {
      const cut = Math.max(rest.lastIndexOf(', ', max), rest.lastIndexOf('; ', max));
      const at = cut > max / 3 ? cut + 1 : (rest.lastIndexOf(' ', max) > 0 ? rest.lastIndexOf(' ', max) : max);
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

/** Spoken pieces joined into one say, each ending as a sentence. */
function say(...parts) {
  return parts.map(speakable).filter(Boolean).map((p) => (/[.!?:]$/.test(p) ? p : p + '.')).join(' ').replace(/:\./g, ':');
}
const beat = (s, show = {}, pauseMs = 0) => ({ say: s, show, pauseMs });

function calloutBeats(list) {
  return (list || []).filter((c) => c && c.text).map((c) => beat(say(`${LEAD[c.kind] || ''} ${c.text}`)));
}
const caption = (d) => (d && d.caption ? say(d.caption) : '');

const answerOf = (c) => (Array.isArray(c.answer) ? (c.format === 'order' ? c.answer.join(', then ') : c.answer[0]) : c.answer);
function listOf(items, joiner) {
  const xs = (items || []).map(speakable).filter(Boolean);
  if (xs.length < 2) return xs.join('');
  return `${xs.slice(0, -1).join('; ')}; ${joiner} ${xs[xs.length - 1]}`;
}

/** A v2 check: the question (and options), a pause to think, the answer. */
function checkBeats(check) {
  if (!check || !check.prompt) return [];
  let q = check.prompt;
  if (check.format === 'mcq' && (check.options || []).length) q = `${speakable(q)} Is it: ${listOf(check.options, 'or')}?`;
  else if (check.format === 'order') q = `${speakable(q)} Put these in order: ${listOf(check.options, 'and')}.`;
  else if (check.format === 'predict-output') q = `${speakable(q)} What does it print?`;
  return [
    beat(say('Quick check.', q), {}, THINK_MS),
    beat(say(`The answer is: ${answerOf(check)}`, check.explanation || ''), { reveal: true }),
  ];
}

function stepBeats(step, lesson) {
  const head = say(step.heading || '');
  const body = say(step.body || '');
  const intro = beat([head, body].filter(Boolean).join(' '));
  const out = [];
  switch (step.type) {
    case 'hook':
      out.push(intro);
      if (lesson.whyItMatters) out.push(beat(say('Why it matters:', lesson.whyItMatters)));
      if (step.diagram) out.push(beat(caption(step.diagram)));
      break;
    case 'code': {
      out.push(beat([head, body, step.code ? 'Here’s the code.' : ''].filter(Boolean).join(' ')));
      const anns = ((step.code && step.code.annotations) || []).filter((a) => a && a.line).sort((a, b) => a.line - b.line);
      anns.forEach((a) => out.push(beat(say(`Line ${a.line}:`, a.note || ''), { line: a.line })));
      break;
    }
    case 'walkthrough': {
      const frames = (step.diagram && step.diagram.frames) || [];
      out.push(beat([head, body, caption(step.diagram)].filter(Boolean).join(' '), frames.length ? { frame: 0 } : {}));
      frames.forEach((f, k) => out.push(beat(say(f.note || ''), { frame: k }, f.note ? 0 : FRAME_MS * 2)));
      break;
    }
    case 'compare': {
      out.push(intro);
      for (const side of ['left', 'right']) {
        const p = step.compare && step.compare[side];
        if (p) out.push(beat(say(p.label || '', p.body || '', p.diagram ? p.diagram.caption : '', p.code ? 'Here’s its code.' : '')));
      }
      break;
    }
    case 'check':
    case 'practice':
      out.push(intro, ...(step.diagram ? [beat(caption(step.diagram))] : []), ...checkBeats(step.check));
      break;
    case 'recap':
      out.push(beat([head || say('Key takeaways.'), body].filter(Boolean).join(' ')));
      (step.takeaways || []).forEach((x) => out.push(beat(say(x))));
      break;
    case 'figure':
      out.push(beat([head, say(`Here’s the figure from page ${Number(step.page) || 0} of the document.`), body].filter(Boolean).join(' ')));
      break;
    default:                                   // concept, diagram, trap
      out.push(beat([step.type === 'trap' && head ? say('Trap:', step.heading) : head, body].filter(Boolean).join(' ')));
      if (step.diagram) out.push(beat(caption(step.diagram)));
      if (step.code) out.push(beat('Here’s the code.'));
  }
  out.push(...calloutBeats(step.callouts));
  return out.filter((b) => b.say || b.pauseMs || Object.keys(b.show).length);
}

function blockBeats(b) {
  const title = say(b.title || '');
  switch (b.kind) {
    case 'read':
    case 'example':
      return [beat([title, say(b.markdown || '')].filter(Boolean).join(' '))];
    case 'steps':
      return [
        ...(title ? [beat(title, { shown: 1 })] : []),
        ...(b.steps || []).map((st, k) => beat(say(`Step ${k + 1}.`, st.title || '', st.body || ''), { shown: k + 1 })),
      ];
    case 'check':
      return [
        beat(title || say('Check yourself.')),
        ...(b.questions || []).flatMap((q, qi) => [
          beat(say(`Question ${qi + 1}.`, q.q || '') + ((q.choices || []).length ? ` Is it: ${listOf(q.choices, 'or')}?` : ''), {}, THINK_MS),
          beat(say(`The answer is: ${q.answer}`, q.explanation || ''), { reveal: qi }),
        ]),
      ];
    case 'recap':
      return [beat(title || say('Recap.')), ...(b.points || []).map((p) => beat(say(p)))];
    case 'figure':
      return [beat([title, say(`Here’s the figure from page ${Number(b.page) || 0} of the document.`), say(b.markdown || '')].filter(Boolean).join(' '))];
    case 'source':
      return [beat(say(b.title || 'Also in the document.', 'These lines are exactly as the document has them.')),
        ...(b.lines || []).map((g) => beat(say(g.text || '')))];
    default:
      return [beat([title, say(b.markdown || '')].filter(Boolean).join(' '))];
  }
}

/** A card's two sides as speech. Cloze: the blank is said as "blank". */
export function cardSpeech(card) {
  const q = String((card && (card.q != null ? card.q : card.front)) || '');
  const a = String((card && (card.a != null ? card.a : card.back)) || '');
  const CLOZE = /\{\{(?:c?\d+::)?([\s\S]+?)(?:::[\s\S]*?)?\}\}/g;    // cards.js CLOZE_RE
  if (CLOZE.test(q)) {
    return { front: say(q.replace(CLOZE, ' blank ')), back: say(q.replace(CLOZE, '$1'), a) };
  }
  return { front: say(q), back: say(a) };
}

/** The lesson's screens, as the reader shows them: steps/blocks, then the
 *  document lines no lesson teaches (lesson-ui.js lessonBlocks). */
export function blocksOf(topic) {
  const L = topic && topic.lesson;
  if (!L) return [];
  const blocks = L.version === 2 ? (L.steps || []) : (L.blocks || []);
  const gaps = topic.gaps || [];
  return gaps.length ? [...blocks, { kind: 'source', title: 'Also in the document', lines: gaps }] : blocks;
}

/**
 * The video: [{ block, kind, beats }]. `block` is the lesson block index
 * (the cards scene's is blocks.length, the reader's key-cards screen).
 * `cards`: the topic's key cards ({q, a} or {front, back}), at most 8 are read.
 */
export function scriptOf(topic, cards = []) {
  const L = topic && topic.lesson;
  if (!L) return [];
  const v2 = L.version === 2;
  const blocks = blocksOf(topic);
  const scenes = blocks.map((b, i) => ({
    block: i,
    kind: b.type || b.kind || '',
    beats: b.type ? stepBeats(b, L) : blockBeats(b),
  }));
  // An opening line: what this video is about.
  const open = say(v2 ? (L.title || topic.title || '') : (topic.title || ''), v2 ? (L.summary || topic.summary || '') : (topic.summary || ''));
  if (scenes.length && open) scenes[0].beats.unshift(beat(open));
  for (const s of scenes) if (!s.beats.length) s.beats.push(beat('', {}, 1500));
  const list = (cards || []).filter((c) => c && (c.q || c.front)).slice(0, 8);
  if (list.length) {
    const beats = [beat(say(`Now the key card${list.length === 1 ? '' : 's'}. Try to answer each one before the back is read.`), { card: 0, side: 'front' })];
    list.forEach((c, k) => {
      const sp = cardSpeech(c);
      beats.push(beat(sp.front, { card: k, side: 'front' }, CARD_MS), beat(sp.back, { card: k, side: 'back' }, 400));
    });
    scenes.push({ block: blocks.length, kind: 'cards', beats });
  }
  return scenes;
}

/** Seconds a text takes at `rate` (about 170 words a minute at 1×). */
export function estimateSeconds(text, rate = 1) {
  const words = String(text || '').split(/\s+/).filter(Boolean).length;
  return words ? Math.max(1.2, (words / 2.85) / (rate || 1)) : 0;
}

export default { scriptOf, speakable, sentences, cardSpeech, blocksOf, estimateSeconds };

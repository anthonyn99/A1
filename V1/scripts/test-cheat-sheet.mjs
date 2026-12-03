// Tests for js/modules/cheat-sheet.js — the full cheat sheet's validator,
// lint and prompt — and its render in lesson-v2-ui.js.
//
//   "a model's sheet is untrusted"   empty sections, ragged tables, a diagram
//       of nothing: dropped or filled here, never in front of her.
//   "complete, then balanced"   a checklist point the sheet leaves out is
//       named in the fix ask; a lopsided or bloated sheet is flagged.
// Run with:  node scripts/test-cheat-sheet.mjs
import * as cs from '../StudyOS/js/modules/cheat-sheet.js';
import * as v2 from '../StudyOS/js/modules/lesson-v2.js';
import { cheatSheetHtml, fullSheetHtml } from '../StudyOS/js/modules/lesson-v2-ui.js';
import { TREENODE } from './fixtures/lesson-v2.mjs';
import { TREENODE_SHEET, TREENODE_KEYS } from './fixtures/cheat-sheet.mjs';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};
const clone = (x) => JSON.parse(JSON.stringify(x));
// A plain tokenizer (breakdown.js's own is tested with it in test-breakdown.mjs).
const tokensOf = (text) => {
  const t0 = String(text || '').toLowerCase();
  const nums = new Set(t0.match(/\d+/g) || []);
  const words = new Set((t0.match(/[a-z]{3,}/g) || []).filter((w) => !['the', 'and', 'for', 'means', 'each'].includes(w)));
  return { words, nums };
};
const running = v2.validateLessonV2(clone(TREENODE)).value.lesson.runningExample;
const topic = { id: 't2', title: 'TreeNode', summary: 'Linked tree nodes.', key_points: TREENODE_KEYS,
  lesson: v2.validateLessonV2(clone(TREENODE)).value.lesson, gaps: [{ page: 4, text: 'TreeNode is a static nested class' }] };

console.log('\nvalidateSheet — the reference sheet');
const r = cs.validateSheet(clone(TREENODE_SHEET), { running });
const S = r.value;
t('it validates', !!S, r.error);
t('sections kept, in order, with their kinds', S.sections.map((x) => x.kind).join() === 'terms,points,points,steps');
t('section intros and why-it-matters kept', S.sections.every((x) => x.intro) && /BST operation/.test(S.whyItMatters));
t('the worked example is kept', S.workedExample && S.workedExample.steps.length === 3 && S.workedExample.result === '57', S.workedExample);
t('an empty tree is filled from the running example', S.diagram && S.diagram.kind === 'tree' && S.diagram.nodes.length === 7, S.diagram);
t('...keeping its highlight and caption', S.diagram.highlight.join() === 'n60,n55,n57' && S.diagram.caption === 'root.left.right is 57');
t('the table is kept', S.table && S.table.rows.length === 2 && S.table.headers.length === 3);
t('code kept, without annotations', S.code && /TreeNode<E> left/.test(S.code.source) && !S.code.annotations);
t('traps and exam tips kept', S.traps.length === 2 && S.examTips.length === 2);
t('the reference sheet passes the lint', !cs.needsFix(cs.lintSheet(S, TREENODE_KEYS, tokensOf, { lesson: topic.lesson })), cs.lintSheet(S, TREENODE_KEYS, tokensOf, { lesson: topic.lesson }));
t('...and covers every step the lesson teaches', cs.missingSteps(S, topic.lesson, tokensOf).length === 0, cs.missingSteps(S, topic.lesson, tokensOf));

console.log('\nvalidateSheet — untrusted answers');
{
  t('not an object → error', !!cs.validateSheet(null).error);
  t('no usable section → error', !!cs.validateSheet({ tldr: 'x', sections: [{ title: 'A', kind: 'points', items: [] }] }).error);
  const raw = clone(TREENODE_SHEET);
  raw.sections.push({ title: '', kind: 'weird', items: ['a bare string item', { term: 'x', text: '' }] });
  raw.table = { title: 'Ragged', headers: ['a', 'b'], rows: [['1', '2'], ['only one']] };
  raw.diagram = { kind: 'none' };
  raw.code = { language: 'java', source: '   ' };
  const v = cs.validateSheet(raw, { running }).value;
  const last = v.sections[v.sections.length - 1];
  t('an unknown kind becomes "points", with a title', last.kind === 'points' && last.title === 'Key points', last);
  t('a bare string item is kept; an empty one dropped', last.items.length === 1 && last.items[0].text === 'a bare string item', last.items);
  t('a ragged table row is dropped', v.table.rows.length === 1, v.table);
  t('kind "none" means no diagram', !v.diagram);
  t('blank code means no code', !v.code);
  const one = cs.validateSheet({ tldr: 'x', sections: [{ title: 'A', items: ['b'] }], table: { headers: ['only'], rows: [['1']] } }).value;
  t('a one-column table is not a table', !one.table);
  t('a walkthrough\'s frames are dropped (a sheet is still)',
    !cs.validateSheet({ sections: [{ title: 'A', items: ['b'] }], diagram: { kind: 'tree', nodes: [], frames: [{ note: 'x', highlight: ['n60'] }] } }, { running }).value.diagram.frames);
  const cleaned = cs.validateSheet({ tldr: 'See slide 4 [1]', sections: [{ title: 'A', items: ['b'] }] }, { clean: (x) => [x.replace(/\s*\[\d+\]/g, ''), 1] }).value;
  t('text goes through the hygiene pass', cleaned.tldr === 'See slide 4', cleaned.tldr);
}

console.log('\nlintSheet');
{
  const miss = cs.missingPoints(S, [...TREENODE_KEYS, 'Inorder traversal visits 45 55 57'], tokensOf);
  t('a checklist point not on the sheet is found', miss.length === 1 && /Inorder/.test(miss[0]), miss);
  const thin = { tldr: '', sections: [{ title: 'A', kind: 'points', items: [{ term: '', text: 'tiny' }] }], traps: [], examTips: [] };
  const p = cs.lintSheet(thin, TREENODE_KEYS, tokensOf);
  t('a thin sheet with no tldr needs a fix', cs.needsFix(p) && p.some((x) => /tldr/.test(x.note)) && p.some((x) => /too thin/.test(x.note)), p);
  t('...and its missing points are named', p.some((x) => /root == null means the tree is empty/.test(x.note)), p);
  const long = clone(S);
  long.sections[0].items.push(...Array.from({ length: 6 }, (_, i) => ({ term: 'term' + i, text: 'definition ' + i })));
  const p2 = cs.lintSheet(long, [], null);
  t('a section over 8 items is flagged', p2.some((x) => /at most 8/.test(x.note)), p2);
  t('lopsided sections are flagged, not re-asked', p2.some((x) => /unbalanced/.test(x.note) && !x.reask), p2);
  const wordy = clone(S); wordy.sections[1].items[0].text = Array.from({ length: 80 }, (_, i) => 'word' + i).join(' ');
  t('an 80-word item needs a fix', cs.lintSheet(wordy, [], null).some((x) => x.reask && /at most 40/.test(x.note)));
  wordy.sections[1].items[0].text = Array.from({ length: 38 }, (_, i) => 'word' + i).join(' ');
  t('a 38-word item is fine (a guide explains)', !cs.lintSheet(wordy, [], null).some((x) => /an item of/.test(x.note)));
  const bare = clone(S); bare.sections.forEach((x) => { delete x.intro; });
  t('sections with no intro need a fix', cs.lintSheet(bare, [], null).some((x) => x.reask && /no intro/.test(x.note)));
  const noEx = clone(S); delete noEx.workedExample;
  const bst = { version: 2, steps: [{ type: 'walkthrough', heading: 'Searching for 57' }] };
  t('no worked example for a lesson with a walkthrough is flagged', cs.lintSheet(noEx, [], tokensOf, { lesson: bst }).some((x) => !x.reask && /workedExample/.test(x.note)));
  const gone = clone(S); gone.sections = gone.sections.slice(0, 1); delete gone.table; delete gone.code; delete gone.workedExample; gone.traps = [];
  const pm = cs.lintSheet(gone, [], tokensOf, { lesson: topic.lesson });
  t('a step the sheet leaves out is named', pm.some((x) => /missing from the sheet/.test(x.note) && /Check null before you step/.test(x.note)), pm);
  const off = { tldr: 'Hash tables map keys to slots.', sections: [{ title: 'Hashing', kind: 'points', items: [{ term: '', text: 'keys map to slots by a hash function' }] }], traps: [], examTips: [] };
  t('...and many missing steps are re-asked', cs.lintSheet(off, [], tokensOf, { lesson: topic.lesson }).some((x) => x.reask && /parts of what was taught/.test(x.note)));
  t('a hook, a quiz or a recap is not a step to cover', !cs.teachingHeadings(topic.lesson).some((h) => /Which child|Key takeaways|fit in a line/.test(h)), cs.teachingHeadings(topic.lesson));
  const big = clone(S); big.sections.forEach((x) => x.items.forEach((i) => { i.text = Array.from({ length: 24 }, (_, k) => 'w' + k).join(' '); }));
  big.sections.push(...clone(big.sections), ...clone(big.sections));
  t('a bloated sheet needs a fix', cs.lintSheet(big, [], null).some((x) => x.reask && /words; at most/.test(x.note)));
  t('the budget grows with the checklist', cs.budgetOf(Array(20).fill('x')).max > cs.budgetOf([]).max);
  t('badness: a re-ask outweighs flags', cs.badness([{ reask: true }]) > cs.badness([{ reask: false }, { reask: false }]));
}

console.log('\nprompts');
{
  const P = cs.sheetPrompt(topic, { className: 'CS 2420', note: 'shorter' });
  t('every checklist point is in the prompt', TREENODE_KEYS.every((k) => P.includes(k)));
  t('the lesson\'s steps are in it', P.includes('Check null before you step'));
  t('lines the lesson leaves out are in it', P.includes('TreeNode is a static nested class'));
  t('the course and her note are in it', P.includes('COURSE: CS 2420') && P.includes('THE STUDENT ASKED FOR THIS: shorter'));
  t('it asks for a guide to learn from, not a reminder', /learn the topic from this alone/.test(P) && !/phrases, not paragraphs/.test(P));
  t('every teaching step is listed as a must-cover', cs.teachingHeadings(topic.lesson).every((h) => P.includes('  - ' + h)));
  t('the shape names Diagram and CodeBlock, not Check', /type Diagram/.test(P) && /type CodeBlock/.test(P) && !/type Check/.test(P));
  const F = cs.fixSheetPrompt(S, [{ note: 'tldr is empty' }]);
  t('the fix ask lists the problem and the sheet', /tldr is empty/.test(F) && F.includes('TreeNode<E>'));
  const w = cs.toWire(S);
  t('toWire: every field present', ['tldr', 'sections', 'diagram', 'table', 'code', 'traps', 'examTips'].every((k) => k in w) && w.diagram.kind === 'tree');
  t('toWire round-trips', cs.validateSheet(w, { running }).value.sections.length === 4 && cs.validateSheet(w, { running }).value.workedExample.result === '57');
  t('toWire: intros and the worked example go back to the model', !!(w.sections[0].intro && w.workedExample.steps.length === 3 && w.whyItMatters));
  t('toWire of a bare sheet', cs.toWire({ tldr: '', sections: [] }).diagram.kind === 'none' && cs.toWire({ sections: [] }).code.source === '');
  t('the schema requires every field (strict modes)', cs.SHEET_SCHEMA.required.length === Object.keys(cs.SHEET_SCHEMA.properties).length);
}

console.log('\nrender');
{
  const html = fullSheetHtml(S);
  t('the tldr leads', /class="cs-tldr"/.test(html) && html.indexOf('cs-tldr') < html.indexOf('cs-sec'));
  t('terms are a definition list', /<dl class="cs-terms"><div><dt>TreeNode&lt;E&gt;<\/dt>/.test(html), html.slice(0, 400));
  t('steps are numbered', /<ol class="cs-list">/.test(html));
  t('points carry their label', /<b>Missing child:<\/b>/.test(html));
  t('the diagram and the table are both there', /cs-vis two/.test(html) && /<svg/.test(html) && /List Node vs TreeNode/.test(html));
  const noWe = clone(S); delete noWe.workedExample;
  t('with no worked example the table sits beside the diagram', /cs-vis two"><figure class="cs-dia">[\s\S]*cs-table/.test(fullSheetHtml(noWe)));
  t('traps set the mistake apart', /<span class="cs-wrong">Reading root.left.right without a null check<\/span>/.test(html));
  t('the exam tips are there', /On the exam/.test(html) && /Watch out/.test(html));
  const evil = fullSheetHtml({ tldr: '<img src=x onerror=alert(1)>', whyItMatters: '<img src=y>', sections: [{ title: '<b>t</b>', kind: 'terms', intro: '<script>', items: [{ term: '<script>', text: 'x' }] }],
    workedExample: { title: '<b>t</b>', setup: '<img>', steps: ['<script>'], result: '<img>' }, traps: [], examTips: [] });
  t('model text is escaped', !/<img|<script>|<b>t<\/b>/.test(evil), evil);
  const dig = cheatSheetHtml(topic);
  t('no entry → a digest of the whole lesson, not 6 bullets', /Check null before you step/.test(dig) && /NullPointerException/.test(dig) && /Tracing questions/.test(dig) && /linked node objects/.test(dig), dig.slice(0, 600));
  t('...without its quizzes', !/Which child is it/.test(dig));
  t('a v1 lesson still shows its recap', /a1/.test(cheatSheetHtml({ lesson: { blocks: [{ kind: 'recap', points: ['a1'] }] } })));
  t('intros, why-it-matters and the worked example render', /class="cs-intro"/.test(html) && /class="cs-why"/.test(html) && /Worked example/.test(html) && /<b>Result:<\/b> 57/.test(html));
  t('the worked example sits beside the diagram', /cs-vis two"><figure class="cs-dia">[\s\S]*cs-we/.test(html));
  t('an entry → the full sheet', /cs-tldr/.test(cheatSheetHtml(topic, { entry: { sheet: S } })));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

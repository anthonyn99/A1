// Tests for the notes PDF layout: js/modules/notes-pdf-layout.js.
//
// The cases come from a real generated note (Chapter 18, 2026-12-11) whose
// text a chat site had bent on the way back:
//   - a table row after a blank line printed as "| 4 | ... |"
//   - a table whose rows all ran onto one line printed as raw pipes
//   - a numbered list split by a code block restarted at 1
//   - "---" printed as text; a multi-line "> Key Takeaways" block printed as
//     italic lines with "- " in front
//   - the model's "Note on format: you asked for a PDF..." opened the notes
//
// Run with:  node scripts/test-notes-pdf.mjs
import { parse, clean, layout, inline, courierSafe, mermaidSources } from '../StudyOS/js/modules/notes-pdf-layout.js';
import { docOf, fileName } from '../StudyOS/js/modules/notes-pdf.js';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 500))); }
};
const types = (bs) => bs.map((b) => b.type).join(',');

console.log('\ntables');
{
  const b = parse('| Step | Rule | Part | Rest |\n|---|---|---|---|\n| 1 | a | 24 | 88 |\n| 2 | b | 88 | 40 |\n\n| 4 | base | 37 | done |\n\nAfter.');
  t('a row after one blank line stays in the table', b[0].type === 'table' && b[0].rows.length === 3 && b[0].rows[2][0] === '4', b[0]);
  t('the paragraph after it is a paragraph', b[1] && b[1].type === 'para' && b[1].text === 'After.', b[1]);
}
{
  const b = parse('| Exercise | Output | Why |\n|----------|--------|-----| | 1 | 3, 2, 1 | down | | 2 | 1, 2, 3 | up | | 3 | 3, 2, 1, 1, 2, 3 | both |');
  t('rows run onto the divider line are split back out', b[0].type === 'table' && b[0].rows.length === 3 && b[0].rows[2][1] === '3, 2, 1, 1, 2, 3', b[0]);
}
{
  const b = parse('| Problem | Idea |\n|---|---|\n| Sum of digits | last + rest |\n| Print reverse | last, then rest | | Compute X^n | X times X^(n-1) | | GCD | smaller pair |');
  t('rows run together on a row line are split', b[0].rows.length === 4 && b[0].rows[3][0] === 'GCD', b[0].rows);
}
{
  const b = parse('a | b\n\n| only | one |\nText');
  t('a lone pipe line is not a table', !b.some((x) => x.type === 'table'), types(b));
}

console.log('\nlists');
{
  const b = parse('1. one\n2. two\n\n3. three\n\n4. four');
  t('blank lines between items keep one list', b.length === 1 && b[0].type === 'list' && b[0].items.length === 4, b);
}
{
  const b = parse('8. Hanoi?\n\n9. Is it tail recursive?\n\n    ```\n    int sum(int n) {\n      return n;\n    }\n    ```\n\n10. Two reasons?');
  t('a code block indented under an item belongs to it', b.length === 1 && b[0].items.length === 3 && b[0].items[1].some((x) => x.type === 'code'), b);
  t('the list starts at its own number', b[0].start === 8, b[0].start);
  t('the code keeps its inner indent', b[0].items[1].find((x) => x.type === 'code').text.includes('\n  return n;'), b[0].items[1]);
}
{
  const b = parse('9. nine\n```\ncode\n```\n10. ten');
  t('a list cut by an unindented code block goes on at its number', b.length === 1 && b[0].items.length === 2 && b[0].items[0][1].type === 'code', b);
}
{
  const b = parse('- a\n  - a1\n  - a2\n- b');
  t('a nested list sits inside its item', b[0].items.length === 2 && b[0].items[0][1] && b[0].items[0][1].type === 'list', b);
}

console.log('\nquotes and callouts');
{
  const b = parse('> *Key Takeaways*\n>\n> - Recursion calls itself.\n> - A base case stops it.');
  t('a multi-line > block is one callout', b.length === 1 && b[0].type === 'quote' && b[0].kind === 'key', b);
  t('its list is a list', b[0].blocks.some((x) => x.type === 'list' && x.items.length === 2), b[0].blocks);
}
{
  const b = parse('> **Tip:** Always write the base case first.\n\n> **Warning:** If the call does not shrink, it never ends.');
  t('two callouts stay two', b.length === 2 && b[0].kind === 'tip' && b[1].kind === 'warning', b);
  t('the label leaves the body', b[0].blocks[0].text === 'Always write the base case first.', b[0].blocks);
}
{
  const b = parse('> [!EXAMPLE] sum(3)\n> sum(3) = 3 + sum(2)');
  t('[!EXAMPLE] with a title', b[0].kind === 'example' && b[0].title === 'sum(3)', b[0]);
}
{
  const b = parse('> **Note (about the slides):** The slide says n=1.');
  t('a note with words in brackets keeps them as its title', b[0].kind === 'note' && /about the slides/.test(b[0].title), b[0]);
}
{
  const b = parse('> Just a quote.');
  t('a plain quote is not a callout', b[0].kind === '', b[0]);
}

console.log('\ncleaning');
{
  const c = clean(parse('# Recursion: A Study Guide\n\n**Based on:** Chapter 18\n\n**Note on format:** You asked for a downloadable PDF, but this reply is delivered as Markdown only.\n\n---\n\n## Table of Contents\n\n1. One\n2. Two\n\n---\n\n## 1. Thinking Recursively\n\nText.\n\n---\n\n## 2. Base Case\n\nMore.'));
  t('the first # heading is the title', c.title === 'Recursion: A Study Guide', c.title);
  t('format talk goes', !JSON.stringify(c.blocks).includes('downloadable'), c.blocks);
  t('the model\'s contents list goes', !c.blocks.some((b) => b.type === 'heading' && /contents/i.test(b.text)) && c.blocks.filter((b) => b.type === 'list').length === 0, types(c.blocks));
  t('rules before a section heading go', !c.blocks.some((b) => b.type === 'rule'), types(c.blocks));
  t('"Based on" stays', c.blocks[0].type === 'para' && /Based on/.test(c.blocks[0].text), c.blocks[0]);
}

console.log('\ninline and code');
{
  const r = inline('A **bold** and *italic* with `sum(n - 1)` and **`x`** and [link](https://a.b/c).');
  t('bold run', r.some((x) => x.text === 'bold' && x.bold), r);
  t('italic run', r.some((x) => x.text === 'italic' && x.italics), r);
  t('code run in Courier', r.some((x) => x.text === 'sum(n - 1)' && x.font === 'Courier'), r);
  t('bold code', r.some((x) => x.text === 'x' && x.font === 'Courier' && x.bold), r);
  t('link', r.some((x) => x.text === 'link' && x.link === 'https://a.b/c'), r);
  const s = inline('2 * 3 * 4 and a_b_c');
  t('lone asterisks and snake_case stay text', s.map((x) => x.text).join('') === '2 * 3 * 4 and a_b_c' && !s.some((x) => x.italics), s);
  t('box drawing becomes ASCII in Courier', courierSafe('├── a → b') === '+-- a -> b', courierSafe('├── a → b'));
}

console.log('\nmermaid and the document');
{
  const md = '# Recursion\n\n## 1. Calls\n\n```mermaid\nflowchart TD\n  A-->B\n```\n\n> [!TIP]\n> ```mermaid\n> graph LR; X-->Y\n> ```\n\n## 2. Two\n\nx\n\n## 3. Three\n\ny\n\n## 4. Four\n\nz\n\n## Answers\n\n1. a';
  const srcs = mermaidSources(parse(md));
  t('mermaid sources are found, in callouts too', srcs.length === 2 && /flowchart TD/.test(srcs[0]), srcs);
  const nodes = layout(clean(parse(md)).blocks, { diagrams: new Map() });
  t('a diagram that could not be drawn shows its source', JSON.stringify(nodes).includes('flowchart TD'), null);
  const doc = docOf({ title: 'Notes: Ch 18', markdown: md, sources: ['Ch18.pdf'], className: 'Data Structures', now: new Date(2026, 11, 11, 16, 20) });
  const s = JSON.stringify(doc.content);
  t('title from the note, class above it', s.includes('"Recursion"') && s.includes('DATA STRUCTURES'), null);
  t('date reads like the rest of A1', s.includes('Friday, December 11, 4:20 PM'), null);
  t('a contents list with 4+ sections', doc.content.some((n) => n.toc), null);
  t('Answers starts a new page', doc.content.some((n) => n.pageBreak === 'before' && JSON.stringify(n).includes('Answers')), null);
  t('section numbers are badges, padded', s.includes('"01   "'), null);
  t('file name', fileName('Notes: Ch 18') === 'Notes Ch 18.pdf', fileName('Notes: Ch 18'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

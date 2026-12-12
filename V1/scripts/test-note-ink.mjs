// Tests for ink on a notes PDF: StudyOS/js/modules/note-ink.js (no browser).
//
//   "saved ink comes back the same"   encode/decode round trip, quantised to 1/4096
//   "a broken blob never throws"      decode drops what it cannot read
//   "points too close are dropped"    addPoint thins the stroke
//   "the eraser hits what it touches" hitStroke, hit and miss
//   "eraseArea"                       the area eraser cuts a circle out of a stroke
//   "undo and redo, capped"           History (including area erases)
//
// Run with:  node scripts/test-note-ink.mjs
import ink from '../StudyOS/js/modules/note-ink.js';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};

console.log('\nencode / decode');
{
  const s = ink.newStroke('pen', 2);
  ink.addPoint(s, 0.1, 0.2, 0.5);
  ink.addPoint(s, 0.30001, 1.4, 1);
  const st = { v: 1, at: 123, pages: { 1: [s], 3: [] } };
  const back = ink.decode(ink.encode(st));
  t('round trip keeps the stroke', back.at === 123 && back.pages[1].length === 1 && back.pages[1][0].c === 2 && back.pages[1][0].t === 'pen', back);
  t('points are ints of 1/4096', back.pages[1][0].pts.join() === [410, 819, 128, 1229, 5734, 255].join(), back.pages[1][0].pts);
  t('empty pages are not kept', !('3' in back.pages));
  t('a page past 1 down still fits (y is in page widths)', back.pages[1][0].pts[4] > ink.Q);
  t('garbage decodes to empty ink', Object.keys(ink.decode('{nope').pages).length === 0 && ink.decode(null).v === 1);
  const bad = ink.decode({ v: 1, at: 1, pages: { 1: [{ t: 'pen', pts: [1, 2] }, { t: 'x', pts: [1, 2, 3] }, { t: 'hl', pts: [1, 2, 3] }], x: [] } });
  t('broken strokes are dropped, good ones kept', bad.pages[1].length === 1 && bad.pages[1][0].t === 'hl' && !bad.pages.x, bad);
}

console.log('\naddPoint');
{
  const s = ink.newStroke('pen', 0);
  t('first point kept', ink.addPoint(s, 0.5, 0.5, 0.5));
  t('a point 0.1px away is dropped', !ink.addPoint(s, 0.5 + 0.1 / 900, 0.5, 0.5) && s.pts.length === 3);
  t('a point 3px away is kept', ink.addPoint(s, 0.5 + 3 / 900, 0.5, 0.5) && s.pts.length === 6);
  t('pressure is 0..255', s.pts[2] === 128 && (ink.addPoint(s, 0.9, 0.9, 7), s.pts[8] === 255));
}

console.log('\nhitStroke');
{
  const s = ink.newStroke('pen', 0);
  ink.addPoint(s, 0.1, 0.1, 0.5);
  ink.addPoint(s, 0.5, 0.1, 0.5);
  t('a touch on the line hits', ink.hitStroke(s, 0.3, 0.1, 0.01));
  t('a touch near the line hits', ink.hitStroke(s, 0.3, 0.105, 0.01));
  t('a touch far away misses', !ink.hitStroke(s, 0.3, 0.3, 0.01));
  t('past the end misses', !ink.hitStroke(s, 0.6, 0.1, 0.01));
  const dot = ink.newStroke('pen', 0);
  ink.addPoint(dot, 0.2, 0.2, 0.5);
  t('a single dot can be hit', ink.hitStroke(dot, 0.2, 0.205, 0.01) && !ink.hitStroke(dot, 0.4, 0.4, 0.01));
}

console.log('\neraseArea');
{
  const line = () => { const s = ink.newStroke('pen', 0); ink.addPoint(s, 0.1, 0.1, 0.5); ink.addPoint(s, 0.5, 0.1, 0.5); return s; };
  const R = (s, r) => r * ink.Q + (s.w / 1000) * ink.Q / 2;
  const far = (p, x, y, s, r) => Math.hypot(p[0] - x * ink.Q, p[1] - y * ink.Q) >= R(s, r) - 1.5;
  const ints = (pcs) => pcs.every((p) => p.pts.every(Number.isInteger) && p.pts.length % 3 === 0);
  let s = line();
  t('a miss returns null', ink.eraseArea(s, 0.3, 0.3, 0.01) === null);
  const mid = ink.eraseArea(s, 0.3, 0.1, 0.02);
  t('a circle in the middle leaves 2 pieces', mid && mid.length === 2 && ints(mid), mid);
  t('the cut ends lie outside the circle', mid && far(mid[0].pts.slice(-3), 0.3, 0.1, s, 0.02) && far(mid[1].pts.slice(0, 3), 0.3, 0.1, s, 0.02), mid);
  t('pieces keep the stroke look', mid && mid.every((p) => p.t === 'pen' && p.c === 0 && p.w === s.w));
  const end = ink.eraseArea(s, 0.1, 0.1, 0.02);
  t('a circle over one end leaves 1 piece', end && end.length === 1 && ints(end) && far(end[0].pts.slice(0, 3), 0.1, 0.1, s, 0.02), end);
  const all = ink.eraseArea(s, 0.3, 0.1, 0.5);
  t('a circle over everything leaves none', Array.isArray(all) && all.length === 0, all);
  const dot = ink.newStroke('pen', 0);
  ink.addPoint(dot, 0.2, 0.2, 0.5);
  const dh = ink.eraseArea(dot, 0.2, 0.205, 0.01);
  t('a dot hit leaves none, a dot miss is null', Array.isArray(dh) && dh.length === 0 && ink.eraseArea(dot, 0.4, 0.4, 0.01) === null);
}

console.log('\nwidth');
{
  const p = ink.newStroke('pen', 0), h = ink.newStroke('hl');
  t('a harder press draws wider', ink.widthAt(p, 1) > ink.widthAt(p, 0.2));
  t('the highlighter is one width', ink.widthAt(h, 1) === ink.widthAt(h, 0));
}

console.log('\nHistory');
{
  const st = ink.empty();
  const h = new ink.History(100);
  const a = ink.newStroke('pen', 0); ink.addPoint(a, 0.1, 0.1, 0.5);
  const b = ink.newStroke('hl');     ink.addPoint(b, 0.2, 0.2, 0.5);
  st.pages[1] = [a]; h.push({ op: 'add', page: 1, strokes: [a] });
  st.pages[1].push(b); h.push({ op: 'add', page: 1, strokes: [b] });
  st.pages[1] = st.pages[1].filter((x) => x !== a); h.push({ op: 'erase', page: 1, strokes: [a] });
  t('after erase, one stroke', st.pages[1].length === 1 && st.pages[1][0] === b);
  t('undo the erase brings it back', h.undo(st) === 1 && st.pages[1].length === 2);
  t('undo twice more empties the page', (h.undo(st), h.undo(st), !st.pages[1]) && !h.canUndo);
  t('undo with nothing left does nothing', h.undo(st) === 0);
  t('redo puts it back', h.redo(st) === 1 && st.pages[1].length === 1 && st.pages[1][0] === a);
  h.push({ op: 'add', page: 2, strokes: [b] });
  t('a new step drops the redo list', !h.canRedo);
  const c = new ink.History(100);
  for (let i = 0; i < 150; i++) c.push({ op: 'add', page: 1, strokes: [] });
  t('history is capped at 100', c.done.length === 100);
  c.clear();
  t('clear forgets everything', !c.canUndo && !c.canRedo);
  // An area erase: the original goes out, its pieces come in.
  const st2 = ink.empty();
  const h2 = new ink.History(100);
  const o = ink.newStroke('pen', 0); ink.addPoint(o, 0.1, 0.1, 0.5); ink.addPoint(o, 0.5, 0.1, 0.5);
  const pcs = ink.eraseArea(o, 0.3, 0.1, 0.02);
  st2.pages[1] = pcs.slice();
  h2.push({ op: 'erase', page: 1, strokes: [o], added: pcs });
  t('undo an area erase restores the original and drops the pieces', h2.undo(st2) === 1 && st2.pages[1].length === 1 && st2.pages[1][0] === o);
  t('redo an area erase puts the pieces back', h2.redo(st2) === 1 && st2.pages[1].length === 2 && st2.pages[1].every((x) => pcs.includes(x)));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

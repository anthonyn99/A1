/* ============================================================================
 * StudyOS — a generated note's Markdown, laid out as a study guide (pdfmake)
 * ============================================================================
 * notes-pdf.js makes the PDF; this file turns the AI's Markdown into pdfmake
 * nodes, with no DOM, so the tests run it in node.
 *
 * The parser forgives what a chat site does to text on the way back through
 * ORCA (seen in a real note, 2026-12-11): a table row after a blank line, a
 * table's rows run together on one line, a numbered list split by blank lines
 * (it restarted at 1), "---" rules, and "> " blocks spread over many lines.
 *
 * Callouts: "> [!TIP]", [!WARNING], [!NOTE], [!KEY], [!EXAMPLE], and the
 * plain forms models write anyway ("> **Tip:** ...", "> *Key Takeaways*").
 * ```mermaid fences become { type: 'mermaid' } blocks; notes-pdf.js draws them.
 * ------------------------------------------------------------------------- */

export const THEME = {
  ink: '#1f1d24', soft: '#6b6775', faint: '#9a96a3', line: '#e2dfe6',
  accent: '#8D769A', accentDark: '#5f4b6c',
  codeBg: '#f6f4f8', headBg: '#efe9f3', zebra: '#faf8fb',
  pageWidth: 612, margin: 54,
};
export const CONTENT_W = THEME.pageWidth - 2 * THEME.margin;   // 504pt

const CALLOUTS = {
  key:     { label: 'Key takeaways', fill: '#f3eef6', bar: '#8D769A', ink: '#5f4b6c' },
  tip:     { label: 'Tip',           fill: '#f5f2f8', bar: '#A892B0', ink: '#6e5a7d' },
  example: { label: 'Example',       fill: '#f2f1f8', bar: '#7d7aa6', ink: '#55527a' },
  note:    { label: 'Note',          fill: '#f5f5f7', bar: '#a3a0ad', ink: '#5d5a66' },
  warning: { label: 'Watch out',     fill: '#fbf2ea', bar: '#c98a5b', ink: '#8a5530' },
};
const KIND_OF = [
  [/^(key\s+takeaways?|takeaways?|key\s+points?|summary|in\s+short|remember|key)$/i, 'key'],
  [/^(tips?|hint|pro\s+tip|try\s+it)$/i, 'tip'],
  [/^(examples?|worked\s+example|example\s*\d*)$/i, 'example'],
  [/^(warning|caution|careful|watch\s+out|common\s+mistakes?|pitfalls?|danger|important)$/i, 'warning'],
  [/^(note|notes|info|aside)(\s*\(.*\))?$/i, 'note'],
];
const kindOf = (label) => {
  const l = String(label || '').replace(/[*_:`]/g, '').trim();
  for (const [re, k] of KIND_OF) if (re.test(l)) return k;
  return '';
};

// ── Parsing: Markdown -> blocks ───────────────────────────────────────────
const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)[^\n]*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
const isDividerCell = (c) => /^\s*:?-{2,}:?\s*$/.test(c);
const tokens = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
const indentOf = (l) => (l.match(/^\s*/)[0].replace(/\t/g, '    ')).length;

/** A table line's cells as rows of `n`: rows run together on one line keep
 *  one blank token between them ("| a | b | | c | d |"). */
function rowsOf(line, n) {
  const t = tokens(line);
  if (t.length <= n || (t.length + 1) % (n + 1)) return [t.map((c) => c.trim())];
  const out = [];
  for (let i = 0; i < t.length; i += n + 1) out.push(t.slice(i, i + n).map((c) => c.trim()));
  return out;
}

export function parse(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  return parseLines(lines);
}

function parseLines(lines) {
  const blocks = [];
  let para = [];
  const flush = () => { if (para.length) { blocks.push({ type: 'para', text: para.join(' ') }); para = []; } };
  const nextFilled = (j) => { while (j < lines.length && !lines[j].trim()) j++; return j; };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '');

    const fence = line.match(FENCE);
    if (fence) {
      flush();
      const close = new RegExp('^\\s*' + (fence[2][0] === '`' ? '`' : '~') + '{' + fence[2].length + ',}\\s*$');
      const body = [];
      const cut = fence[1].length;
      i++;
      for (; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i].slice(Math.min(cut, indentOf(lines[i]))));
      const lang = fence[3].toLowerCase();
      blocks.push(lang === 'mermaid' ? { type: 'mermaid', src: body.join('\n') } : { type: 'code', lang, text: body.join('\n') });
      continue;
    }

    if (!line.trim()) { flush(); continue; }

    if (RULE.test(line) && !para.length) { blocks.push({ type: 'rule' }); continue; }

    // A table: a header row, then a divider (maybe with the rows run onto it).
    if (isRow(line) && i + 1 < lines.length && isRow(lines[i + 1]) && isDividerCell(tokens(lines[i + 1])[0])) {
      flush();
      const head = tokens(line).map((c) => c.trim());
      const n = head.length;
      const rows = [];
      const first = rowsOf(lines[i + 1], n);
      rows.push(...first.slice(1).filter((r) => !r.every(isDividerCell)));
      i += 2;
      for (;;) {
        if (i < lines.length && isRow(lines[i])) { rows.push(...rowsOf(lines[i], n)); i++; continue; }
        // One blank line inside a table: the next row still belongs to it.
        const j = nextFilled(i);
        if (j < lines.length && j - i <= 2 && isRow(lines[j]) && tokens(lines[j]).length >= n) { i = j; continue; }
        break;
      }
      i--;
      blocks.push({ type: 'table', head, rows: rows.map((r) => head.map((_, k) => r[k] || '')) });
      continue;
    }

    const h = line.match(HEADING);
    if (h) { flush(); blocks.push({ type: 'heading', level: h[1].length, text: h[2] }); continue; }

    if (QUOTE.test(line)) {
      flush();
      const inner = [];
      for (;;) {
        while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].match(QUOTE)[1]);
        // "> a", one blank line, "> b": the same block, unless "b" opens a callout of its own.
        if (i + 1 < lines.length && !lines[i].trim() && QUOTE.test(lines[i + 1])
          && !opensCallout(lines[i + 1].match(QUOTE)[1])) { inner.push(''); i++; continue; }
        break;
      }
      i--;
      blocks.push(quoteBlock(inner));
      continue;
    }

    if (LIST.test(line)) {
      flush();
      const list = listAt(lines, i);
      i = list.end - 1;
      let prev = blocks[blocks.length - 1];
      // A numbered list cut in two by an unindented code block: the code goes in
      // the item above it, and the list goes on.
      const before = blocks[blocks.length - 2];
      if (prev && prev.type === 'code' && before && before.type === 'list' && before.ordered && list.ordered
        && list.start === before.start + before.items.length) {
        before.items[before.items.length - 1].push(blocks.pop());
        prev = before;
      }
      if (prev && prev.type === 'list' && prev.ordered && list.ordered && list.start !== 1) prev.items.push(...list.items);
      else blocks.push({ type: 'list', ordered: list.ordered, start: list.start, items: list.items });
      continue;
    }

    para.push(line.trim());
  }
  flush();
  return blocks;
}

const CALLOUT_TAG = /^\s*\[!(\w+)\]\s*(.*)$/;
// "**Tip:** text", "*Key Takeaways*", "Note (about the slides): text"
const LEAD_WRAPPED = /^\s*(\*\*|\*|__|_)([^*_]{1,48}?)(:?)\1(:?)(?:\s+(.*))?$/;
const LEAD_BARE = /^\s*([A-Z][\w ()'-]{1,48}?):(?:\s+(.*))?$/;

function leadOf(line) {
  const w = String(line || '').match(LEAD_WRAPPED);
  const m = w ? { label: w[2], rest: w[5] } : (String(line || '').match(LEAD_BARE) || null);
  if (!m) return null;
  const label = (w ? m.label : m[1]).replace(/:$/, '').trim();
  const kind = kindOf(label);
  return kind ? { kind, label, rest: (w ? m.rest : m[2]) || '' } : null;
}
const opensCallout = (line) => CALLOUT_TAG.test(line) || !!leadOf(line);

function quoteBlock(inner) {
  let raw = inner.slice();
  let kind = '', title = '';
  const tag = (raw[0] || '').match(CALLOUT_TAG);
  if (tag) {
    kind = kindOf(tag[1]) || ({ important: 'warning', caution: 'warning', info: 'note' })[tag[1].toLowerCase()] || 'note';
    title = tag[2].trim();
    raw = raw.slice(1);
  } else {
    const lead = leadOf(raw[0]);
    if (lead) {
      kind = lead.kind;
      if (lead.label.toLowerCase() !== CALLOUTS[kind].label.toLowerCase()) title = lead.label;
      raw[0] = lead.rest;
    }
  }
  return { type: 'quote', kind, title, blocks: parseLines(raw) };
}

/** A list from line `i`: its items (each with blocks of its own: nested lists,
 *  code) and where it ends. */
function listAt(lines, i) {
  const first = lines[i].match(LIST);
  const base = indentOf(lines[i]);
  const ordered = /\d/.test(first[2]);
  const start = ordered ? parseInt(first[2], 10) : 1;
  const items = [];
  while (i < lines.length) {
    const m = lines[i].match(LIST);
    if (!m || indentOf(lines[i]) !== base || /\d/.test(m[2]) !== ordered) break;
    const body = [m[3]];
    const pad = base + m[2].length + 1;
    i++;
    for (;;) {
      if (i >= lines.length) break;
      const l = lines[i];
      if (!l.trim()) {
        // A blank line: the item goes on only if the next line is indented under it.
        let j = i; while (j < lines.length && !lines[j].trim()) j++;
        if (j < lines.length && indentOf(lines[j]) > base && !(LIST.test(lines[j]) && indentOf(lines[j]) === base)) {
          for (; i < j; i++) body.push('');
          continue;
        }
        break;
      }
      if (indentOf(l) > base) { body.push(l.slice(Math.min(pad, indentOf(l)))); i++; continue; }
      if (LIST.test(l) || QUOTE.test(l) || HEADING.test(l) || FENCE.test(l) || isRow(l) || RULE.test(l)) break;
      body.push(l.trim()); i++;               // a lazy continuation line
    }
    const blocks = parseLines(body);
    items.push(blocks.length ? blocks : [{ type: 'para', text: '' }]);
    // Skip blank lines between items of the same list.
    let j = i; while (j < lines.length && !lines[j].trim()) j++;
    const n = j < lines.length && lines[j].match(LIST);
    if (j > i && n && indentOf(lines[j]) === base && /\d/.test(n[2]) === ordered) i = j;
  }
  return { ordered, start, items, end: i };
}

// ── Cleaning: what the PDF itself replaces ────────────────────────────────
const FORMAT_TALK = /(downloadable pdf|markdown[- ]to[- ]pdf|print to pdf|(delivered|written|given) (as|in) markdown|markdown only|cannot (create|attach|make) (a )?(pdf|file)|note on (the )?format)/i;
const textOfBlock = (b) => b.type === 'para' ? b.text
  : b.type === 'quote' ? b.blocks.map(textOfBlock).join(' ') : '';

/**
 * The blocks as the PDF shows them: the first # heading becomes the title, the
 * model's own contents list and any talk about the file format go (StudyOS
 * builds the contents and makes the PDF), a rule right before a section
 * heading goes (sections have their own spacing).
 * @returns {{ title: string, blocks: object[] }}
 */
export function clean(blocks) {
  let list = blocks.slice();
  let title = '';
  const firstReal = list.findIndex((b) => b.type !== 'rule');
  if (firstReal >= 0 && list[firstReal].type === 'heading' && list[firstReal].level === 1) {
    title = list[firstReal].text;
    list.splice(firstReal, 1);
  }
  // Format talk sits near the top.
  list = list.filter((b, i) => !(i < 6 && FORMAT_TALK.test(textOfBlock(b))));
  // The model's contents: a heading named so, and what follows up to the next heading.
  const toc = list.findIndex((b) => b.type === 'heading' && /^(table of )?contents$/i.test(plain(b.text)));
  if (toc >= 0) {
    let end = toc + 1;
    while (end < list.length && list[end].type !== 'heading') end++;
    list.splice(toc, end - toc);
  }
  // One heading level for sections: ## normally, # when the model used # for them.
  const sectionLevel = list.some((b) => b.type === 'heading' && b.level === 1) ? 1 : 2;
  list = list.filter((b, i) => !(b.type === 'rule' && (i === 0 || i === list.length - 1
    || (list[i + 1] && list[i + 1].type === 'heading' && list[i + 1].level <= sectionLevel))));
  return { title, blocks: list, sectionLevel };
}

const plain = (s) => String(s || '').replace(/[*_`]/g, '').trim();

// ── Inline: **bold**, *italic*, `code`, [links](url) -> pdfmake runs ──────
const ASCII_FOR = { '─': '-', '━': '-', '│': '|', '┃': '|', '├': '+', '┤': '+', '┬': '+', '┴': '+', '┼': '+',
  '┌': '+', '┐': '+', '└': '+', '┘': '+', '╭': '+', '╮': '+', '╰': '+', '╯': '+', '═': '=', '║': '|',
  '→': '->', '←': '<-', '↑': '^', '↓': 'v', '⇒': '=>', '≤': '<=', '≥': '>=', '≠': '!=', '…': '...',
  '“': '"', '”': '"', '‘': "'", '’': "'", '—': '--', '–': '-', '•': '*', '×': 'x', '✓': 'v', '✗': 'x' };
/** Courier (a standard PDF font) has Latin-1 only: box drawing and arrows
 *  become ASCII so a diagram keeps its shape. */
export function courierSafe(s) {
  return String(s).replace(/[^\u0000-ÿ]/g, (c) => ASCII_FOR[c] != null ? ASCII_FOR[c] : '?');
}

export function inline(text, base = {}) {
  const codes = [];
  const s = String(text || '').replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  const runs = [];
  emph(s, base, runs, codes);
  return runs.length ? runs : [{ text: '' }];
}

const EMPH = /\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])|(?<![\w_])_(?![\s_])(.+?)(?<![\s_])_(?![\w_])|\[([^\]]+)\]\((https?:[^)\s]+)\)/;

function emph(s, style, out, codes) {
  while (s) {
    const m = EMPH.exec(s);
    if (!m) { leaf(s, style, out, codes); return; }
    let inner, add;
    if (m[1] != null) { inner = m[1]; add = { bold: true, italics: true }; }
    else if (m[2] != null || m[3] != null) { inner = m[2] != null ? m[2] : m[3]; add = { bold: true }; }
    else if (m[4] != null || m[5] != null) { inner = m[4] != null ? m[4] : m[5]; add = { italics: true }; }
    else { inner = m[6]; add = { link: m[7], color: THEME.accentDark, decoration: 'underline' }; }
    leaf(s.slice(0, m.index), style, out, codes);
    emph(inner, { ...style, ...add }, out, codes);
    s = s.slice(m.index + m[0].length);
  }
}

function leaf(s, style, out, codes) {
  if (!s) return;
  const parts = s.split(/\u0000(\d+)\u0000/);
  parts.forEach((p, k) => {
    if (k % 2) out.push({ ...style, text: courierSafe(codes[+p]), font: 'Courier', fontSize: (style.fontSize || 10.5) * 0.9,
      background: THEME.codeBg, color: style.color || THEME.accentDark });
    else if (p) out.push({ ...style, text: p });
  });
}

// ── Layout: blocks -> pdfmake nodes ───────────────────────────────────────
const SECTION_NUM = /^\s*(\d{1,2})[.)]?\s+(.+)$/;

/**
 * pdfmake content for cleaned blocks.
 * @param {object[]} blocks  from clean()
 * @param {object} o  { sectionLevel, diagrams: Map<src, {image, width, height}> }
 */
export function layout(blocks, o = {}) {
  const sectionLevel = o.sectionLevel || 2;
  const out = [];
  let first = true;
  for (const b of blocks) {
    const node = nodeOf(b, { ...o, sectionLevel, width: CONTENT_W, first });
    if (node) out.push(node);
    first = false;
  }
  return out;
}

function nodeOf(b, o) {
  switch (b.type) {
    case 'heading': return heading(b, o);
    case 'para': return { text: inline(b.text), margin: [0, 0, 0, 7] };
    case 'list': return list(b, o);
    case 'code': return code(b, o);
    case 'mermaid': return diagram(b, o);
    case 'table': return table(b, o);
    case 'quote': return callout(b, o);
    case 'rule': return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: o.width, y2: 0, lineWidth: 0.5, lineColor: THEME.line }], margin: [0, 6, 0, 10] };
    default: return null;
  }
}

function heading(b, o) {
  const T = THEME;
  if (b.level <= o.sectionLevel) {
    const m = plain(b.text).match(SECTION_NUM);
    const num = m ? m[1] : '';
    const label = m ? b.text.replace(/^\s*\d{1,2}[.)]?\s+/, '') : b.text;
    const answers = /^(\d+[.)]?\s*)?answers?\b/i.test(plain(b.text));
    return {
      stack: [
        { text: [...(num ? [{ text: num.padStart(2, '0') + '   ', color: T.accent, bold: true }] : []), ...inline(label)],
          fontSize: 16, bold: true, color: T.ink, headlineLevel: 1,
          tocItem: true, tocStyle: { color: T.ink }, tocMargin: [0, 3, 0, 0] },
        { canvas: [{ type: 'rect', x: 0, y: 0, w: 28, h: 2.2, color: T.accent }, { type: 'line', x1: 30, y1: 1.1, x2: o.width, y2: 1.1, lineWidth: 0.5, lineColor: T.line }], margin: [0, 5, 0, 0] },
      ],
      margin: [0, o.first ? 2 : 18, 0, 10],
      ...(answers ? { pageBreak: 'before' } : {}),
    };
  }
  const level = b.level - o.sectionLevel;          // 1 = subsection
  const size = level <= 1 ? 12.5 : 11;
  return { text: inline(b.text), fontSize: size, bold: true, color: level <= 1 ? T.accentDark : T.ink,
    headlineLevel: 2, margin: [0, 10, 0, 4] };
}

function itemNodes(blocks, o) {
  return blocks.map((x, k) => {
    const n = nodeOf(x, { ...o, width: o.width - 18, first: false });
    if (n && k === blocks.length - 1 && x.type === 'para') n.margin = [0, 0, 0, 2];
    return n;
  }).filter(Boolean);
}

function list(b, o) {
  const items = b.items.map((blocks) => {
    const nodes = itemNodes(blocks, o);
    return nodes.length === 1 ? nodes[0] : { stack: nodes };
  });
  return b.ordered
    ? { ol: items, start: b.start || 1, markerColor: THEME.accent, margin: [4, 0, 0, 8], separator: ['', '.'] }
    : { ul: items, markerColor: THEME.accent, margin: [4, 0, 0, 8] };
}

/** A box: one table cell, tinted, with a bar on the left. */
function box(stack, { fill, bar = null, barWidth = 3, border = null, pad = [12, 9, 12, 9], unbreakable = false, margin = [0, 2, 0, 10] }) {
  return {
    table: { widths: ['*'], body: [[{ stack }]], dontBreakRows: unbreakable },
    layout: {
      fillColor: () => fill,
      hLineWidth: () => (border ? 0.5 : 0), hLineColor: () => border,
      vLineWidth: (i) => (i === 0 && bar ? barWidth : border ? 0.5 : 0),
      vLineColor: (i) => (i === 0 && bar ? bar : border),
      paddingLeft: () => pad[0], paddingTop: () => pad[1], paddingRight: () => pad[2], paddingBottom: () => pad[3],
    },
    margin,
    ...(unbreakable ? { unbreakable: true } : {}),
  };
}

function callout(b, o) {
  const inner = { ...o, width: o.width - 30, first: false };
  const body = b.blocks.map((x) => nodeOf(x, inner)).filter(Boolean);
  const last = body[body.length - 1];
  if (last && last.margin) last.margin = [last.margin[0], last.margin[1], last.margin[2], 0];
  if (!b.kind) {
    return box(body.map((n) => ({ ...n, italics: true, color: THEME.soft })), { fill: null, bar: THEME.line, pad: [12, 2, 4, 2] });
  }
  const c = CALLOUTS[b.kind];
  const label = { text: (b.title ? plain(b.title) : c.label).toUpperCase(), fontSize: 7.8, bold: true, color: c.ink, characterSpacing: 1.1, margin: [0, 0, 0, 5] };
  const short = b.blocks.length <= 4 && JSON.stringify(b.blocks).length < 900;
  return box([label, ...body], { fill: c.fill, bar: c.bar, unbreakable: short });
}

function code(b, o) {
  const text = courierSafe(b.text.replace(/\s+$/, ''));
  const longest = Math.max(1, ...text.split('\n').map((l) => l.length));
  // Courier is 0.6em wide: shrink a wide block so a diagram keeps its shape.
  const room = o.width - 24;
  const size = Math.max(6.2, Math.min(8.6, room / (longest * 0.6)));
  const lines = text.split('\n').length;
  const lang = b.lang && !/^(text|plain|plaintext|txt|ascii|none)$/.test(b.lang) ? b.lang : '';
  return box([
    ...(lang ? [{ text: lang.toUpperCase(), fontSize: 6.8, bold: true, color: THEME.faint, characterSpacing: 1, margin: [0, 0, 0, 4] }] : []),
    { text, font: 'Courier', fontSize: size, lineHeight: 1.8, preserveLeadingSpaces: true, color: THEME.ink },
  ], { fill: THEME.codeBg, border: THEME.line, pad: [12, 9, 12, 9], unbreakable: lines <= 30 });
}

function diagram(b, o) {
  const d = o.diagrams && o.diagrams.get(b.src);
  if (!d || !d.image) return code({ text: b.src, lang: 'mermaid' }, o);
  const maxW = Math.min(o.width - 24, d.width);
  const scale = Math.min(1, maxW / d.width, 260 / d.height);
  return box([{ image: d.image, width: d.width * scale, height: d.height * scale, alignment: 'center' }],
    { fill: '#ffffff', border: THEME.line, pad: [12, 12, 12, 12], unbreakable: true, margin: [0, 4, 0, 12] });
}

function table(b, o) {
  const n = b.head.length;
  const pad = 6;
  const room = o.width - n * pad * 2 - (n + 1) * 0.5;
  const len = (s) => plain(s).length;
  const want = b.head.map((h, k) => Math.max(len(h), ...b.rows.map((r) => len(r[k]))));
  // Full width, shared by how much each column holds (a long column gets more, never all).
  const w = want.map((x) => Math.max(5, Math.min(x, 60)));
  const sum = w.reduce((a, x) => a + x, 0) || 1;
  const widths = w.map((x) => Math.max(34, Math.floor(room * x / sum)));
  const over = widths.reduce((a, x) => a + x, 0) - room;
  if (over > 0) widths[widths.indexOf(Math.max(...widths))] -= over;
  const body = [
    b.head.map((h) => ({ text: inline(h), bold: true, color: THEME.accentDark, fontSize: 9.2 })),
    ...b.rows.map((r) => r.map((c) => ({ text: inline(c), fontSize: 9.4 }))),
  ];
  return {
    table: { headerRows: 1, widths, body, dontBreakRows: true },
    layout: {
      fillColor: (row) => (row === 0 ? THEME.headBg : row % 2 === 0 ? THEME.zebra : null),
      hLineWidth: (i, node) => (i === 0 || i === node.table.body.length ? 0 : 0.5),
      hLineColor: () => THEME.line,
      vLineWidth: () => 0,
      paddingLeft: () => pad, paddingRight: () => pad, paddingTop: () => 4.5, paddingBottom: () => 4.5,
    },
    margin: [0, 2, 0, 12],
  };
}

/** Keep a section heading off the bottom of a page. */
export function pageBreakBefore(node, q) {
  if (node.headlineLevel !== 1 && node.headlineLevel !== 2) return false;
  const pos = node.startPosition || {};
  const after = q.getFollowingNodesOnPage().filter((n) => !n.canvas);
  return after.length === 0 || pos.verticalRatio > (node.headlineLevel === 1 ? 0.86 : 0.9);
}

/** Every ```mermaid source in the Markdown (notes-pdf.js draws them first). */
export function mermaidSources(blocks, out = []) {
  for (const b of blocks) {
    if (b.type === 'mermaid') out.push(b.src);
    else if (b.type === 'quote') mermaidSources(b.blocks, out);
    else if (b.type === 'list') b.items.forEach((it) => mermaidSources(it, out));
  }
  return out;
}

export default { parse, clean, layout, inline, courierSafe, pageBreakBefore, mermaidSources, THEME, CONTENT_W };

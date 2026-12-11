/* ============================================================================
 * StudyOS — a generated note as a PDF
 * ============================================================================
 * "Generate notes" files its answer as a PDF in the module it came from, next
 * to the PDFs it was made from (Veda, 2026-12-11: notes in PDF form, not a
 * Notebook page). The Markdown is laid out as a study guide by
 * notes-pdf-layout.js (sections, callouts, boxed code, striped tables, a
 * contents list) and drawn in the browser by pdfmake: real, selectable text.
 * ```mermaid diagrams are drawn by Mermaid and placed as images.
 *
 * pdfmake (~1.8 MB) loads the first time a PDF is made; Mermaid (~3.5 MB) only
 * when a note has a diagram.
 * ------------------------------------------------------------------------- */

import { parse, clean, layout, pageBreakBefore, mermaidSources, THEME, CONTENT_W } from './notes-pdf-layout.js';

const PDFMAKE = [
  '../../vendor/pdfmake-0.3.16/pdfmake.min.js',
  '../../vendor/pdfmake-0.3.16/vfs_fonts.js',
  '../../vendor/pdfmake-0.3.16/courier.js',
];
const MERMAID = '../../vendor/mermaid-11.17.2/mermaid.min.js';
let _pdfMake = null, _mermaid = null;

function script(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL(src, import.meta.url).href;
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('The PDF maker could not load. Check the connection and try again.')); };
    document.head.appendChild(s);
  });
}

async function pdfMakeLib() {
  if (!_pdfMake) {
    _pdfMake = (async () => {
      for (const src of PDFMAKE) await script(src);   // in order: each adds to the one before
      if (!window.pdfMake) throw new Error('The PDF maker did not start.');
      return window.pdfMake;
    })().catch((e) => { _pdfMake = null; throw e; });
  }
  return _pdfMake;
}

async function mermaidLib() {
  if (!_mermaid) {
    _mermaid = (async () => {
      await script(MERMAID);
      const m = window.mermaid;
      if (!m) throw new Error('Mermaid did not start.');
      m.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: 'Helvetica, Arial, sans-serif',
        flowchart: { htmlLabels: false }, htmlLabels: false,
        themeVariables: {
          primaryColor: '#f3eef6', primaryBorderColor: THEME.accent, primaryTextColor: THEME.ink,
          lineColor: THEME.soft, secondaryColor: '#f5f5f7', tertiaryColor: '#fbf2ea', fontSize: '15px',
        },
      });
      return m;
    })().catch((e) => { _mermaid = null; throw e; });
  }
  return _mermaid;
}

/** A Mermaid diagram as a PNG data URL (2x), or null when it cannot be drawn. */
async function drawDiagram(mermaid, src, n) {
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;';
  document.body.appendChild(holder);
  try {
    const { svg } = await mermaid.render('sos-notes-mm-' + n + '-' + Date.now().toString(36), src, holder);
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const el = doc.documentElement;
    if (!el || el.nodeName !== 'svg' || el.querySelector('foreignObject')) return null;  // html labels would taint the canvas
    const vb = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const w = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(el.getAttribute('width')) || 600;
    const h = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(el.getAttribute('height')) || 400;
    el.setAttribute('width', String(w)); el.setAttribute('height', String(h));
    el.style.maxWidth = '';
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(el)], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; });
      const k = 2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(w * k); canvas.height = Math.ceil(h * k);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/png');
      canvas.width = canvas.height = 0;                 // let go of the bitmap now
      return { image, width: w, height: h };
    } finally { URL.revokeObjectURL(url); }
  } catch (e) {
    return null;                                        // the source is shown as code instead
  } finally {
    holder.remove();
    // Mermaid leaves an error/measure node in <body> when a render fails.
    document.querySelectorAll('body > [id^="dsos-notes-mm-"], body > [id^="sos-notes-mm-"]').forEach((n) => n.remove());
  }
}

async function drawDiagrams(sources) {
  const map = new Map();
  if (!sources.length) return map;
  let mermaid;
  try { mermaid = await mermaidLib(); } catch (e) { return map; }   // diagrams fall back to their source
  let n = 0;
  for (const src of sources) if (!map.has(src)) map.set(src, await drawDiagram(mermaid, src, n++));
  return map;
}

/** A safe file name from the note's title. */
export function fileName(title) {
  const base = String(title || 'Notes').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Notes';
  return base + '.pdf';
}

const plain = (s) => String(s || '').replace(/[*_`]/g, '').trim();

/**
 * The whole pdfmake document (exported for the tests).
 * @param {object} o  { title, markdown, sources: string[], className, diagrams?: Map, now?: Date }
 */
export function docOf(o) {
  const T = THEME;
  const parsed = clean(parse(o.markdown));
  const title = plain(parsed.title) || String(o.title || 'Notes').replace(/^Notes:\s*/i, '');
  const d = o.now || new Date();
  // "Thursday, November 12, 1:48 PM": the date format every A1 program uses.
  const when = `${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  const from = (o.sources || []).filter(Boolean);
  const body = layout(parsed.blocks, { sectionLevel: parsed.sectionLevel, diagrams: o.diagrams });
  const isSection = (b) => b.type === 'heading' && b.level <= parsed.sectionLevel;
  const sections = parsed.blocks.filter(isSection).length;
  const intro = Math.max(0, parsed.blocks.findIndex(isSection));   // body nodes before the first section

  const header = [
    ...(o.className ? [{ text: String(o.className).toUpperCase(), fontSize: 8.5, bold: true, color: T.accent, characterSpacing: 1.4, margin: [0, 0, 0, 6] }] : []),
    { text: title, fontSize: 26, bold: true, color: T.ink, lineHeight: 1.05, margin: [0, 0, 0, 8] },
    { text: [when, ...(from.length ? ['   ·   From ', { text: from.join(', '), color: T.ink }] : [])], fontSize: 9, color: T.soft, margin: [0, 0, 0, 12] },
    { canvas: [{ type: 'rect', x: 0, y: 0, w: 48, h: 3, color: T.accent }, { type: 'line', x1: 52, y1: 1.5, x2: CONTENT_W, y2: 1.5, lineWidth: 0.5, lineColor: T.line }], margin: [0, 0, 0, 16] },
  ];
  // A contents list when there is enough to find your way around.
  const toc = sections >= 4 ? [{
    toc: { title: { text: 'CONTENTS', fontSize: 8, bold: true, color: T.accentDark, characterSpacing: 1.2, margin: [0, 0, 0, 6] },
      numberStyle: { color: T.faint, fontSize: 9.5 }, textStyle: { fontSize: 10 } },
    margin: [0, 10, 0, 18],
  }] : [];

  return {
    pageSize: 'LETTER',
    pageMargins: [T.margin, 58, T.margin, 54],
    info: { title, subject: o.className || '', creator: 'StudyOS' },
    defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.32, color: T.ink },
    // The note's opening lines ("Based on ...") sit above the contents.
    content: [...header, ...body.slice(0, intro), ...toc, ...body.slice(intro)],
    pageBreakBefore,
    header: (page) => page === 1 ? null : {
      columns: [
        { text: o.className ? String(o.className) : '', color: T.faint },
        { text: title, alignment: 'right', color: T.faint },
      ],
      fontSize: 7.5, margin: [T.margin, 26, T.margin, 0],
    },
    footer: (page, pages) => ({
      columns: [
        { text: 'StudyOS', color: T.faint },
        { text: [{ text: String(page), color: T.accentDark, bold: true }, { text: ' / ' + pages, color: T.faint }], alignment: 'right' },
      ],
      fontSize: 7.5, margin: [T.margin, 20, T.margin, 0],
    }),
  };
}

/**
 * The note as a PDF File.
 * @param {object} o  { title, markdown, sources: string[], className }
 * @returns {Promise<File>}
 */
export async function makePdf(o) {
  const pdfMake = await pdfMakeLib();
  const diagrams = await drawDiagrams(mermaidSources(parse(o.markdown)));
  const blob = await pdfMake.createPdf(docOf({ ...o, diagrams })).getBlob();
  return new File([blob], fileName(o.title), { type: 'application/pdf' });
}

export default { makePdf, docOf, fileName };

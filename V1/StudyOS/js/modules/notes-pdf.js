/* ============================================================================
 * StudyOS — a generated note as a PDF
 * ============================================================================
 * "Generate notes" files its answer as a PDF in the module it came from, next
 * to the PDFs it was made from (Veda, 2026-12-11: notes in PDF form, not a
 * Notebook page). The Markdown is drawn with the app's renderer (md.js), turned
 * into a pdfmake document (html-to-pdfmake) and laid out in the browser: real,
 * selectable text, Roboto (Latin, Greek, symbols) and Courier for code.
 *
 * The libraries (~1.8 MB) load only the first time a PDF is made.
 * ------------------------------------------------------------------------- */

import { renderMarkdown } from './md.js';

const VENDOR = [
  '../../vendor/pdfmake-0.3.16/pdfmake.min.js',
  '../../vendor/pdfmake-0.3.16/vfs_fonts.js',
  '../../vendor/pdfmake-0.3.16/courier.js',
  '../../vendor/html-to-pdfmake-2.6.2/browser.js',
];
let _libs = null;

function script(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL(src, import.meta.url).href;
    s.onload = resolve;
    s.onerror = () => reject(new Error('The PDF maker could not load. Check the connection and try again.'));
    document.head.appendChild(s);
  });
}

async function libs() {
  if (!_libs) {
    _libs = (async () => {
      for (const src of VENDOR) await script(src);   // in order: each adds to the one before
      if (!window.pdfMake || !window.htmlToPdfmake) throw new Error('The PDF maker did not start.');
      return { pdfMake: window.pdfMake, htmlToPdfmake: window.htmlToPdfmake };
    })().catch((e) => { _libs = null; throw e; });
  }
  return _libs;
}

const INK = '#1d1d22', SOFT = '#5b5866', LINE = '#d9d6de', CODE_BG = '#f3f1f5', ACCENT = '#6e5a7d';

/** The note's Markdown as pdfmake content (exported for the tests). */
export function contentOf(htmlToPdfmake, markdown) {
  const html = renderMarkdown(String(markdown || ''), { keepHeadings: true })
    .replace(/<div class="md-table">/g, '<div>');
  return htmlToPdfmake(html, {
    tableAutoSize: true,
    removeExtraBlanks: true,
    defaultStyles: {
      h1: { fontSize: 18, bold: true, color: INK, marginTop: 14, marginBottom: 6 },
      h2: { fontSize: 14.5, bold: true, color: INK, marginTop: 12, marginBottom: 5 },
      h3: { fontSize: 12.5, bold: true, color: INK, marginTop: 10, marginBottom: 4 },
      h4: { fontSize: 11.5, bold: true, color: INK, marginTop: 8, marginBottom: 3 },
      p: { margin: [0, 2, 0, 6] },
      ul: { marginBottom: 6, marginLeft: 4 },
      ol: { marginBottom: 6, marginLeft: 4 },
      li: { marginBottom: 2 },
      blockquote: { italics: true, color: SOFT, marginLeft: 10, marginBottom: 6 },
      code: { font: 'Courier', fontSize: 9.5, background: CODE_BG },
      pre: { font: 'Courier', fontSize: 9, background: CODE_BG, margin: [0, 4, 0, 8], preserveLeadingSpaces: true },
      table: { marginBottom: 8, fontSize: 9.5 },
      th: { bold: true, fillColor: CODE_BG, color: INK },
      td: {},
      a: { color: ACCENT, decoration: 'underline' },
    },
  });
}

/** A safe file name from the note's title. */
export function fileName(title) {
  const base = String(title || 'Notes').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Notes';
  return base + '.pdf';
}

/**
 * The note as a PDF File.
 * @param {object} o  { title, markdown, sources: string[], className }
 * @returns {Promise<File>}
 */
export async function makePdf(o) {
  const { pdfMake, htmlToPdfmake } = await libs();
  // "Thursday, November 12, 1:48 PM": the date format every A1 program uses.
  const d = new Date();
  const when = `${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  const from = (o.sources || []).filter(Boolean);
  const doc = {
    pageSize: 'LETTER',
    pageMargins: [54, 54, 54, 54],
    info: { title: String(o.title || 'Notes'), creator: 'StudyOS' },
    defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.25, color: INK },
    content: [
      { text: String(o.title || 'Notes'), fontSize: 20, bold: true, color: INK, marginBottom: 4 },
      { text: [o.className ? o.className + '  ·  ' : '', when].join(''), fontSize: 9, color: SOFT, marginBottom: from.length ? 2 : 10 },
      ...(from.length ? [{ text: 'From ' + from.join(', '), fontSize: 9, color: SOFT, marginBottom: 10 }] : []),
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 504, y2: 0, lineWidth: 0.6, lineColor: LINE }], marginBottom: 8 },
      ...contentOf(htmlToPdfmake, o.markdown),
    ],
    footer: (page, pages) => ({ text: `${page} / ${pages}`, alignment: 'right', fontSize: 8, color: SOFT, margin: [0, 18, 54, 0] }),
  };
  const blob = await pdfMake.createPdf(doc).getBlob();
  return new File([blob], fileName(o.title), { type: 'application/pdf' });
}

export default { makePdf, contentOf, fileName };

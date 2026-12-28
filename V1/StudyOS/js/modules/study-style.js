/* ============================================================================
 * StudyOS — styles for the AI settings view and the notes generator
 * ============================================================================
 * Injected once, from JS, so the page costs nothing extra when they never
 * render. Uses the app's own tokens (--bg2, --text2, --accent …), which are
 * scoped to #study-root.
 * ------------------------------------------------------------------------- */

const CSS = `
/* ── Generate notes (notes-gen-ui.js) ────────────────────────────────── */
.sng-bar { display: flex; flex-direction: column; gap: 8px; margin: 0 0 10px; }
.sng-row, .sng-cut { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sng-cut { font-size: 13px; color: var(--text2); border: 1px solid var(--border); padding: 8px 10px; }
.sng-cut span { flex: 1; min-width: 180px; }
.sng-hint, .sng-count { font-size: 12px; color: var(--text3); font-family: var(--mono); }
.sng-count { color: var(--text2); margin-right: auto; }
.sng-btn:disabled { opacity: .45; cursor: default; }
.sng-btn.sng-go:not(:disabled) { background: var(--ink); color: var(--ground); border-color: var(--ink); }
.sng-check { flex: 0 0 18px; width: 18px; height: 18px; padding: 0; border: 1px solid var(--outline);
  background: var(--field); color: transparent; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.sng-check svg { width: 12px; height: 12px; }
.sng-check.on { background: var(--ink); border-color: var(--ink); color: var(--ground); }
.doc-list:not(.sng-selecting) .sng-check { display: none; }
.doc-list.sng-selecting .doc-item { cursor: pointer; }
.sng { display: flex; flex-direction: column; gap: 8px; }
.sng .sng-lbl { font-size: 13px; font-weight: 500; color: var(--text2); margin-top: 8px; }
.sng-files { display: flex; flex-direction: column; gap: 6px; max-height: 160px; overflow-y: auto; }
.sng-file { border: 1px solid var(--border); padding: 7px 11px; font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
.sng textarea, .sng input[type=text] { width: 100%; box-sizing: border-box; background: var(--bg3); border: 1px solid var(--border2); color: var(--text);
 padding: 9px 11px; font: 400 15px/22px var(--font-sans); }
.sng textarea { min-height: 130px; resize: vertical; }
.sng textarea:focus, .sng input[type=text]:focus { outline: 2px solid var(--link); outline-offset: -1px; border-color: var(--link); }
.sng-save { align-self: flex-start; display: inline-flex; align-items: center; gap: 8px; background: none; border: 1px solid var(--border);
 padding: 6px 10px; color: var(--text2); font-size: 13px; cursor: pointer; }
.sng-save[hidden] { display: none; }
.sng-who { font-size: 13px; color: var(--text3); margin-top: 6px; }
.sng-status { font-size: 13px; line-height: 1.5; color: var(--text2); border: 1px solid var(--border); padding: 9px 11px; }
.sng-status.err { color: var(--danger); border-color: var(--danger); }

/* ── AI settings ─────────────────────────────────────────────────────── */
#sos-ai-root { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 22px; }
.ais-top { display: flex; flex-direction: column; gap: 6px; }
.ais-h { font: 500 28px/32px var(--font-sans); color: var(--ink); margin: 0; }
.ais-lead { font-size: 15px; color: var(--text2); line-height: 1.6; max-width: 62ch; margin: 0; }
.ais-sec { background: var(--panel); padding: 20px; display: flex; flex-direction: column; gap: 20px; }
.ais-sec-hd { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.ais-sec-hd h2 { font-family: var(--sans); font-size: 20px; font-weight: 500; color: var(--text); margin: 0 0 3px; }
.ais-sec-hd p { font-size: 14px; color: var(--text3); margin: 0; }
.ais-now { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; line-height: 20px; color: var(--done); }
.ais-now::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.ais-now:empty { display: none; }
.ais-prov { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 10px; }
.ais-prov button {
  position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; text-align: left;
  background: none; border: 1px solid var(--outline); padding: 16px; cursor: pointer;
  color: var(--ink); font-family: inherit; transition: background .15s;
}
.ais-prov button:hover { background: var(--slot); }
.ais-prov-ic { display: inline-flex; margin-bottom: 12px; }
.ais-prov-ic svg { width: 20px; height: 20px; }
.ais-prov-t { font-size: 14px; font-weight: 500; line-height: 1.3; padding-right: 22px; }
.ais-prov button small { display: block; color: var(--text3); font-size: 13px; line-height: 1.45; }
.ais-prov-tick { position: absolute; top: 16px; right: 16px; display: inline-flex; }
.ais-prov-tick svg { width: 16px; height: 16px; opacity: 0; }
.ais-prov button.on, .ais-prov button.on small { background: var(--tile); border-color: var(--tile); color: var(--on-tile); }
.ais-prov button.on .ais-prov-tick svg { opacity: 1; }
.ais-panel { display: flex; flex-direction: column; gap: 16px; padding-top: 20px; border-top: 1px solid var(--line); }
.ais-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.ais-field { min-width: 0; }
.ais-field label { display: block; font: 500 14px/20px var(--font-sans); color: var(--ink-dim); margin-bottom: 8px; }
.ais-field input:not([type=checkbox]) { width: 100%; height: 40px; background: var(--field); border: 1px solid var(--outline); color: var(--ink);
  padding: 0 12px; font: 400 15px/22px var(--font-sans); }
.ais-field input:focus { outline: 2px solid var(--link); outline-offset: -1px; border-color: var(--link); }
#ais-key, #ais-base, #ais-model { font-family: var(--mono); font-size: 13px; }
.ais-hint { font-size: 13px; color: var(--text3); margin-top: 7px; line-height: 1.45; }
.ais-keyrow { display: flex; gap: 8px; }
.ais-keyrow input, .ais-keyrow .sosc-trigger { flex: 1; min-width: 0; }
.ais-keyrow .btn { height: 40px; flex-shrink: 0; }
.ais-note { display: flex; gap: 12px; align-items: flex-start; font-size: 14px; color: var(--ink-dim); line-height: 20px; margin: 0; }
.ais-note b { color: var(--text); }
.ais-note code { font-family: var(--mono); font-size: 12px; background: var(--slot); padding: 1px 6px; color: var(--text); }
.ais-note-ic { flex-shrink: 0; color: var(--accent2); margin-top: 1px; }
.ais-note-ic svg { width: 16px; height: 16px; display: block; }
.ais-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.ais-msg { font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--text3); }
.ais-msg:empty { display: none; }
.ais-actions .ais-msg { margin-left: 6px; }
.ais-msg.ok { color: var(--done); }
.ais-msg.err { color: var(--danger); }
@media (max-width: 720px) {
  .ais-grid { grid-template-columns: 1fr; }
  .ais-sec { padding: 16px; }
  .ais-h { font-size: 26px; }
  .ais-prov { grid-template-columns: 1fr 1fr; }
}
`;

export function ensureStyle() {
  if (document.getElementById('sos-study-style')) return;
  const el = document.createElement('style');
  el.id = 'sos-study-style';
  el.textContent = CSS;
  document.head.appendChild(el);
}

export default { ensureStyle };

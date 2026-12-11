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
.sng-cut { font-size: 12.5px; color: var(--text2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
.sng-cut span { flex: 1; min-width: 180px; }
.sng-hint, .sng-count { font-size: 12px; color: var(--text3); font-family: var(--mono); }
.sng-count { color: var(--text2); margin-right: auto; }
.sng-btn:disabled { opacity: .45; cursor: default; }
.sng-btn.sng-go:not(:disabled) { color: var(--accent2, var(--accent)) !important; border-color: var(--accent) !important; }
.sng-check { flex: 0 0 20px; width: 20px; height: 20px; padding: 0; border-radius: 5px; border: 1.5px solid var(--border3, var(--border2));
  background: transparent; color: transparent; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.sng-check svg { width: 12px; height: 12px; }
.sng-check.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.doc-list:not(.sng-selecting) .sng-check { display: none; }
.doc-list.sng-selecting .doc-item { cursor: pointer; }
.sng { display: flex; flex-direction: column; gap: 8px; }
.sng .sng-lbl { font-size: 10.5px; font-weight: 800; color: var(--text2); letter-spacing: 1.2px; text-transform: uppercase; margin-top: 8px; }
.sng-files { display: flex; flex-direction: column; gap: 6px; max-height: 160px; overflow-y: auto; }
.sng-file { border: 1px solid var(--border); border-radius: 8px; padding: 7px 11px; font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
.sng textarea, .sng input[type=text] { width: 100%; box-sizing: border-box; background: var(--bg3); border: 1px solid var(--border2); color: var(--text);
  border-radius: 8px; padding: 9px 11px; font: 13px/1.5 var(--sans, inherit); }
.sng textarea { min-height: 130px; resize: vertical; }
.sng textarea:focus, .sng input[type=text]:focus { outline: none; border-color: var(--accent); }
.sng-save { align-self: flex-start; display: inline-flex; align-items: center; gap: 8px; background: none; border: 1px solid var(--border);
  border-radius: 8px; padding: 6px 10px; color: var(--text2); font-size: 12.5px; cursor: pointer; }
.sng-save[hidden] { display: none; }
.sng-who { font-size: 12px; color: var(--text3); margin-top: 6px; }
.sng-status { font-size: 13px; line-height: 1.5; color: var(--text2); border: 1px solid var(--border); border-radius: 8px; padding: 9px 11px; }
.sng-status.err { color: var(--rose, #F2AFAF); border-color: rgba(242, 175, 175, .4); }

/* ── AI settings ─────────────────────────────────────────────────────── */
#sos-ai-root { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 22px; }
.ais-top { display: flex; flex-direction: column; gap: 6px; }
.ais-h { font-family: var(--display, 'Lora', serif); font-size: 26px; font-weight: 600; letter-spacing: -.5px; color: var(--text); margin: 0; }
.ais-lead { font-size: 14.5px; color: var(--text2); line-height: 1.6; max-width: 62ch; margin: 0; }
.ais-sec { background: var(--bg3); border: 1px solid var(--border); border-radius: 14px; padding: 18px; display: flex; flex-direction: column; gap: 18px; }
.ais-sec-hd { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.ais-sec-hd h2 { font-family: var(--display, 'Lora', serif); font-size: 20px; font-weight: 600; color: var(--text); margin: 0 0 3px; }
.ais-sec-hd p { font-size: 13.5px; color: var(--text3); margin: 0; }
.ais-now { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px; border-radius: 999px; font-size: 12px; font-weight: 800; color: var(--mint, #A8DCC0); background: rgba(168, 220, 192, .12); }
.ais-now::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.ais-now:empty { display: none; }
.ais-prov { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 10px; }
.ais-prov button {
  position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; text-align: left;
  background: var(--bg2); border: 1px solid var(--border2); border-radius: 12px; padding: 14px 14px 13px; cursor: pointer;
  color: var(--text); font-family: inherit; transition: border-color .18s, background .18s, transform .18s;
}
.ais-prov button:hover { border-color: var(--border3); transform: translateY(-1px); }
.ais-prov-ic { width: 34px; height: 34px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; color: var(--accent2); background: var(--bg4); }
.ais-prov-ic svg { width: 18px; height: 18px; }
.ais-prov-t { font-size: 14px; font-weight: 800; line-height: 1.3; padding-right: 22px; }
.ais-prov button small { display: block; color: var(--text3); font-size: 12px; line-height: 1.45; }
.ais-prov-tick { position: absolute; top: 12px; right: 12px; width: 20px; height: 20px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: #1a181e; background: transparent; border: 1.5px solid var(--border3); transition: background .18s, border-color .18s; }
.ais-prov-tick svg { width: 11px; height: 11px; opacity: 0; }
.ais-prov button.on { border-color: #8D769A; background: rgba(141, 118, 154, .12); }
.ais-prov button.on .ais-prov-ic { color: #fff; background: #8D769A; }
.ais-prov button.on .ais-prov-tick { background: #8D769A; border-color: #8D769A; color: #fff; }
.ais-prov button.on .ais-prov-tick svg { opacity: 1; }
.ais-panel { display: flex; flex-direction: column; gap: 14px; padding: 18px; border-radius: 16px; background: var(--bg2); border: 1px solid var(--border); }
.ais-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.ais-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.ais-field { min-width: 0; }
.ais-field label { display: block; font-size: 11px; font-weight: 800; color: var(--text2); letter-spacing: 1.1px; margin-bottom: 7px; text-transform: uppercase; }
.ais-field input:not([type=checkbox]) { width: 100%; box-sizing: border-box; height: 44px; background: var(--bg2); border: 1px solid var(--border2); color: var(--text);
  border-radius: 11px; padding: 0 14px; font-size: 14px; font-family: var(--sans, inherit); font-weight: 600; outline: none; transition: border-color .18s, box-shadow .18s; }
.ais-field input:focus { border-color: #8D769A; box-shadow: 0 0 0 3px rgba(141, 118, 154, .3); }
#ais-key, #ais-base, #ais-model { font-family: var(--mono); font-size: 13px; }
.ais-hint { font-size: 12px; color: var(--text3); margin-top: 7px; line-height: 1.45; }
.ais-keyrow { display: flex; gap: 8px; }
.ais-keyrow input, .ais-keyrow .sosc-trigger { flex: 1; min-width: 0; }
.ais-keyrow .btn { height: 44px; flex-shrink: 0; }
.ais-note { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; color: var(--text2); line-height: 1.6; background: var(--bg2); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; margin: 0; }
.ais-note b { color: var(--text); }
.ais-note code { font-family: var(--mono); font-size: 12px; background: rgba(228, 214, 242, .08); padding: 1px 6px; border-radius: 6px; color: var(--text); }
.ais-note-ic { flex-shrink: 0; color: var(--accent2); margin-top: 1px; }
.ais-note-ic svg { width: 16px; height: 16px; display: block; }
.ais-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.ais-msg { font-size: 13px; font-weight: 700; line-height: 1.5; color: var(--text3); }
.ais-msg:empty { display: none; }
.ais-actions .ais-msg { margin-left: 6px; }
.ais-msg.ok { color: var(--mint, #A8DCC0); }
.ais-msg.err { color: var(--rose, #F2AFAF); }
.ais-switches { display: flex; flex-direction: column; border-top: 1px solid var(--border); margin-top: 4px; }
.ais-switch-row { position: relative; display: flex; align-items: center; gap: 16px; padding: 14px 2px; cursor: pointer; border-bottom: 1px solid var(--border); }
.ais-switch-row:last-child { border-bottom: none; }
.ais-switch-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ais-switch-txt b { font-size: 14px; font-weight: 700; color: var(--text); }
.ais-switch-txt small { font-size: 12.5px; color: var(--text3); line-height: 1.45; }
#study-root .ais-switch { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
.ais-switch-ui { position: relative; width: 44px; height: 26px; flex: 0 0 44px; border-radius: 999px; background: var(--bg4); border: 1px solid var(--border2); transition: background .22s, border-color .22s; }
.ais-switch-ui::after { content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #EFECF3; box-shadow: 0 2px 6px rgba(0, 0, 0, .35); transition: transform .22s cubic-bezier(.2, .8, .2, 1); }
.ais-switch:checked + .ais-switch-ui { background: #8D769A; border-color: #8D769A; }
.ais-switch:checked + .ais-switch-ui::after { transform: translateX(18px); }
.ais-switch:focus-visible + .ais-switch-ui { box-shadow: 0 0 0 3px rgba(141, 118, 154, .35); }
@media (max-width: 720px) {
  .ais-grid, .ais-grid.three { grid-template-columns: 1fr; }
  .ais-sec { padding: 16px; border-radius: 18px; }
  .ais-panel { padding: 14px; }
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

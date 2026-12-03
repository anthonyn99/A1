/* ============================================================================
 * StudyOS — styles for the topic breakdown, lesson reader and AI settings
 * ============================================================================
 * Injected once, from JS, so the three views stay one self-contained feature
 * (and the page costs nothing extra when they never render). Uses the app's
 * own tokens (--bg2, --text2, --accent …), which are scoped to #study-root —
 * everything here renders inside it.
 * ------------------------------------------------------------------------- */

const CSS = `
/* ── Topics under a document ─────────────────────────────────────────── */
.sos-topics { margin: -2px 0 10px 18px; padding: 8px 0 4px 14px; border-left: 2px solid var(--border2); }
.sos-topics[hidden] { display: none; }
.sos-topics .bd-status { font-size: 12px; color: var(--text3); font-family: var(--mono); padding: 2px 0 8px; line-height: 1.5; }
.sos-topics .bd-status.err { color: #F2AFAF; }
.sos-topics .bd-row { display: flex; gap: 10px; align-items: flex-start; padding: 8px 10px; border-radius: 6px; cursor: pointer; }
.sos-topics .bd-row:hover { background: var(--bg3); }
.sos-topics .bd-row.off { cursor: default; opacity: .7; }
.sos-topics .bd-row.off:hover { background: none; }
.sos-topics .bd-num { flex: 0 0 22px; height: 22px; border-radius: 50%; display: grid; place-items: center;
  font-size: 11px; font-family: var(--mono); color: var(--text2); border: 1px solid var(--border2); }
.sos-topics .bd-num.done { background: var(--accent); border-color: var(--accent); color: var(--bg); }
.sos-topics .bd-main { flex: 1; min-width: 0; }
.sos-topics .bd-title { font-size: 13.5px; color: var(--text); line-height: 1.35; }
.sos-topics .bd-sum { font-size: 12px; color: var(--text3); line-height: 1.45; margin-top: 2px; }
.sos-topics .bd-meta { font-size: 11px; color: var(--text3); font-family: var(--mono); margin-top: 3px; }.sos-topics .bd-review { color: #f0bd86; }
.sos-topics .bd-badge { flex-shrink: 0; font-size: 10.5px; font-family: var(--mono); color: var(--text3); padding-top: 3px; white-space: nowrap; }
.sos-topics .bd-badge.fail { color: #F2AFAF; }
.sos-topics .bd-head { display: flex; align-items: flex-start; gap: 10px; }
.sos-topics .bd-head .bd-status { flex: 1; min-width: 0; }
.sos-topics .bd-head .bd-imp { flex-shrink: 0; display: inline-flex; align-items: center; gap: 6px; min-height: 30px; padding: 4px 12px; margin-bottom: 6px;
  border-radius: 6px; border: 1px solid var(--accent); background: var(--bg2); color: var(--accent2, var(--accent));
  font-family: var(--sans, inherit); font-size: 12px; font-weight: 600; white-space: nowrap; cursor: pointer; }
.sos-topics .bd-head .bd-imp:hover { background: var(--accent); color: #fff; }
.sos-topics .bd-boxes { flex-shrink: 0; display: flex; gap: 6px; align-items: center; }
.sos-topics .bd-row .bd-box { display: inline-flex; align-items: center; gap: 6px; min-height: 30px; padding: 4px 12px;
  border-radius: 6px; background: var(--bg2); font-family: var(--sans, inherit); font-size: 12px; font-weight: 600; white-space: nowrap; }
.sos-topics .bd-row .bd-box svg { flex-shrink: 0; }
.sos-topics .bd-row .bd-box:disabled { opacity: .4; cursor: default; border-color: var(--border2); color: var(--text2); }
.sos-topics .bd-row .bd-sugg { padding: 4px 9px; color: var(--text3); }
.sos-topics .bd-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent2, var(--accent)); }
@media (max-width: 600px) { .sos-topics .bd-row { flex-wrap: wrap; } .sos-topics .bd-boxes { margin-left: 32px; } }
.sos-topics .bd-info { background: none; border: none; color: var(--text3); cursor: pointer; font-size: 12px; padding: 0 4px; }
.sos-topics .bd-detail { font-size: 11px; color: var(--text3); line-height: 1.55; margin: 4px 0 8px; }
.sos-topics .bd-actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 0 4px; }
.sos-topics .bd-actions button, .sos-topics .bd-row button { font-size: 11px; font-family: var(--mono); padding: 4px 10px;
  border-radius: 4px; border: 1px solid var(--border2); background: none; color: var(--text2); cursor: pointer; }
.sos-topics .bd-actions button:hover, .sos-topics .bd-row button:hover { border-color: var(--accent); color: var(--accent2); }
.sos-topics .bd-actions .quiet { border-color: transparent; color: var(--text3); }

/* ── Lesson reader ───────────────────────────────────────────────────── */
#sos-lesson-root { max-width: 760px; margin: 0 auto; padding-bottom: 60px; }
.sl-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 18px; flex-wrap: wrap; }
.sl-back { background: none; border: none; color: var(--text3); font-size: 12px; font-family: var(--mono); cursor: pointer; padding: 4px 0; max-width: 60%;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: left; }
.sl-back:hover { color: var(--accent2); }
.sl-crumb { font-size: 11px; color: var(--text3); font-family: var(--mono); letter-spacing: .3px; }
.sl-top-r { display: flex; align-items: center; gap: 10px; margin-left: auto; }
.sl-full-btn { background: none; border: none; color: var(--text3); cursor: pointer; padding: 4px; font-size: 15px; line-height: 0; border-radius: 4px; }
.sl-full-btn:hover { color: var(--accent2); }
.sl-bm-btn.on { color: var(--accent2); }
.sl-bm-btn.on svg { fill: currentColor; }
/* Bookmarks sheet (breakdown-ui bookmarksSheet) */
.bm-topic { font-size: 11px; color: var(--text3); font-family: var(--mono); letter-spacing: .3px; margin: 14px 0 4px; }
.bm-topic:first-child { margin-top: 0; }
.bm-row { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: 6px; cursor: pointer; }
.bm-row:hover, .bm-row:focus { background: var(--bg3); outline: none; }
.bm-main { flex: 1; min-width: 0; }
.bm-head { font-size: 13.5px; color: var(--text); line-height: 1.4; }
.bm-meta { font-size: 11px; color: var(--text3); font-family: var(--mono); margin-top: 2px; }
.bm-quote { font-size: 12.5px; color: var(--text2); line-height: 1.5; margin-top: 4px; padding-left: 8px; border-left: 2px solid var(--border2); }
.bm-del { background: none; border: none; color: var(--text3); cursor: pointer; padding: 4px; line-height: 0; border-radius: 4px; }
.bm-del:hover { color: var(--text); }
/* Full screen: just the lesson; the shell steps away (lesson-ui setFull). */
#study-root.sl-full .sidebar, #study-root.sl-full .topbar, #study-root.sl-full #sos-pomo-banner { display: none !important; }
#study-root.sl-full #view-lesson { padding-top: 40px; }
.sl-title { font-family: var(--font-accent); font-size: 28px; line-height: 1.2; color: var(--text); margin: 0 0 6px; font-weight: 600; }
.sl-sub { font-size: 13px; color: var(--text3); margin-bottom: 16px; line-height: 1.5; }
.sl-bar { height: 3px; background: var(--bg3); border-radius: 2px; overflow: hidden; }
.sl-bar > div { height: 100%; background: var(--accent); transition: width .25s; }
.sl-count { font-size: 11px; color: var(--text3); font-family: var(--mono); margin: 8px 0 14px; display: flex; justify-content: space-between; }
.sl-card { background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 26px 28px; min-height: 240px; }
.sl-card.example { border-left: 3px solid var(--accent); }
.sl-kind { font-size: 10px; letter-spacing: 1.2px; text-transform: uppercase; color: var(--accent2); font-family: var(--mono); margin-bottom: 6px; }
.sl-card h2 { font-size: 19px; color: var(--text); margin: 0 0 14px; font-weight: 700; line-height: 1.3; }
.sl-prose { font-size: 15.5px; line-height: 1.72; color: var(--text2); }
.sl-prose p { margin: 0 0 14px; }
.sl-prose h3, .sl-prose h4 { color: var(--text); margin: 20px 0 8px; font-size: 16px; }
.sl-prose strong { color: var(--text); }
.sl-prose ul, .sl-prose ol { margin: 0 0 14px; padding-left: 22px; }
.sl-prose li { margin: 4px 0; }
.sl-prose code { font-family: var(--mono); font-size: 13px; background: var(--bg4); padding: 1px 5px; border-radius: 4px; color: var(--text); }
.sl-prose pre { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 12px 14px; overflow-x: auto; margin: 0 0 14px; }
.sl-prose pre code { background: none; padding: 0; font-size: 13px; line-height: 1.55; white-space: pre; }
.sl-prose blockquote { margin: 0 0 14px; padding: 8px 14px; border-left: 3px solid var(--accent); background: var(--bg3); border-radius: 0 6px 6px 0; }
.sl-prose .md-table { overflow-x: auto; margin: 0 0 14px; }
.sl-prose table { border-collapse: collapse; font-size: 13.5px; min-width: 100%; }
.sl-prose th, .sl-prose td { border: 1px solid var(--border2); padding: 7px 10px; text-align: left; vertical-align: top; }
.sl-prose th { background: var(--bg3); color: var(--text); }
.sl-fig { margin: 0 0 14px; }
.sl-fig img { display: block; max-width: 100%; height: auto; margin: 0 auto; border: 1px solid var(--border2); border-radius: 6px; background: #fff; }
.sl-fig img.drawn { width: 100%; max-height: 70vh; padding: 10px; box-sizing: border-box; }
.sl-fig figcaption { margin-top: 6px; }
.sl-fig figcaption .sl-link { font-size: 12px; padding: 0; }
.sl-fig-slot { padding: 24px; text-align: center; border: 1px dashed var(--border2); border-radius: 6px; }
.sl-step { display: flex; gap: 14px; padding: 12px 0; border-top: 1px solid var(--border); }
.sl-step:first-of-type { border-top: none; }
.sl-step-n { flex: 0 0 28px; height: 28px; border-radius: 50%; background: var(--accent); color: var(--bg); display: grid; place-items: center;
  font-weight: 700; font-size: 13px; }
.sl-step-t { color: var(--text); font-weight: 700; font-size: 15px; margin: 3px 0 6px; }
.sl-q { margin-bottom: 20px; }
.sl-q-stem { color: var(--text); font-size: 15px; line-height: 1.55; margin-bottom: 8px; }
.sl-choice { display: block; width: 100%; text-align: left; background: var(--bg3); border: 1px solid var(--border2); color: var(--text2);
  padding: 10px 12px; border-radius: 6px; margin: 6px 0; font-size: 14px; cursor: pointer; font-family: inherit; line-height: 1.4; }
.sl-choice:hover { border-color: var(--accent); }
.sl-choice.picked { border-color: var(--accent); color: var(--text); background: rgba(141,118,154,.14); }
.sl-choice.right { border-color: #A8DCC0; background: rgba(111,191,142,.14); color: var(--text); }
.sl-choice.wrong { border-color: #F2AFAF; background: rgba(217,128,128,.12); }
.sl-choice:disabled { cursor: default; }
.sl-expl { font-size: 13.5px; line-height: 1.6; color: var(--text2); background: var(--bg3); border-radius: 6px; padding: 10px 12px; margin-top: 8px; }
.sl-verdict { font-size: 13px; font-family: var(--mono); color: var(--text2); margin-top: 6px; }
.sl-nav { display: flex; justify-content: space-between; gap: 10px; margin-top: 16px; }
.sl-nav button, .sl-inline-btn { font-size: 13px; padding: 9px 16px; border-radius: 6px; border: 1px solid var(--border2); background: var(--bg2);
  color: var(--text); cursor: pointer; font-family: inherit; }
.sl-nav button.primary, .sl-inline-btn.primary { background: var(--accent); border-color: var(--accent); color: var(--bg); font-weight: 700; }
.sl-nav button:disabled { opacity: .4; cursor: default; }
.sl-topicnav { display: flex; justify-content: space-between; gap: 12px; margin-top: 28px; padding-top: 16px; border-top: 1px solid var(--border); }
.sl-topicnav button { background: none; border: none; color: var(--text3); font-size: 12px; cursor: pointer; max-width: 48%; text-align: left;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: inherit; }
.sl-topicnav button:last-child { text-align: right; }
.sl-topicnav button:hover { color: var(--accent2); }
.sl-add { text-decoration: none !important; opacity: .45; margin-left: 4px; white-space: nowrap; }
li:hover > .sl-add, .sl-add:focus { opacity: 1; }
@media (hover: none) { .sl-add { opacity: .7; } }
.sl-muted { font-size: 12px; color: var(--text3); line-height: 1.5; }
.sl-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 14px; }
.sl-link { background: none; border: none; color: var(--text3); font-size: 11px; font-family: var(--mono); cursor: pointer; text-decoration: underline; padding: 0; }
@media (max-width: 640px) {
  .sl-card { padding: 18px 16px; }
  .sl-title { font-size: 23px; }
  .sl-prose { font-size: 15px; }
}

/* ── Watch: the explainer video (lesson-video-ui.js, explainer-stage.js) ── */
.vx { margin-top: 6px; }
.vx-frame { position: relative; aspect-ratio: 16 / 9; width: 100%; max-height: calc(100vh - 220px); margin: 0 auto;
  background: radial-gradient(130% 120% at 0% 0%, color-mix(in srgb, var(--accent) 9%, var(--bg2)) 0%, var(--bg2) 55%);
  border: 1px solid var(--border); border-radius: 12px; overflow: hidden; container-type: size; }
.sl-full .vx-frame { max-width: calc((100vh - 150px) * 16 / 9); }
.vx-stage { position: absolute; inset: 0; }
.vx-scene { position: absolute; inset: 0; padding: 5.5cqh 6cqw 15cqh; display: flex; flex-direction: column; justify-content: center; gap: 2.2cqh; }
.vx-enter { animation: vx-scene .55s cubic-bezier(.2, .7, .2, 1) both; }
@keyframes vx-scene { from { opacity: 0; transform: translateY(2.2cqh) scale(.985); } to { opacity: 1; transform: none; } }
.vx-kicker { font-family: var(--mono); font-size: max(11px, 2.6cqmin); letter-spacing: .14em; text-transform: uppercase; color: var(--accent2, var(--accent)); font-weight: 600; }
.vx-muted { color: var(--text3); font-size: max(12px, 2.6cqmin); }
/* title */
.vx-title { text-align: center; }
.vx-title h1 { font-size: max(22px, 8.5cqmin); line-height: 1.1; margin: 0; color: var(--text); font-weight: 800; letter-spacing: -.01em; animation: vx-rise .8s .1s cubic-bezier(.2, .7, .2, 1) both; }
.vx-title p { font-size: max(13px, 3.6cqmin); color: var(--text2); margin: 2.5cqh 0 0; animation: vx-rise .8s .45s cubic-bezier(.2, .7, .2, 1) both; }
.vx-title h1::after { content: ''; display: block; width: 10cqw; height: .7cqh; min-height: 3px; margin: 3cqh auto 0; border-radius: 2px; background: var(--accent); animation: vx-grow .7s .5s ease-out both; }
@keyframes vx-rise { from { opacity: 0; transform: translateY(3cqh); } to { opacity: 1; transform: none; } }
@keyframes vx-grow { from { transform: scaleX(0); } to { transform: none; } }
/* key terms and points: they appear as they are said */
.vx-terms { display: flex; flex-wrap: wrap; gap: 2.4cqh 2.4cqw; justify-content: center; align-content: center; flex: 1; }
.vx-term { font-size: max(16px, 6.4cqmin); font-weight: 800; color: var(--text); padding: 1.4cqh 2.6cqw; border-radius: 1.6cqh;
  background: color-mix(in srgb, var(--accent) 14%, transparent); border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  opacity: 0; transform: translateY(2cqh) scale(.92); transition: opacity .45s, transform .55s cubic-bezier(.2, .9, .3, 1.3); }
.vx-term.on { opacity: 1; transform: none; }
.vx-bullets { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2.4cqh; }
.vx-bullets li { font-size: max(14px, 4.4cqmin); line-height: 1.35; color: var(--text); padding-left: 3.4cqw; position: relative;
  opacity: .12; transform: translateX(-1.5cqw); transition: opacity .45s, transform .45s; }
.vx-bullets li::before { content: ''; position: absolute; left: 0; top: .55em; width: 1.4cqh; height: 1.4cqh; min-width: 6px; min-height: 6px; border-radius: 50%; background: var(--accent); }
.vx-bullets li.on { opacity: 1; transform: none; }
/* diagram and code */
.vx-dia { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
.vx-dia .dg { margin: 0; width: 100%; }
.vx-dia .dg-svg { max-height: 50cqh; width: auto; max-width: 100%; }
.vx-frame .dg-cap { font-size: max(11px, 2.6cqmin); color: var(--text2); }
.vx-frame .dg-svg text { font-size: 15px; }
.vx-frame .dg-edge { stroke-width: 2; }
.vx-note { min-height: 3.6cqh; text-align: center; font-size: max(12px, 3cqmin); color: var(--text2); }
.vx-note b { color: var(--accent2, var(--accent)); font-family: var(--mono); font-weight: 600; margin-right: .4em; }
.vx-in { animation: vx-pop .5s cubic-bezier(.2, .9, .3, 1.2) both; transform-box: fill-box; transform-origin: center; }
@keyframes vx-pop { from { opacity: 0; transform: scale(.6); } to { opacity: 1; transform: none; } }
.vx-frame .dg-hl { animation: vx-glow 1.2s ease-out; }
@keyframes vx-glow { from { filter: drop-shadow(0 0 6px var(--accent)); } to { filter: none; } }
.vx-frame .dg-node circle, .vx-frame .dg-node rect, .vx-frame .dg-edge { transition: fill .4s, stroke .4s; }
.vx-code { flex: 1; min-height: 0; display: grid; grid-template-columns: 1.2fr 1fr; gap: 3cqw; align-items: center; }
.vx-code.solo { grid-template-columns: 1fr; }
.vx-code-src { max-height: 62cqh; overflow: hidden; }
.vx-code-src .v2-line { font-size: max(11px, 3cqmin); transition: background .35s; }
.vx-code-src .v2-code { margin: 0; }
.vx-code-src .v2-line.sel { background: color-mix(in srgb, var(--accent) 22%, transparent); box-shadow: inset 3px 0 0 var(--accent); }
.vx-code-dia .dg-svg { max-height: 48cqh; }
/* compare */
.vx-compare { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 3cqw; align-items: start; }
.vx-panel { border: 1px solid var(--border2); border-radius: 1.6cqh; padding: 3cqh 2.4cqw; opacity: .12; transform: translateY(2cqh); transition: opacity .5s, transform .5s; }
.vx-panel.on { opacity: 1; transform: none; }
.vx-plabel { font-size: max(13px, 3.8cqmin); font-weight: 800; color: var(--accent2, var(--accent)); margin-bottom: 1.4cqh; }
.vx-pbody { font-size: max(12px, 3cqmin); color: var(--text2); line-height: 1.45; }
.vx-panel .dg-svg { max-height: 30cqh; }
/* a page of the document, slowly zooming */
.vx-fig { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; border-radius: 1.2cqh; }
.vx-fig img { max-width: 100%; max-height: 66cqh; border-radius: 1cqh; box-shadow: 0 1cqh 4cqh rgba(0, 0, 0, .35); animation: vx-kb 18s ease-in-out both; }
@keyframes vx-kb { from { transform: scale(1); } to { transform: scale(1.12) translate(-2%, -2%); } }
/* a question: think, then the answer */
.vx-q { font-size: max(15px, 5cqmin); font-weight: 700; color: var(--text); line-height: 1.3; }
.vx-opts { display: grid; grid-template-columns: 1fr 1fr; gap: 1.8cqh 2cqw; }
.vx-opt { display: flex; gap: 1.4cqw; align-items: center; font-size: max(12px, 3.2cqmin); color: var(--text); padding: 1.6cqh 1.8cqw;
  border: 1px solid var(--border2); border-radius: 1.4cqh; transition: background .4s, border-color .4s, opacity .4s; }
.vx-opt span { font-family: var(--mono); font-weight: 700; color: var(--text3); }
.vx-opt.right { border-color: #4caf7d; background: color-mix(in srgb, #4caf7d 18%, transparent); }
.vx-opt.right span { color: #4caf7d; }
.vx-opt.dim { opacity: .4; }
.vx-think { position: absolute; right: 5cqw; top: 5cqh; width: 11cqh; height: 11cqh; min-width: 40px; min-height: 40px; }
.vx-think svg { width: 100%; height: 100%; transform: rotate(-90deg); }
.vx-think circle { fill: none; stroke: var(--accent); stroke-width: 3; stroke-dasharray: 97.4; stroke-dashoffset: calc(97.4 * (1 - var(--p, 1))); transition: stroke-dashoffset .2s linear; }
.vx-think b { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: max(13px, 4cqmin); color: var(--text); }
.vx-answer { animation: vx-rise .5s both; }
.vx-ans { font-size: max(14px, 4.4cqmin); font-weight: 800; color: #4caf7d; }
.vx-expl { font-size: max(12px, 3cqmin); color: var(--text2); margin-top: 1cqh; line-height: 1.45; }
/* captions, end card */
.vx-cap { position: absolute; left: 6cqw; right: 6cqw; bottom: 3cqh; text-align: center; font-size: max(12px, 3.4cqmin); line-height: 1.4; color: var(--text); }
.vx-cap:not(:empty) { text-shadow: 0 1px 2px rgba(0, 0, 0, .35); }
.vx-cap b { color: var(--accent2, var(--accent)); font-weight: 700; }
.vx-endcard { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3cqh;
  background: color-mix(in srgb, var(--bg2) 94%, transparent); animation: vx-scene .4s both; }
.vx-endcard h2 { margin: 0; font-size: max(18px, 6cqmin); color: var(--text); }
.vx-endcard[hidden], .vx-cap[hidden], .vx-think[hidden], .vx-answer[hidden] { display: none; }
.vx-endrow, .vx-row { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.vx-notice { font-size: 12px; color: var(--text3); text-align: center; margin-top: 8px; }
/* controls */
.vx-track { position: relative; height: 18px; margin-top: 10px; cursor: pointer; touch-action: none;
  background: linear-gradient(var(--border2), var(--border2)) center / 100% 4px no-repeat; }
.vx-fill { position: absolute; left: 0; top: 7px; height: 4px; border-radius: 2px; background: var(--accent); width: 0; }
.vx-fill::after { content: ''; position: absolute; right: -6px; top: -4px; width: 12px; height: 12px; border-radius: 50%; background: var(--accent); }
.vx-track i { position: absolute; top: 6px; width: 2px; height: 6px; background: var(--bg2); }
.vx-ctl { display: flex; align-items: center; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
.vx-ctl button, .vx-ctl select { background: none; border: 1px solid var(--border2); color: var(--text2); border-radius: 6px; cursor: pointer; font-family: inherit;
  height: 36px; min-width: 38px; padding: 0 10px; font-size: 12.5px; display: inline-flex; align-items: center; justify-content: center; }
.vx-ctl .sosc-trigger { height: 36px; font-size: 12.5px; }
.vx-ctl button:hover { border-color: var(--accent); color: var(--text); }
.vx-ctl .vx-play { background: var(--accent); border-color: var(--accent); color: var(--bg); min-width: 48px; font-size: 15px; }
.vx-ctl .vx-txt { font-family: var(--mono); font-size: 12px; }
.vx-ctl .vx-txt.on { color: var(--accent2, var(--accent)); border-color: var(--accent); }
.vx-time { font-family: var(--mono); font-size: 12px; color: var(--text3); margin-left: 4px; }
.vx-sp { flex: 1; }
/* before there is a video */
.vx-make { background: var(--bg2); border: 1px solid var(--border); border-radius: 12px; padding: 26px 28px; max-width: 620px; margin: 6px auto 0; }
.vx-make h2 { margin: 0 0 10px; font-size: 19px; color: var(--text); }
.vx-p { font-size: 14px; color: var(--text2); line-height: 1.6; margin: 0 0 12px; }
.vx-cost { font-size: 13.5px; color: var(--text2); line-height: 1.7; margin: 0 0 14px; padding-left: 18px; }
.vx-warn { color: #e0896b; }
.vx-note-in { display: block; font-size: 12.5px; color: var(--text2); margin-bottom: 14px; }
.vx-note-in input { display: block; width: 100%; margin-top: 6px; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border2); background: var(--bg); color: var(--text); font-family: inherit; }
.vx-make .vx-row { justify-content: flex-start; }
.vx-busy { display: flex; align-items: center; gap: 12px; font-size: 14px; color: var(--text2); }
.vx-spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--border2); border-top-color: var(--accent); animation: vx-rot .8s linear infinite; }
@keyframes vx-rot { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  /* A phone holds it upright: a taller frame leaves the captions room under the picture. */
  .vx-frame { border-radius: 8px; aspect-ratio: 4 / 5; max-height: calc(100vh - 190px); }
  .vx-scene { padding: 5cqmin 5cqw 22cqh; }
  .vx-code { grid-template-columns: 1fr; }
  .vx-code-dia { display: none; }
  .vx-compare { grid-template-columns: 1fr; }
  .vx-ctl button, .vx-ctl select { height: 34px; padding: 0 8px; }
  .vx-opts { grid-template-columns: 1fr; }
  .vx-make { padding: 18px 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .vx-enter, .vx-title h1, .vx-title p, .vx-title h1::after, .vx-in, .vx-frame .dg-hl, .vx-fig img, .vx-answer, .vx-endcard { animation: none !important; }
  .vx-term, .vx-bullets li, .vx-panel { transform: none !important; transition: opacity .3s; }
}

/* ── v2 lessons (steps, callouts, diagrams, code, checks) ────────────── */
.sl-card.v2 .sl-prose { font-size: 16.5px; line-height: 1.6; max-width: 70ch; }
.sl-card.v2 .sl-prose p { margin: 0 0 12px; }
.sl-card.v2.trap { background: color-mix(in srgb, #F0BD86 7%, var(--bg2)); border-color: color-mix(in srgb, #F0BD86 35%, var(--border)); }
.sl-enter { animation: v2-in .15s ease-out; }
@keyframes v2-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .sl-enter { animation: none; } }
.v2-type { color: var(--accent2, var(--accent)); text-transform: uppercase; letter-spacing: 1px; }
.v2-hook .sl-prose { font-size: 18.5px; line-height: 1.55; color: var(--text); }
.v2-why { font-size: 14px; color: var(--text2); line-height: 1.55; margin: 4px 0 14px; max-width: 70ch; }
.v2-why span { display: block; font-size: 10.5px; letter-spacing: 1.1px; text-transform: uppercase; color: var(--accent2, var(--accent)); font-family: var(--mono); margin-bottom: 3px; }
.v2-chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 14px; }
.v2-chip { font-size: 11.5px; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--border2); color: var(--text2); background: none; font-family: inherit; }
button.v2-chip { cursor: pointer; } button.v2-chip:hover { border-color: var(--accent); color: var(--text); }
.v2-callout { display: flex; gap: 10px; align-items: flex-start; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 9%, transparent);
  border-radius: 0 6px 6px 0; padding: 9px 12px; margin: 12px 0 0; font-size: 14.5px; line-height: 1.55; color: var(--text2); max-width: 70ch; }
.v2-callout.v2-trap { border-left-color: #F0BD86; background: color-mix(in srgb, #F0BD86 9%, transparent); }
.v2-ci { flex-shrink: 0; font-size: 14px; line-height: 1.5; }
/* diagrams */
.dg { margin: 14px 0; text-align: center; }
.dg-svg { display: block; margin: 0 auto; height: auto; overflow: visible; font-family: var(--mono); }
.dg.v2-big .dg-svg { max-height: 420px; }
.dg-cap { font-size: 12.5px; color: var(--text3); margin-top: 8px; line-height: 1.45; }
.dg-unavail { font-size: 11px; color: var(--text3); font-family: var(--mono); margin-top: 4px; }
.dg-svg text { fill: var(--text); font-size: 13px; }
.dg-svg .dg-val { font-weight: 600; }
.dg-svg .dg-label, .dg-svg .dg-ptr { fill: var(--accent2, var(--accent)); font-size: 11px; }
.dg-svg .dg-idx, .dg-svg .dg-date, .dg-svg .dg-elabel { fill: var(--text3); font-size: 11px; }
.dg-svg .dg-class { font-weight: 700; font-size: 13px; }
.dg-svg .dg-fname { fill: var(--text2); font-size: 12px; }
.dg-svg .dg-ftext { font-size: 12px; }
.dg-svg .dg-nulltxt { fill: var(--text3); font-size: 13px; }
.dg-node circle, .dg-node rect, .dg-node polygon { fill: var(--bg3); stroke: var(--border2); stroke-width: 1.5; }
.dg-frame { fill: none; stroke: var(--border2); stroke-width: 1.5; }
.dg-sep { stroke: var(--border2); stroke-width: 1.2; }
.dg-edge { stroke: var(--text3); stroke-width: 1.6; fill: none; }
.dg-edge.dg-null { stroke-dasharray: 3 3; }
.dg-head { fill: var(--text3); }
.dg-elabelbg { fill: var(--bg2); }
.dg-empty rect { stroke-dasharray: 4 3; fill: none; }
.dg-node.dg-hl circle, .dg-node.dg-hl rect, .dg-node.dg-hl polygon { stroke: var(--accent); stroke-width: 2.4; fill: color-mix(in srgb, var(--accent) 24%, var(--bg3)); }
.dg-edge.dg-hl { stroke: var(--accent); stroke-width: 2.4; }
.dg-dim { opacity: .35; }
.dg-tablewrap { overflow-x: auto; }
.dg-table { border-collapse: collapse; font-size: 13.5px; margin: 0 auto; min-width: 60%; }
.dg-table th, .dg-table td { border: 1px solid var(--border2); padding: 6px 10px; text-align: left; vertical-align: top; color: var(--text2); }
.dg-table th { background: var(--bg3); color: var(--text); }
.dg-table tr.dg-hl td { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--text); }
.dg-table tr.dg-dim { opacity: .35; }
/* walkthrough */
.v2-note { text-align: center; font-size: 14.5px; color: var(--text); min-height: 22px; margin: -2px 0 8px; }
.v2-frames { display: flex; justify-content: center; align-items: center; gap: 10px; }
.v2-frames button:not(.sl-link) { width: 36px; height: 32px; border-radius: 6px; border: 1px solid var(--border2); background: var(--bg3); color: var(--text); cursor: pointer; font-size: 12px; }
.v2-frames button:disabled { opacity: .35; cursor: default; }
.v2-fc { font-family: var(--mono); font-size: 12px; color: var(--text3); min-width: 44px; text-align: center; }
/* code */
.v2-code { position: relative; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px 0; margin: 12px 0; overflow-x: auto; }
.v2-lang { position: absolute; top: 6px; right: 10px; font-size: 10px; font-family: var(--mono); color: var(--text3); text-transform: uppercase; letter-spacing: 1px; }
.v2-lines { min-width: max-content; }
.v2-line { display: flex; font-family: var(--mono); font-size: 13px; line-height: 1.6; padding: 0 14px; white-space: pre; }
.v2-line code { font-family: inherit; color: var(--text2); }
.v2-line.ann { cursor: pointer; }
.v2-line.ann:hover, .v2-line.sel { background: color-mix(in srgb, var(--accent) 13%, transparent); }
.v2-ln { width: 22px; flex-shrink: 0; color: var(--text3); text-align: right; user-select: none; opacity: .6; }
.v2-dot { width: 18px; flex-shrink: 0; text-align: center; color: var(--accent2, var(--accent)); font-size: 9px; line-height: 21px; user-select: none; }
.hl-kw { color: #C9A6E0; } .hl-type { color: #9FC7E8; } .hl-str { color: #A8DCC0; } .hl-num { color: #F0BD86; } .hl-com { color: var(--text3); font-style: italic; }
.v2-annote { font-size: 14px; color: var(--text2); line-height: 1.5; min-height: 21px; }
.v2-annote b { color: var(--accent2, var(--accent)); font-family: var(--mono); font-size: 12px; margin-right: 6px; }
.dg.v2-linked .dg-svg { max-height: 220px; }
/* compare */
.v2-compare { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 10px; }
.v2-panel { border: 1px solid var(--border); border-radius: 8px; padding: 12px; min-width: 0; background: var(--bg3); }
.v2-plabel { font-size: 11px; letter-spacing: 1px; text-transform: uppercase; color: var(--accent2, var(--accent)); font-family: var(--mono); margin-bottom: 8px; }
.v2-panel .v2-code { margin: 6px 0 0; }
.v2-panel .sl-prose { font-size: 14.5px; }
/* checks */
.v2-prompt { font-size: 16.5px; color: var(--text); line-height: 1.55; margin: 2px 0 12px; }
.v2-prompt .sl-prose, .v2-prompt p { font-size: inherit; }
.v2-opts .sl-choice { display: flex; gap: 10px; align-items: baseline; }
.v2-key { font-family: var(--mono); font-size: 10.5px; color: var(--text3); border: 1px solid var(--border2); border-radius: 4px; padding: 0 5px; flex-shrink: 0; }
.v2-input, .v2-blank { background: var(--bg); border: 1px solid var(--border2); color: var(--text); border-radius: 6px; font-size: 15px; font-family: var(--mono); outline: none; }
.v2-input { width: 100%; box-sizing: border-box; padding: 9px 12px; }
.v2-blank { width: 9em; max-width: 60%; padding: 2px 8px; margin: 0 4px; }
.v2-input:focus, .v2-blank:focus { border-color: var(--accent); }
.v2-order { list-style: decimal; padding-left: 26px; margin: 0; }
.v2-order li { display: flex; justify-content: space-between; align-items: center; gap: 10px; background: var(--bg3); border: 1px solid var(--border2); border-radius: 6px; padding: 7px 10px; margin: 6px 0; color: var(--text2); }
.v2-order li.right { border-color: #A8DCC0; } .v2-order li.wrong { border-color: #F2AFAF; }
.v2-mv { display: flex; gap: 4px; flex-shrink: 0; }
.v2-mv button { width: 30px; height: 28px; border-radius: 5px; border: 1px solid var(--border2); background: var(--bg2); color: var(--text); cursor: pointer; }
.v2-mv button:disabled { opacity: .3; cursor: default; }
.v2-result { margin-top: 12px; padding: 10px 12px; border-radius: 6px; background: var(--bg3); font-size: 14.5px; color: var(--text2); line-height: 1.55; border-left: 3px solid var(--border2); }
.v2-result.ok { border-left-color: #A8DCC0; } .v2-result.no { border-left-color: #F2AFAF; }
.v2-result b { color: var(--text); }
.v2-expl { margin-top: 4px; }
.v2-result .sl-link { margin-top: 6px; display: inline-block; }
/* recap + cheat sheet */
.v2-takeaways { list-style: none; padding: 0; margin: 0 0 6px; }
.v2-takeaways li { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 15.5px; color: var(--text2); line-height: 1.5; }
.v2-takeaways li:last-child { border-bottom: none; }
.v2-explain { margin-top: 22px; padding-top: 14px; border-top: 1px solid var(--border); }
.v2-explain label { display: block; font-size: 13px; color: var(--text); margin-bottom: 6px; }
.v2-explain textarea { width: 100%; box-sizing: border-box; background: var(--bg); border: 1px solid var(--border2); color: var(--text); border-radius: 6px; padding: 8px 10px; font: inherit; font-size: 14px; resize: vertical; }
.v2-sheet-b { padding-left: 20px; margin: 6px 0 10px; font-size: 15.5px; line-height: 1.6; color: var(--text2); }
.v2-bigo { margin-top: 12px; }
.v2-print .v2-code { background: #f7f6f9; }
/* the full cheat sheet (cheat-sheet.js) */
.cs-tldr { font-size: 16px; line-height: 1.55; color: var(--text); margin: 2px 0 20px; padding-left: 12px; border-left: 3px solid var(--accent); }
.cs-why { font-size: 14.5px; line-height: 1.6; color: var(--text2); margin: -8px 0 22px; }
.cs-cols { max-width: 72ch; }
.cs-cols.cs-end { max-width: none; columns: 2 260px; column-gap: 28px; }
.cs-sec { break-inside: avoid; margin: 0 0 22px; }
.cs-intro, .cs-intro p { font-size: 14.5px; line-height: 1.6; color: var(--text); margin: 0 0 8px; }
.cs-cmp { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; font-size: 14px; line-height: 1.55; color: var(--text2); margin: 4px 0 8px; }
.cs-we-title { font-size: 14.5px; font-weight: 600; color: var(--text); margin: 0 0 4px; }
.cs-we-result { font-size: 14px; line-height: 1.55; color: var(--text); margin: 8px 0 0; }
.cs-sec h3 { font-family: var(--mono); font-size: 11px; font-weight: 600; letter-spacing: 1px; text-transform: uppercase; color: var(--accent2, var(--accent)); margin: 0 0 6px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
.cs-terms { margin: 0; }
.cs-terms div { padding: 4px 0; }
.cs-terms dt { font-size: 14.5px; font-weight: 600; color: var(--text); }
.cs-terms dd { margin: 1px 0 0; font-size: 14px; line-height: 1.5; color: var(--text2); }
.cs-list { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.55; color: var(--text2); }
.cs-list li { margin: 5px 0; }
.cs-list b { color: var(--text); }
ol.cs-list li::marker { font-family: var(--mono); font-size: 12px; color: var(--accent2, var(--accent)); }
.cs-vis { display: grid; gap: 18px; margin: 10px 0 18px; }
.cs-vis.two { grid-template-columns: 1fr 1fr; align-items: start; }
.cs-vis figure { margin: 0; min-width: 0; }
.cs-table figcaption { font-size: 12.5px; color: var(--text3); margin-bottom: 6px; }
.cs-table .dg-table { width: 100%; min-width: 0; font-size: 13px; }
.cs-code .v2-code { margin: 0 0 18px; }
.cs-end { border-top: 1px solid var(--border); padding-top: 14px; }
.cs-wrong { color: var(--text3); }
.cs-arrow { color: var(--text3); }
.cs-status { font-size: 13px; color: var(--text3); margin: -4px 0 14px; }
.cs-status .sl-link { margin-left: 6px; }
@media (max-width: 600px) {
  .v2-compare, .cs-vis.two, .cs-cmp { grid-template-columns: 1fr; }
  .cs-cols.cs-end { columns: 1; }
  .sl-card.v2 .sl-prose { font-size: 16px; }
  .v2-hook .sl-prose { font-size: 17px; }
  .v2-line { font-size: 12px; padding: 0 10px; }
}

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

/** The stylesheet text (the cheat-sheet print window reuses the v2 part). */
export const styleCss = () => CSS;

export default { ensureStyle, styleCss };

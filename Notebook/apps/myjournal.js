/* MyJournal (key tj): Tony's side of Notebook, as an app.
   Loaded by Notebook.mount({ profile: 'tony' }),
   which writes this script in where the host called it, while the page parses.
   It builds #tj-root right before its own <script> tag, then runs the app.
   How it opens inside TaskHub (showTonyJournal, the program nav) is the host's;
   its Firestore layer is core/fb.js. */
(function () {
var me = document.currentScript;
var html = `
<div id="tj-root">
<div id="tj-nav-header" style="background:var(--bg);border-bottom:1px solid var(--border);flex-shrink:0;">
  <div id="tj-nav-inner" style="max-width:2000px;margin:0 auto;padding:calc(env(safe-area-inset-top,0px) + 10px) clamp(12px,3vw,24px) 10px;display:flex;flex-direction:column;gap:6px;min-width:0;width:100%;">
    <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;min-height:30px;">
      <div id="tj-nav-btns" style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
      </div>
    </div>
    <div id="tj-nav-row2" style="display:none;align-items:center;justify-content:flex-end;gap:6px;">
    </div>
  </div>
</div>
<div id="tj-body">
<div id="tj-sidebar-backdrop"></div>
<!-- SIDEBAR -->
<div id="tj-sidebar">
  <div id="tj-sidebar-header" style="justify-content:flex-end;align-items:center;">
  </div>
  <button id="tj-new-entry-btn">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
    New Entry
  </button>
  <div class="search-wrap">
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
    <input id="tj-search-box" type="text" placeholder="Search entries…" />
    <button type="button" class="search-clear" id="tj-search-clear" title="Clear search" aria-label="Clear search" data-noglow hidden><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
  </div>
  <div id="tj-entries-list"></div>
</div>

<!-- MAIN -->
<div id="tj-main">
  <!-- Mobile header: lives inside main so it doesn't affect root flex layout -->
  <div id="tj-mobile-header">
    <button id="tj-hamburger" style="background:transparent;border:none;cursor:pointer;padding:8px;color:var(--purple);flex-shrink:0;touch-action:manipulation;" aria-label="Open sidebar">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
    </button>
    <input id="tj-mobile-title" type="text" placeholder="Untitled entry…" style="flex:1;background:none;border:none;outline:none;font-family:var(--font);font-size:14px;font-weight:500;color:var(--text);min-width:0;padding:0 4px;" />
    <!-- The phone's sync word: top of the screen, beside the title (it was a
         small chip floating over the bottom bar). Same states as the desktop pill. -->
    <span id="tj-bb-saved" class="nb-msync" role="status" aria-live="polite"></span>
    <button id="tj-mobile-lock-btn" style="display:none;background:transparent;border:none;cursor:pointer;padding:6px 8px;flex-shrink:0;touch-action:manipulation;line-height:0;display:inline-flex;align-items:center;" aria-label="Lock entry"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg></button>
  </div>
  <div id="tj-toolbar" data-sb-strip>
    <button id="tj-fullscreen-btn" title="Toggle sidebar">
      <svg id="tj-fs-icon-show" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:none"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>
      <svg id="tj-fs-icon-hide" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="9" x2="9" y2="9" opacity="0.5"/><line x1="15" y1="12" x2="9" y2="12" opacity="0.5"/><line x1="15" y1="15" x2="9" y2="15" opacity="0.5"/></svg>
    </button>
    <div class="toolbar-sep"></div>
    <input id="tj-entry-title-input" type="text" placeholder="Untitled entry…" />
    <!-- The sync word sits in a fixed slot beside the title, so "Syncing…" /
         "Synced" / "Sync failed" never shift the controls on its right. -->
    <span id="tj-sync-pill" class="tj-sync-pill tj-sync-idle" role="status" aria-live="polite">
      <span class="tj-sync-dot"></span>
      <span id="tj-sync-text">Synced</span>
    </span>
    <div class="toolbar-sep"></div>
    <div class="mode-toggle-wrap">
      <span class="mode-toggle-label" id="tj-mode-label">VIEW</span>
      <label class="mode-toggle" title="Toggle Edit / View mode">
        <input type="checkbox" id="tj-btn-edit" data-native />
        <div class="toggle-track"></div>
        <div class="toggle-knob"></div>
      </label>
    </div>
    <div class="toolbar-sep"></div>
    <button class="tb-btn" id="tj-btn-export-pdf" style="color:var(--ac);">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
      Export PDF
    </button>
    <div class="toolbar-sep"></div>
    <button class="tb-btn lock-btn" id="tj-btn-lock" style="display:none;" aria-label="Lock this entry">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.75-1.4"/></svg>
    </button>
  </div>

  <div id="tj-content-area">
    <!-- A locked entry's editor stays behind this until Guardian unlocks it. -->
    <div id="tj-locked-pane" style="display:none;">
      <div class="tl-pane-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></div>
      <div class="tl-pane-title">Locked entry</div>
      <button class="tl-btn" type="button">Unlock</button>
    </div>

    <div id="tj-empty-state">
      <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
      <h2>No Entry Selected</h2>
      <p>Create a new entry to start brainstorming, or select one from the sidebar.</p>
      <span class="empty-hint">Click "New Entry" to get started</span>
    </div>

    <!-- PAGE -->
    <div id="tj-page-area">
      <div class="tj-drop-zone" id="tj-page-drop-zone"><div class="tj-drop-label"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>Drop files here</div></div>
      <div class="docx-toolbar" id="tj-page-toolbar">
        <!-- Block format -->
        <select class="pt-select docx-r1" id="tj-pt-block">
          <option value="p">Paragraph</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="pre">Code Block</option>
          <option value="blockquote">Quote</option>
        </select>
        <div class="pt-sep"></div>
        <!-- Inline formatting -->
        <!-- Font size -->
        <select class="pt-select docx-r1" id="tj-pt-fontsize" title="Font size" style="width:46px;padding:3px 2px;">
          <option value="">—</option>
          <option value="10">10</option>
          <option value="12">12</option>
          <option value="14">14</option>
          <option value="16">16</option>
          <option value="18">18</option>
          <option value="20">20</option>
          <option value="24">24</option>
          <option value="28">28</option>
          <option value="32">32</option>
          <option value="36">36</option>
          <option value="48">48</option>
          <option value="64">64</option>
        </select>
        <div class="pt-sep"></div>
        <button class="pt-btn docx-r1" id="tj-pt-bold" title="Bold (Ctrl+B)"><b>B</b></button>
        <button class="pt-btn docx-r1" id="tj-pt-italic" title="Italic (Ctrl+I)"><i>I</i></button>
        <button class="pt-btn docx-r1" id="tj-pt-underline" title="Underline (Ctrl+U)"><u>U</u></button>
        <button class="pt-btn docx-r2" id="tj-pt-strike" title="Strikethrough"><s>S</s></button>
        <button class="pt-btn docx-r2" id="tj-pt-code" title="Inline code">&lt;/&gt;</button>
        <div class="pt-sep"></div>
        <!-- Color -->
        <input type="color" class="docx-r1" id="tj-page-color-pick" data-native value="#ECECEE" title="Text color">
        <div class="pt-sep"></div>
        <!-- Lists -->
        <button class="pt-btn docx-r1" id="tj-pt-ul" title="Bullet list">&#8226;&#8212;</button>
        <button class="pt-btn docx-r1" id="tj-pt-ol" title="Numbered list">1.</button>
        <div class="pt-sep"></div>
        <!-- Alignment -->
        <button class="pt-btn docx-r2" id="tj-pt-alignL" title="Align left"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h10"/><path d="M4 18h13"/></svg></button>
        <button class="pt-btn docx-r2" id="tj-pt-alignC" title="Center"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M7 12h10"/><path d="M5 18h14"/></svg></button>
        <button class="pt-btn docx-r2" id="tj-pt-alignR" title="Align right"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M10 12h10"/><path d="M7 18h13"/></svg></button>
        <div class="pt-sep"></div>
        <!-- Insert -->
        <button class="pt-btn docx-r2" id="tj-pt-link" title="Insert link"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg></button>
        <button class="pt-btn docx-r2" id="tj-pt-hr" title="Divider">&#8213;</button>
        <button class="pt-btn docx-r2" id="tj-pt-table" title="Insert table">&#9783;</button>
        <button class="pt-btn" id="tj-pt-md" title="Render Markdown — convert raw Markdown into formatted text">Render Markdown</button>
        <button class="pt-btn docx-r1" id="tj-page-img-btn" title="Insert image / attach file">
          &#128247;
          <input type="file" id="tj-page-img-file" accept="*/*" multiple>
        </button>
        <div class="pt-sep"></div>
        <!-- Highlight colors -->
        <div class="pt-hl-wrap docx-r1" id="tj-pt-hl-wrap" title="Highlight text">
          <button class="pt-btn pt-hl-trigger" id="tj-pt-hl-trigger" title="Highlight">
            <span class="pt-hl-icon" id="tj-pt-hl-icon">&#9646;</span><span style="font-size:9px;margin-left:1px;">▾</span>
          </button>
          <div class="pt-hl-palette" id="tj-pt-hl-palette">
            <button class="pt-hl-swatch" data-color="#FFE066" style="background:#FFE066;" title="Yellow"></button>
            <button class="pt-hl-swatch" data-color="#A8F0B0" style="background:#A8F0B0;" title="Green"></button>
            <button class="pt-hl-swatch" data-color="#A8D8FF" style="background:#A8D8FF;" title="Blue"></button>
            <button class="pt-hl-swatch" data-color="#FFB3C6" style="background:#FFB3C6;" title="Pink"></button>
            <button class="pt-hl-swatch" data-color="#F9C784" style="background:#F9C784;" title="Orange"></button>
            <button class="pt-hl-swatch" data-color="#D4B0FF" style="background:#D4B0FF;" title="Purple"></button>
            <button class="pt-hl-swatch" data-color="none" style="background:transparent;border:1.5px solid var(--border);color:var(--red);font-size:11px;font-weight:700;" title="Remove highlight"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
          </div>
        </div>
        <div style="flex:1"></div>
        <!-- Clear -->
        <button class="pt-btn" id="tj-pt-clear" title="Clear all content" style="color:var(--red);">&#128465;</button>
      </div>
      <div id="tj-page-editor-wrap">
        <div id="tj-page-editor" contenteditable="false"></div>
      </div>
    </div>

    <!-- JOURNAL ENTRIES -->
    <div id="tj-je-area" style="display:none;flex-direction:column;flex:1;min-height:0;overflow:hidden;">
      <div class="tj-drop-zone" id="tj-je-drop-zone"><div class="tj-drop-label"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>Drop files here</div></div>
      <!-- Date strip: pills that scroll, with arrows + a jump menu once it overflows -->
      <div id="tj-je-tabs-bar">
        <button class="je-navbtn" id="tj-je-prev" title="Previous date" aria-label="Previous date"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>
        <div id="tj-je-strip"><div id="tj-je-tabs" data-sb-strip></div></div>
        <button class="je-navbtn" id="tj-je-next" title="Next date" aria-label="Next date"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button>
        <button id="tj-je-jump" title="Jump to a date"><span id="tj-je-jump-lbl">Dates</span><span class="je-jump-count" id="tj-je-jump-count"></span><span style="font-size:9px;opacity:.7;">&#9662;</span></button>
        <button id="tj-je-add-date" title="Add a new date entry">+ Date</button>
      </div>
      <div id="tj-je-menu"></div>
      <!-- Date editor toolbar — cloned from the Page template -->
      <div class="docx-toolbar" id="tj-je-toolbar">
        <!-- Block format -->
        <select class="pt-select docx-r1" id="tj-je-pt-block">
          <option value="p">Paragraph</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="pre">Code Block</option>
          <option value="blockquote">Quote</option>
        </select>
        <div class="pt-sep"></div>
        <!-- Inline formatting -->
        <!-- Font size -->
        <select class="pt-select docx-r1" id="tj-je-pt-fontsize" title="Font size" style="width:46px;padding:3px 2px;">
          <option value="">—</option>
          <option value="10">10</option>
          <option value="12">12</option>
          <option value="14">14</option>
          <option value="16">16</option>
          <option value="18">18</option>
          <option value="20">20</option>
          <option value="24">24</option>
          <option value="28">28</option>
          <option value="32">32</option>
          <option value="36">36</option>
          <option value="48">48</option>
          <option value="64">64</option>
        </select>
        <div class="pt-sep"></div>
        <button class="pt-btn docx-r1" id="tj-je-pt-bold" title="Bold (Ctrl+B)"><b>B</b></button>
        <button class="pt-btn docx-r1" id="tj-je-pt-italic" title="Italic (Ctrl+I)"><i>I</i></button>
        <button class="pt-btn docx-r1" id="tj-je-pt-underline" title="Underline (Ctrl+U)"><u>U</u></button>
        <button class="pt-btn docx-r2" id="tj-je-pt-strike" title="Strikethrough"><s>S</s></button>
        <button class="pt-btn docx-r2" id="tj-je-pt-code" title="Inline code">&lt;/&gt;</button>
        <div class="pt-sep"></div>
        <!-- Color -->
        <input type="color" class="docx-r1" id="tj-je-color-pick" value="#ECECEE" title="Text color">
        <div class="pt-sep"></div>
        <!-- Lists -->
        <button class="pt-btn docx-r1" id="tj-je-pt-ul" title="Bullet list">&#8226;&#8212;</button>
        <button class="pt-btn docx-r1" id="tj-je-pt-ol" title="Numbered list">1.</button>
        <div class="pt-sep"></div>
        <!-- Alignment -->
        <button class="pt-btn docx-r2" id="tj-je-pt-alignL" title="Align left"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h10"/><path d="M4 18h13"/></svg></button>
        <button class="pt-btn docx-r2" id="tj-je-pt-alignC" title="Center"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M7 12h10"/><path d="M5 18h14"/></svg></button>
        <button class="pt-btn docx-r2" id="tj-je-pt-alignR" title="Align right"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M10 12h10"/><path d="M7 18h13"/></svg></button>
        <div class="pt-sep"></div>
        <!-- Insert -->
        <button class="pt-btn docx-r2" id="tj-je-pt-link" title="Insert link"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg></button>
        <button class="pt-btn docx-r2" id="tj-je-pt-hr" title="Divider">&#8213;</button>
        <button class="pt-btn docx-r2" id="tj-je-pt-table" title="Insert table">&#9783;</button>
        <button class="pt-btn" id="tj-je-pt-md" title="Render Markdown — convert raw Markdown into formatted text">Render Markdown</button>
        <button class="pt-btn docx-r1" id="tj-je-img-btn" title="Insert image / attach file">
          &#128247;
          <input type="file" id="tj-je-img-file" accept="*/*" multiple>
        </button>
        <div class="pt-sep"></div>
        <!-- Highlight colors -->
        <div class="pt-hl-wrap docx-r1" id="tj-je-pt-hl-wrap" title="Highlight text">
          <button class="pt-btn pt-hl-trigger" id="tj-je-pt-hl-trigger" title="Highlight">
            <span class="pt-hl-icon" id="tj-je-pt-hl-icon">&#9646;</span><span style="font-size:9px;margin-left:1px;">▾</span>
          </button>
          <div class="pt-hl-palette" id="tj-je-pt-hl-palette">
            <button class="pt-hl-swatch" data-color="#FFE066" style="background:#FFE066;" title="Yellow"></button>
            <button class="pt-hl-swatch" data-color="#A8F0B0" style="background:#A8F0B0;" title="Green"></button>
            <button class="pt-hl-swatch" data-color="#A8D8FF" style="background:#A8D8FF;" title="Blue"></button>
            <button class="pt-hl-swatch" data-color="#FFB3C6" style="background:#FFB3C6;" title="Pink"></button>
            <button class="pt-hl-swatch" data-color="#F9C784" style="background:#F9C784;" title="Orange"></button>
            <button class="pt-hl-swatch" data-color="#D4B0FF" style="background:#D4B0FF;" title="Purple"></button>
            <button class="pt-hl-swatch" data-color="none" style="background:transparent;border:1.5px solid var(--border);color:var(--red);font-size:11px;font-weight:700;" title="Remove highlight"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
          </div>
        </div>
        <div style="flex:1"></div>
        <!-- Clear -->
        <button class="pt-btn" id="tj-je-pt-clear" title="Clear this date’s content" style="color:var(--red);">&#128465;</button>
      </div>
      <!-- Editor area -->
      <div id="tj-je-editor-wrap" style="flex:1;overflow-y:auto;overflow-x:hidden;padding:0;">
        <div id="tj-je-editor" contenteditable="false" style="min-height:100%;padding:20px clamp(12px,3vw,32px);outline:none;font-family:var(--font);font-size:14px;line-height:1.75;color:var(--text);"></div>
      </div>
      <!-- Empty state when no dates exist -->
      <div id="tj-je-empty" style="flex:1;display:none;align-items:center;justify-content:center;flex-direction:column;gap:12px;color:var(--text3);font-size:13px;text-align:center;padding:32px;">
        <div class="tj-empty-ico" style="line-height:0;"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/></svg></div>
        <div style="font-weight:700;color:var(--text2);">No dates yet</div>
        <div>Click <b style="color:var(--purple);">+ Date</b> to add your first journal entry date.</div>
      </div>
    </div>
  </div>
</div>

<!-- TEMPLATE MODAL -->
<div id="tj-template-modal">
  <div id="tj-template-panel">
    <div class="modal-header">
      <h2>Choose a Template</h2>
      <button class="modal-close" id="tj-close-modal" aria-label="Close"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
    </div>
    <p>Pick a format for this entry</p>
    <div class="template-grid">
      <div class="template-card" data-template="page">
        <div class="template-card-icon"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h8"/></svg></div>
        <h3>Page</h3>
        <p>Rich document: text, images, lists, tables, headings.</p>
      </div>
      <div class="template-card" data-template="journal-entries">
        <div class="template-card-icon"><svg class="tji" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/></svg></div>
        <h3>Journal Entries</h3>
        <p>Date-tabbed diary: each date is its own saved page.</p>
      </div>
    </div>
  </div>
</div>
</div><!-- end tj-body -->
<div id="tj-bottom-bar" style="display:none;">
  <button id="tj-bb-edit" style="flex:1;background:transparent;color:var(--text2);border:1px solid var(--border2);border-radius:5px;padding:7px 0;font-size:11px;font-weight:500;font-family:var(--font);text-transform:uppercase;letter-spacing:0.5px;cursor:pointer;touch-action:manipulation;">✏ Edit</button>
  <button id="tj-bb-new" style="flex:2;background:var(--purple);color:#1a1a1d;border:none;border-radius:5px;padding:7px 0;font-size:11px;font-weight:600;font-family:var(--font);text-transform:uppercase;letter-spacing:0.5px;cursor:pointer;touch-action:manipulation;">+ New</button>
</div>
</div>
`;
if (me && me.parentNode) me.insertAdjacentHTML('beforebegin', html);
else document.body.insertAdjacentHTML('beforeend', html);
})();

(function(){
'use strict';
const STORAGE_KEY = 'tony_journal_v3';
// ── The host's mount config (Notebook.mount; docs/Notebook/README.md) ──
// features: ourjournal / locks (both on unless a host turns them off).
// pinned:   [{ id, title, html }] pages kept first in the list, never trashed,
//           dragged or locked; created empty (updated 0, so the cloud copy wins)
//           when the store does not have them yet.
// onSave(entry) after the cloud confirms a save; onReady() after the first load.
const _tjCfg = (window.Notebook && window.Notebook.mounts && window.Notebook.mounts.tj) || {};
const _tjFeat = Object.assign({ ourjournal: true, locks: true }, _tjCfg.features || {});
const _tjPinned = Array.isArray(_tjCfg.pinned) ? _tjCfg.pinned : [];
function _tjIsPinned(id) { return _tjPinned.some(function (p) { return p.id === id; }); }
// For the host (e.g. in onReady): the entries as they stand, live and trashed.
_tjCfg.entries = function () { return state.entries; };
// folder: a host that files its pages in groups (StudyOS: one per Notes
// module) shows one group at a time. A page carries the folder it was made in
// (entry.folder); the list, its search and tags, the Trash and New Entry all
// work inside the folder on screen. null (the default) is every page, as
// before. Notebook.folder(key, id) switches it. Pinned pages show in every
// folder; OurJournal has none.
let _tjFolder = (_tjCfg.folder == null || _tjCfg.folder === '') ? null : String(_tjCfg.folder);
const _tjFolderActive = {};   // folder -> the page last open in it (this session)
function _tjInFolder(e) { return _tjFolder === null || _tjIsOJ() || !e || e.folder === _tjFolder || _tjIsPinned(e.id); }
// The first live page on screen, for when the open one goes away.
function _tjFirstLive() { return (state.entries.find(function (e) { return !e.trashed && _tjInFolder(e); }) || {}).id || null; }
// Make every pinned page exist, out of the trash, at the top in its given order.
function _tjPinFirst() {
  if (!_tjPinned.length || _tjIsOJ()) return;
  var head = [];
  _tjPinned.forEach(function (p) {
    var e = state.entries.find(function (x) { return x.id === p.id; });
    if (!e) e = { id: p.id, title: p.title || 'Untitled', template: 'page', created: 0, updated: 0, data: { html: p.html || '', attachments: [] }, rev: 0 };
    delete e.trashed; delete e.trashChangedAt;
    head.push(e);
  });
  state.entries = head.concat(state.entries.filter(function (x) { return head.indexOf(x) < 0; }));
}
const TJ_CANVAS_KEY = (id) => 'tj_canvas_' + id;
let state = { entries: [], activeId: null, deletedIds: [] };
// ── OurJournal (see the OJ engine) ───────────────────────────────────────────
// `state` is whichever collection is ON SCREEN — see the Brainstorm twin. With
// the OurJournal tab on it is the shared collection; Tony's own waits in
// _tjPersonal, and every persistence call routes by which one `state` is.
let _tjPersonal = null;
let _tjOJState  = null;
let _tjHidden   = false;
function _tjIsOJ() { return !!_tjOJState && state === _tjOJState; }
let saveTimer = null;
// ── Anti-regression state (see JGuard, Notebook/core/jguard.js) ──────────────
// _tjDomOwner: the entry id the editor DOM was last PAINTED for. The templates
//   share one set of nodes — a single #tj-page-editor serves every page entry —
//   so this is the only way saveCurrentEntry can tell "the
//   content on screen is this entry's" from "the content on screen belongs to
//   something else, or has not been painted yet".
// _tjUserEdited: set by autoSave(), which only ever runs off a real edit (input,
//   paste, toolbar command, undo). It is what distinguishes a user genuinely
//   clearing a page — which must be allowed to save — from a blank editor that was
//   never filled in, which must not.
let _tjDomOwner  = null;
let _tjUserEdited = false;
let tjSyncStatus = 'idle'; // idle | saving | saved | error

function _tjSetSync(status) {
  var pill = document.getElementById('tj-sync-pill');
  var txt  = document.getElementById('tj-sync-text');
  var bb   = document.getElementById('tj-bb-saved');
  // autoSave says Syncing on every keystroke. Saying it again changes nothing on
  // screen, but rebuilt the pill's markup each time, and every watcher of the
  // page (popups, TaskHub's backdrop check, the phone layout) then re-read it.
  if (status === 'syncing' && tjSyncStatus === 'syncing' && pill && pill.className === 'tj-sync-pill tj-sync-syncing') return;
  tjSyncStatus = status;
  if (!pill || !txt) return;
  // Everwell's pill (apphead.js): "Synced" fades after two seconds, "Sync
  // failed" stays. Offline, a success reads "Offline".
  var shown = status === 'synced' && navigator.onLine === false ? 'offline' : status;
  pill.className = 'tj-sync-pill tj-sync-' + shown;
  var labels = { syncing:'Syncing…', synced:'Synced', error:'Sync failed', offline:'Offline' };
  // Idle keeps the last word, so it fades out rather than changing first.
  if (labels[shown]) txt.textContent = labels[shown];
  // The phone header's copy: the same dot and word.
  if (bb) {
    var dot = { syncing:'#e0b874', synced:'#a4b986', error:'#d68a7c', offline:'#8d8d94' }[shown];
    clearTimeout(bb._t);
    if (dot) {
      bb.innerHTML = '<span class="tj-sync-dot" style="background:' + dot + '"></span><span>' + labels[shown] + '</span>';
      bb.style.color = shown === 'error' ? '#d68a7c' : '#adadb2';
      bb.style.opacity = '1'; bb.classList.add('on');
      if (shown === 'synced' || shown === 'offline') bb._t = setTimeout(() => { bb.style.opacity = '0'; bb.classList.remove('on'); }, 2000);
    }
    else { bb.style.opacity = '0'; bb.classList.remove('on'); }
  }
  // "Synced" fades to idle after two seconds. Any other state cancels that:
  // a save starting inside those two seconds used to be faded out mid-Syncing.
  if (status !== 'idle') clearTimeout(_tjSyncResetTimer);
  if (status === 'synced') _tjSyncResetTimer = setTimeout(() => _tjSetSync('idle'), 2000);
}
var _tjSyncResetTimer = null;

function loadState() {
  try { const r = localStorage.getItem(STORAGE_KEY); if (r) state = JSON.parse(r); } catch(e) {}
  if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
  // Restore canvas data from localStorage into whiteboard entries
  state.entries.forEach(entry => {
    if (entry.template === 'whiteboard') {
      const saved = localStorage.getItem(TJ_CANVAS_KEY(entry.id));
      if (saved && !entry.data.canvas) entry.data.canvas = saved;
    }
    // Migrate legacy localStorage locks to entry.lock (one-time)
    if (!entry.lock) {
      try {
        const legacyKey = 'tj_lock_' + entry.id;
        const legacyLock = JSON.parse(localStorage.getItem(legacyKey));
        if (legacyLock && legacyLock.hash) {
          entry.lock = { hash: legacyLock.hash, plain: legacyLock.plain || '' };
          localStorage.removeItem(legacyKey); // remove after migration
        }
      } catch(e) {}
    }
  });
}

// Write the local cache safely — mirror of _bjWriteCache. localStorage is ONLY a fast
// cache (Firebase is the real store); whiteboard canvases live under TJ_CANVAS_KEY(id)
// and are rehydrated by loadState, so omit them from the main blob to stay under the
// ~5MB quota, and swallow any QuotaExceededError so it can never break open/lock/sync.
function _tjOmitCanvas(k, v) {
  if (k === 'canvas' && typeof v === 'string' && v.length > 1024) return '';
  // Page images the cloud already holds are cached as their tj-fbimg://
  // placeholder rather than their bytes — loadActiveEntry rehydrates them on
  // paint, exactly as it does for an entry that arrived from Firebase. This is
  // most of the blob by size, and it is re-serialised on every autosave.
  if (k === 'html' && typeof v === 'string' && v.length > 8192 && v.indexOf('data-tjkey="') >= 0) return _tjSlimMemo(v);
  return v;
}
// The slimmed copy of each html, kept from one cache write to the next: an
// entry that did not change (every one but the page being typed in) is not
// scanned again. Holds only the strings of the latest write.
var _tjSlimPrev = new Map(), _tjSlimNext = null;
function _tjSlimMemo(v) {
  var o = _tjSlimPrev.get(v);
  if (o === undefined) o = _tjSlimHtml(v);
  if (_tjSlimNext) _tjSlimNext.set(v, o);
  return o;
}
// What the cache write would store, in characters, without building it: html
// dominates (as slimmed), the rest is small. The browser refuses a value past
// its ~5M-character localStorage quota, so a bigger blob was built (tens of MB
// with pasted pictures), refused, and thrown away on EVERY autosave. Past the
// quota it is now not built at all, which keeps the last good cache exactly as
// the refusal did.
var _TJ_CACHE_MAX = 5300000;
function _tjCacheChars() {
  var n = 0;
  (state.entries || []).forEach(function (e) {
    var d = e && e.data; if (!d) return;
    if (typeof d.html === 'string') n += d.html.length > 8192 && d.html.indexOf('data-tjkey="') >= 0 ? _tjSlimMemo(d.html).length : d.html.length;
    if (d.dates) Object.keys(d.dates).forEach(function (dk) { var h = d.dates[dk] && d.dates[dk].html; if (typeof h === 'string') n += h.length > 8192 && h.indexOf('data-tjkey="') >= 0 ? _tjSlimMemo(h).length : h.length; });
  });
  return n;
}
function _tjSlimHtml(h) {
  return h.replace(/<[^>]*\bdata-tjkey="([^"]+)"[^>]*>/g, function (tag, key) {
    return tag.replace(/\b(src|href)="(data:[^"]*)"/, function (all, attr, src) {
      // The key is assigned before upload starts. Keep the bytes until fb.js has
      // confirmed this exact image, or an interrupted first upload is unrecoverable.
      if (!window._fbCanSlimTonyPageImage || !window._fbCanSlimTonyPageImage(key, src)) return all;
      return attr + '="tj-fbimg://' + key + '"';
    });
  });
}
function _tjWriteCache() {
  if (_tjIsOJ()) { if (window.OJ) window.OJ.writeCache('tj'); return; }
  _tjSlimNext = new Map();
  try {
    if (_tjCacheChars() <= _TJ_CACHE_MAX) localStorage.setItem(STORAGE_KEY, JSON.stringify(state, _tjOmitCanvas));
  }
  catch (e) { /* quota exceeded / private mode: keep last good cache; Firebase holds the full data */ }
  finally { _tjSlimPrev = _tjSlimNext; _tjSlimNext = null; }
}

function saveState() {
  if (_tjIsOJ()) { if (window.OJ) window.OJ.touched('tj'); return; }
  // Save full state to localStorage (minus bulky canvases) — instant, best-effort
  _tjWriteCache();
  state.entries.forEach(entry => {
    if (entry.template === 'whiteboard' && entry.data && entry.data.canvas) {
      try { localStorage.setItem(TJ_CANVAS_KEY(entry.id), entry.data.canvas); } catch(e) {}
    }
  });
  // Show syncing immediately — even before debounce fires
  _tjSetSync('syncing');
  if (window._fbSaveTonyJournal) {
    // Capture activeId NOW — see BJ saveState. Prevents an entry-switch inside the
    // debounce window from redirecting the save to the wrong (newly-active) entry.
    // The state object too: OurJournal may be on screen by the time this runs.
    var _tjSid = state.activeId, _tjSt = state;
    window._fbSaveTonyJournal(() => ({ entries: _tjSt.entries, activeId: _tjSid }));
  }
}

// Persistence routers — see the Brainstorm twins.
function _tjFbSaveEntry(e) {
  if (_tjIsOJ()) { if (window.OJ) window.OJ.touched('tj'); return; }
  if (window._fbSaveTonyJournalEntry) window._fbSaveTonyJournalEntry(e, state.entries);
}
function _tjFbDelete(id) {
  if (_tjIsOJ()) { if (window.OJ) window.OJ.hardDelete('tj', id); return; }
  if (window._fbDeleteTonyJournalEntry) window._fbDeleteTonyJournalEntry(id);
}
function _tjFbFlush() {
  if (_tjIsOJ()) return window.OJ ? window.OJ.flush('tj') : undefined;
  if (window._fbFlushTonyJournal) return window._fbFlushTonyJournal();
}
function _tjFbOrder() {
  if (_tjIsOJ()) { if (window.OJ) window.OJ.touched('tj'); return; }
  if (window._fbSaveTonyJournalOrder) window._fbSaveTonyJournalOrder(state.entries);
}
function _tjWithPersonal(fn) {
  if (!_tjIsOJ() || !_tjPersonal) return fn();
  var shown = state, keep = _tjPersonal.activeId;
  state = _tjPersonal; state.activeId = null; _tjHidden = true;
  try { return fn(); }
  finally {
    _tjPersonal = state; _tjPersonal.activeId = keep;
    _tjHidden = false; state = shown;
  }
}

// Merge remote state into local.
// With the new per-entry field storage model, each entry arrives independently.
// No collision is possible between two users editing different entries.
// For the same entry: remote wins if it's newer (last-write-wins), EXCEPT for
// the exact textarea/field the user is currently typing in — that field is protected.
function _tjApplyRemote(remote) {
  if (!remote || !Array.isArray(remote.entries)) return;
  // This is always the personal journal's own document. With OurJournal on
  // screen, apply it to the personal collection waiting off-screen.
  if (_tjIsOJ() && !_tjHidden) return _tjWithPersonal(function() { _tjApplyRemote(remote); });

  var focused = document.activeElement;

  // "Is the user actively editing something here that must not be yanked away?"
  // Focus alone is not the right test: an EMPTY field holds no cursor position and
  // no in-progress text worth protecting, and treating it as protected is what kept
  // an entry that came back blank from ever healing — the moment you clicked into it
  // to see what had happened, the repair was vetoed and the blank stayed.
  function _tjBusy(el) {
    if (!el) return false;
    if (focused !== el && !(el.contains && el.contains(focused))) return false;
    return !(window.JGuard && window.JGuard.emptyHtml(el.value !== undefined ? el.value : el.innerHTML));
  }

  // Flush active entry DOM → state before merging so local updated timestamp is current.
  // Gated on DOM ownership for the same reason saveCurrentEntry is: if the editor was
  // not painted for this entry there is nothing here worth flushing, only the previous
  // entry's content or a blank field waiting to be mistaken for one.
  // An AUTHORITATIVE update is a forced (or server-sourced) read of the real
  // document, not this device's cached memory of it — see _fbResync* in the Firebase
  // module. In that mode the server decides every entry except ones this device has
  // edited and not yet uploaded, which is what makes re-opening a journal after days
  // away show the current state instead of the copy this device fell asleep holding.
  var _auth = !!(remote && remote._authoritative);

  var activeEntry = getActive();
  if (activeEntry && _tjDomOwner === activeEntry.id) {
    // Capture ONLY the focused field — see _bjApplyRemote. Prevents opening an
    // entry on a phone from overwriting its title with the empty desktop input.
    var _fa = document.activeElement;
    var _titleEl = document.getElementById('tj-entry-title-input');
    if (_titleEl && _fa === _titleEl) activeEntry.title = _titleEl.value;
    if (activeEntry.template === 'page') {
      var _pe = document.getElementById('tj-page-editor');
      if (_pe && (_fa === _pe || _pe.contains(_fa))) activeEntry.data.html = _pe.innerHTML;
    } else if (activeEntry.template === 'journal-entries') {
      // Only flush when the user is actually editing (something focused) — on a
      // bare open, focus is body/null, so we must not snapshot empty fields.
      if (_fa && _fa !== document.body && window._jeSaveActiveDate) window._jeSaveActiveDate(activeEntry);
    }
    activeEntry.updated = activeEntry.updated || Date.now();
  }

  // Build lookup of local entries by id
  var localById = {};
  state.entries.forEach(function(e) { localById[e.id] = e; });

  // Upsert each remote entry into local state
  var remoteById = {};
  var _deletedSet = new Set(state.deletedIds || []);
  // Authoritative trash/recover state per entry, resolved independently of the
  // content-merge `updated` guard below. Delete (trash) and recover (restore)
  // are explicit user actions that must sync LIVE to every device; the content
  // guard can otherwise let a stale local copy keep a remotely-trashed entry
  // visible (or hide a remotely-restored one) under clock skew or a concurrent
  // edit. Applied after the loop so it wins no matter which merge branch ran.
  var _winnerTrashed = {};
  remote.entries.forEach(function(remoteEntry) {
    remoteById[remoteEntry.id] = true;
    if (_deletedSet.has(remoteEntry.id)) return;
    var local = localById[remoteEntry.id];
    var remoteUpdated = remoteEntry.updated || 0;
    var localUpdated  = local ? (local.updated || 0) : 0;

    if (local) {
      // Resolve trash vs recover by an explicit trash-action clock (trashChangedAt)
      // that ONLY changes on delete/restore — never on content edits. This makes a
      // delete or recover authoritative and immune to the content `updated` guard,
      // to cross-device clock skew, and to a later content edit on a device that
      // missed the action (which would otherwise resurrect a deleted entry).
      var _rT = remoteEntry.trashed || 0;
      var _lT = local.trashed || 0;
      if (_rT !== _lT) {
        var _rC = remoteEntry.trashChangedAt || 0;
        var _lC = local.trashChangedAt || 0;
        var _rHas = _rC || _rT;   // remote has a trash-action signal (legacy: trashed w/o meta)
        var _lHas = _lC || _lT;
        var _win;
        if (_rHas && _lHas)  _win = ((_rC || _rT) >= (_lC || _lT)) ? { t:_rT, c:_rC||_rT } : { t:_lT, c:_lC||_lT };
        else if (_rHas)      _win = { t:_rT, c:_rC||_rT };   // only remote acted → it wins
        else if (_lHas)      _win = { t:_lT, c:_lC||_lT };   // only local acted → keep local
        else                 _win = (remoteUpdated >= localUpdated) ? { t:_rT, c:0 } : { t:_lT, c:0 };
        _winnerTrashed[remoteEntry.id] = _win;
      }
    }

    if (!local) {
      // Brand new entry from other device — add it
      if (remoteEntry.template === 'whiteboard') {
        var lc = localStorage.getItem(TJ_CANVAS_KEY(remoteEntry.id));
        localById[remoteEntry.id] = { ...remoteEntry, data: { ...remoteEntry.data, canvas: lc || remoteEntry.data && remoteEntry.data.canvas || '' } };
      } else {
        localById[remoteEntry.id] = remoteEntry;
      }
      return;
    }

    // ── Which copy of this entry wins? Resolved in this order, and the order is
    // the whole point:
    //
    //  1. AN UNSYNCED LOCAL EDIT always wins. `_dirty` marks an entry this device
    //     has changed but not yet managed to upload; it is about to be written, and
    //     nothing arriving now may erase it.
    //  2. AN AUTHORITATIVE SNAPSHOT otherwise wins outright. This is what stops a
    //     device that has been away for a week from insisting on its own copy.
    //  3. REVISION. `rev` counts committed content changes, so it orders two copies
    //     WITHOUT consulting a clock. Device clocks disagree by minutes, and a phone
    //     whose clock ran fast used to win every conflict on nothing but that.
    //  4. `updated`, the legacy fallback for entries written before `rev` existed.
    //  5. And regardless of all of it: an EMPTY local copy never beats a remote one
    //     that still has content. Emptiness is not an edit worth defending, and
    //     without this a session that once stamped a timestamp from a blank editor
    //     would reject the real content forever, then publish its blank over it.
    //     The reverse — remote blank, local full — is deliberately left alone: that
    //     is what this device's pending write is about to correct.
    var _rRev = remoteEntry.rev || 0, _lRev = local.rev || 0;
    var _localEmpty = !!(window.JGuard && window.JGuard.emptyEntry(local) && !window.JGuard.emptyEntry(remoteEntry));
    var _remoteWins;
    if (local._dirty)         _remoteWins = false;
    else if (_auth)           _remoteWins = true;
    else if (_rRev !== _lRev) _remoteWins = _rRev > _lRev;
    else                      _remoteWins = remoteUpdated > localUpdated;
    if (!_remoteWins) {
      if (!_localEmpty) return;
      console.warn('[JGuard] tj entry ' + remoteEntry.id + ' is empty locally but has content on the server — taking the server copy');
    }
    // Remote is about to replace local content. If it is SMALLER, keep the local
    // version in the rolling backup first — that is the last line of defence if a
    // wipe still reaches the cloud from some other device.
    if (window.JGuard) window.JGuard.backup('tj', local, remoteEntry.data);

    if (remoteEntry.template === 'whiteboard') {
      // A whiteboard entry carries only its fingerprint now; the board itself
      // lives in its own document with its own sync. Keep any legacy canvas the
      // remote copy has had stripped from it.
      var lc2 = local.data && local.data.canvas ? local.data.canvas : localStorage.getItem(TJ_CANVAS_KEY(local.id)) || '';
      localById[remoteEntry.id] = { ...remoteEntry, data: { ...remoteEntry.data, canvas: lc2 } };
      return;
    }

    if (local.id !== state.activeId) {
      // Inactive entry — remote wins outright, no typing to protect
      localById[remoteEntry.id] = remoteEntry;
      return;
    }

    // ── Active entry, remote is newer: apply per-field, skip focused element ──
    if (remoteEntry.template === 'page') {
      var pageEd = document.getElementById('tj-page-editor');
      var userInEditor = _tjBusy(pageEd);
      if (!userInEditor) {
        // Apply remote HTML, rehydrate images if needed
        localById[remoteEntry.id] = remoteEntry;
        var remoteHtml = remoteEntry.data && remoteEntry.data.html || '';
        if (pageEd) {
          if (remoteHtml.includes('tj-fbimg://') && window._fbRehydrateTonyPageImages) {
            window._fbRehydrateTonyPageImages(remoteHtml).then(function(rehydrated) {
              if (pageEd) { pageEd.innerHTML = rehydrated; if (window._docxUnnestHeadings) window._docxUnnestHeadings(pageEd); }
              var ae = getActive(); if (ae) { ae.data.html = rehydrated; }
              if (pageEd && typeof _pgBindImgWrap !== 'undefined') pageEd.querySelectorAll('.pg-img-wrap').forEach(_pgBindImgWrap);
            });
          } else {
            pageEd.innerHTML = remoteHtml; if (window._docxUnnestHeadings) window._docxUnnestHeadings(pageEd);
            if (typeof _pgBindImgWrap !== 'undefined') pageEd.querySelectorAll('.pg-img-wrap').forEach(_pgBindImgWrap);
          }
        }
      }
      // else: user is typing in page editor, skip to avoid disrupting cursor
    } else if (remoteEntry.template === 'journal-entries') {
      var jeEdR = document.getElementById('tj-je-editor');
      var userInJE = _tjBusy(jeEdR);
      // Always update localById with the remote entry so state stays in sync.
      // If user is currently typing in the editor, preserve ONLY the active date's
      // current editor content — all other dates come from remote (last-write-wins).
      if (userInJE) {
        // Flush current editor into local state first
        if (window._jeSaveActiveDate) {
          var localForJE = localById[remoteEntry.id] || local;
          if (localForJE) window._jeSaveActiveDate(localForJE);
        }
        var localForJE2 = localById[remoteEntry.id] || local;
        var currentActiveKey = localForJE2 && localForJE2.data && localForJE2.data.activeDateKey;
        var currentDateContent = (localForJE2 && localForJE2.data && localForJE2.data.dates && currentActiveKey)
          ? localForJE2.data.dates[currentActiveKey]
          : null;
        // Accept remote entry wholesale, then restore the date the user is editing
        var mergedForUser = remoteEntry;
        if (currentDateContent && currentActiveKey && remoteEntry.data && remoteEntry.data.dates) {
          var mergedDatesForUser = Object.assign({}, remoteEntry.data.dates);
          mergedDatesForUser[currentActiveKey] = currentDateContent;
          mergedForUser = Object.assign({}, remoteEntry, {
            data: Object.assign({}, remoteEntry.data, {
              dates: mergedDatesForUser,
              activeDateKey: currentActiveKey
            })
          });
        }
        localById[remoteEntry.id] = mergedForUser;
      } else {
        // Not editing — accept remote wholesale
        localById[remoteEntry.id] = remoteEntry;
      }
      // Refresh UI if this is the active entry
      if (remoteEntry.id === state.activeId) {
        // Commit to state.entries NOW so getActive() returns the merged entry
        state.entries = state.entries.map(function(e) {
          return e.id === remoteEntry.id ? localById[remoteEntry.id] : e;
        });
        var aeJE = getActive();
        if (aeJE && window._jeRenderTabs) {
          window._jeRenderTabs(aeJE, userInJE /* preserveEditorDOM when user is typing */);
        }
      }
    } else {
      localById[remoteEntry.id] = remoteEntry;
    }
    // The title box too (the Brainstorm twin does it per template). Left stale,
    // the next save read the old title out of it and wrote it back over the
    // newer one (Everwell's Rename, 2026-10-20). While Tony types in it, his
    // title stays.
    var _tiR = document.getElementById('tj-entry-title-input'), _mR = localById[remoteEntry.id];
    if (_tiR && _mR && _mR !== local && _tjDomOwner === remoteEntry.id) {
      if (focused === _tiR) _mR.title = _tiR.value;
      else _tiR.value = _mR.title || '';
    }
  });

  // Apply the authoritative trash/recover winner to the merged entries so a
  // delete or recover on any device reflects live here, regardless of which
  // content-merge branch ran or how the content `updated` timestamps compared.
  // (Without this the `remoteUpdated <= localUpdated` guard above silently drops
  // a remote delete whenever this device's copy has a newer content timestamp.)
  Object.keys(_winnerTrashed).forEach(function(id) {
    var m = localById[id];
    if (!m) return;
    var w = _winnerTrashed[id];
    if (w.t) m.trashed = w.t; else if (m.trashed) delete m.trashed;
    if (w.c) m.trashChangedAt = w.c;   // converge the trash-action clock across devices
  });

  // Remove entries deleted on another device.
  // _allPresentIds from snapshot is the authoritative e_* key list. Absent + _fbPushed = remote delete.
  var remotePresentIds = new Set(remote.entries.map(function(e) { return e.id; }));
  var authorizedPresentIds = remote._allPresentIds
    ? new Set(remote._allPresentIds)
    : remotePresentIds;
  var ownDeletedSet = new Set(state.deletedIds || []);
  var canPrune = !!remote._fbHasData;
  // In AUTHORITATIVE mode the server's key list is the truth: an entry missing from
  // it was deleted somewhere else, whether or not this device ever got round to
  // marking it _fbPushed. That missing mark is exactly why entries deleted days ago
  // kept reappearing on a phone. Gated on the server actually having entries, so a
  // read of an empty/not-yet-written document can never wipe a populated device.
  var _authPrune = _auth && authorizedPresentIds.size > 0;
  var _prunedRemotely = [];
  state.entries = state.entries.filter(function(e) {
    if (ownDeletedSet.has(e.id)) return false;
    if (authorizedPresentIds.has(e.id)) return true;
    // Unsynced local work is protected from a remote view's key list ONLY while the
    // server has never seen this entry — i.e. it was created here and has not been
    // uploaded yet. An entry the server DID have and no longer does was deleted on
    // another device; that deletion wins, or a stalled upload here would resurrect it
    // and we are back to "entries I deleted days ago keep coming back".
    if (e._dirty && !e._fbPushed) return true;
    if (_authPrune) { _prunedRemotely.push(e.id); return false; }
    if (canPrune && e._fbPushed) { _prunedRemotely.push(e.id); return false; }  // was in Firebase, now gone = remote delete
    return true;
  });
  // Remember remote hard-deletes as our own, so a late in-flight write from any
  // device can never resurrect the entry here, and drop its lock state with it.
  _tjForgetDeleted(_prunedRemotely);

  // Rebuild state.entries: if remote has _order, use it; else preserve local order + append new
  var existingIds = new Set(state.entries.map(function(e) { return e.id; }));
  var allEntries = state.entries.map(function(e) { return localById[e.id] || e; });
  var newEntries = [];
  Object.keys(remoteById).forEach(function(id) {
    if (!existingIds.has(id) && localById[id] && !ownDeletedSet.has(id)) newEntries.push(localById[id]);
  });
  newEntries.sort(function(a,b){ return (b.created||0)-(a.created||0); });
  allEntries = newEntries.concat(allEntries);

  // If remote sent _order, reorder to match it (remote order wins for cross-device reorder sync)
  if (remote._order && Array.isArray(remote._order) && remote._order.length > 0) {
    var orderMap = {}; remote._order.forEach(function(id, i) { orderMap[id] = i; });
    allEntries.sort(function(a, b) {
      var ia = orderMap[a.id] != null ? orderMap[a.id] : 9999;
      var ib = orderMap[b.id] != null ? orderMap[b.id] : 9999;
      return ia !== ib ? ia - ib : (b.created||0)-(a.created||0);
    });
  }
  state.entries = allEntries;

  // If the active entry was deleted OR trashed on another device, switch to first available
  var _activeGone = state.activeId && !state.entries.find(function(e) { return e.id === state.activeId; });
  var _activeTrashed = state.activeId && (state.entries.find(function(e){ return e.id === state.activeId; }) || {}).trashed;
  var _tjActiveAway = _tjFolder !== null && !_tjHidden && !_tjIsOJ() && (!state.activeId || !_tjInFolder(getActive()));
  if (_activeGone || _activeTrashed || (_tjActiveAway && _tjFirstLive())) {
    state.activeId = _tjFirstLive();
    loadActiveEntry();
  }

  // Mark all entries present in remote as confirmed synced
  state.entries.forEach(function(e) { if (remotePresentIds.has(e.id)) e._fbPushed = true; });

  // Anything still marked dirty after an authoritative reconcile has local work the
  // server has not got. The debounced save only ever writes the ACTIVE entry, so a
  // failed or interrupted upload of some other entry would otherwise sit unsynced
  // forever. Push them now — this is the "everything ends up saved" half of the
  // resync, and it is a no-op in the normal case where nothing is dirty.
  if (_auth) {
    state.entries.forEach(function(e) {
      if (!e._dirty || e.id === state.activeId) return;
      _tjFbSaveEntry(e);
    });
  }

  // NEVER override local activeId — each device stays on its own entry
  _tjWriteCache();
  renderSidebar();
  // Re-run lock check in case remote updated lock status on current entry
  if (window._tjLockCheck && !_tjHidden) window._tjLockCheck();
  // An entry made with an old template (from a device that had not updated
  // yet) becomes a page here too.
  _tjConvertAll();
}

// The host's onSave: called with the entry the cloud just confirmed.
if (typeof _tjCfg.onSave === 'function') window.addEventListener('fb-tj-saved', function(ev) {
  var _sid = ev && ev.detail && ev.detail.id;
  var e = _sid && state.entries.find(function(x){ return x.id === _sid; });
  if (e) { try { _tjCfg.onSave(e); } catch (err) { console.warn('[Notebook] onSave failed:', err); } }
});
// Listen for Firebase sync events
window.addEventListener('fb-tj-saved', function(ev) {
  _tjSetSync('synced');
  // Confirmed in the cloud: record that it has been pushed and drop the unsynced
  // mark. Keyed by the id the event names, because the save that just landed is not
  // always for the entry that is active NOW.
  _tjWithPersonal(function() {
    var _sid = ev && ev.detail && ev.detail.id;
    var ae = _sid ? state.entries.find(function(x){ return x.id === _sid; }) : getActive();
    if (ae) { ae._fbPushed = true; delete ae._dirty; _tjWriteCache(); }
  });
});
window.addEventListener('fb-tj-synced', function() { _tjSetSync('synced'); });
window.addEventListener('fb-tj-error', function() { _tjSetSync('error'); });
window.addEventListener('fb-tj-prompt-saved', function() { _tjSetSync('synced'); });
window._tjSetSync = _tjSetSync;   // exposed so the AI-prompt save can drive the sync pill
window.addEventListener('fb-tj-remote-update', function(e) { _tjApplyRemote(e.detail); });

// Initial Firebase load when FB ready
function _tjInitFirebase() {
  // MIGRATION — only for a genuinely legacy document: one `entries` array and no
  // e_* fields. The old test asked whether any key of the LOADER'S RETURN VALUE
  // started with "e_", but that value is { entries, activeId } — it never has such a
  // key, so the answer was always "legacy" and the migration ran on EVERY page load,
  // on every device. It wrote with a bare setDoc (a whole-document replace), so each
  // launch deleted _order and activeId and republished every entry from whatever
  // that device had just read. When the read had fallen back to the IndexedDB cache
  // — routine on a phone waking up on a slow connection — a week-old local copy was
  // published over the live document, restoring entries deleted elsewhere and
  // reverting page content. The loader now says so itself.
  if (window._fbLoadTonyJournal) {
    window._fbLoadTonyJournal().then(function (remote) {
      if (!remote || !remote._legacy) return;
      if (Array.isArray(remote.entries) && remote.entries.length > 0 && window._fbMigrateTonyJournalIfNeeded) {
        window._fbMigrateTonyJournalIfNeeded(remote.entries);
      }
    });
  }
  // The merge comes from the authoritative resync — a forced SERVER read applied as
  // the truth — so a cold launch shows the current document instead of this device's
  // cached memory of it. Safe to call repeatedly; that is the point.
  if (window._fbResyncTonyJournal) {
    var _rs = window._fbResyncTonyJournal();
    if (typeof _tjCfg.onReady === 'function' && !_tjCfg._readyFired && _rs && _rs.then) _rs.then(function () {
      if (_tjCfg._readyFired) return;
      _tjCfg._readyFired = true;
      try { _tjCfg.onReady(); } catch (err) { console.warn('[Notebook] onReady failed:', err); }
    });
  }
}
// Re-run on EVERY fb-ready, not just the first. The connection is torn down whenever
// the tab is hidden or the phone suspends the app, and re-established on the way
// back; before this, that reconnect re-attached the listeners but never re-read the
// document, so a device returning after days sat on its cache until something
// happened to change server-side.
if (window._fbReady) _tjInitFirebase();
window.addEventListener('fb-ready', _tjInitFirebase);

function getActive() { return state.entries.find(e => e.id === state.activeId) || null; }

function createEntry(template) {
  const id = 'e_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  // Page is the one template (2026-11-17); Journal Entries stays until Tony retires it.
  if (template !== 'journal-entries') template = 'page';
  const entry = { id, title: '', template: template, created: Date.now(), updated: Date.now(), data: {} };
  if (template === 'page') entry.data = { html: '', attachments: [] };
  if (template === 'journal-entries') entry.data = { dates: {}, activeDateKey: '', dateOrder: [] };
  // Unsynced until the cloud confirms it — without this an authoritative resync
  // arriving in the next second would prune an entry the server has never seen.
  entry._dirty = true;
  // A shared entry records who made it (Tony, from here) and opens its live document.
  if (_tjIsOJ() && window.OJ) window.OJ.created('tj', entry);
  // Made in the folder on screen (OurJournal has none).
  else if (_tjFolder !== null) entry.folder = _tjFolder;
  state.entries.unshift(entry);
  state.activeId = id;
  saveState(); renderSidebar(); loadActiveEntry();
}

// ── TRASH SYSTEM: delete = move to Trash (30 days), synced via entry.trashed ──
const TJ_TRASH_TTL = 30 * 24 * 60 * 60 * 1000;
function deleteEntry(id) {
  const entry = state.entries.find(e => e.id === id);
  if (!entry || _tjIsPinned(id)) return;
  var _bjDelTs = Date.now();
  entry.trashed = _bjDelTs;
  entry.trashChangedAt = _bjDelTs;   // trash-action clock (drives cross-device delete sync)
  entry.updated = _bjDelTs;
  if (state.activeId === id) state.activeId = _tjFirstLive();
  saveState(); renderSidebar(); loadActiveEntry();
  // Push the trashed entry itself (it isn't the active one, so the debounced save skips it)
  _tjFbSaveEntry(entry);
}
// Tombstone one or more ids that are gone for good — locally purged here, or
// purged on another device and pruned by the remote merge. Recording them in
// deletedIds is what stops a late in-flight write from any device resurrecting
// the entry, and clearing the per-entry lock/unlock keys stops a deleted-but-
// locked document from leaving a lock overlay that can never be satisfied.
function _tjForgetDeleted(ids) {
  if (!ids || !ids.length) return;
  if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
  ids.forEach(function(id) {
    if (!state.deletedIds.includes(id)) state.deletedIds.push(id);
    if (window._tjLockForget) window._tjLockForget(id);
    try { localStorage.removeItem(TJ_CANVAS_KEY(id)); } catch (e) {}
  });
  // Keep the tombstone list from growing without bound across years of use.
  if (state.deletedIds.length > 500) state.deletedIds = state.deletedIds.slice(-500);
}
// Permanent delete — used by the Trash UI and the 30-day auto-purge
function hardDeleteEntry(id) {
  if (_tjIsPinned(id)) return;
  _tjForgetDeleted([id]);
  _tjFbDelete(id);
  state.entries = state.entries.filter(e => e.id !== id);
  if (state.activeId === id) state.activeId = _tjFirstLive();
  saveState(); renderSidebar(); loadActiveEntry();
}
/* The MyJournal twin of the Brainstorm Journal purge guard — same bug, same
 * reasoning, and it must stay in step with it. See the long comment on the BJ
 * side: a boot-time purge decides a PERMANENT, cross-device delete from this
 * device's localStorage, which on a cold start can hold a `trashed` stamp that
 * another device has already reverted. _tjWhenServerSeen defers the write but
 * not the decision, so the delete fires as soon as the connection opens.
 *
 * Waits for an authoritative server read, then re-reads its own decision from
 * the reconciled state. */
let _tjPurgeDone = false, _tjPurgeScheduled = false;
function purgeExpiredTrash(opts) {
  if (!opts || !opts.authoritative) { _tjSchedulePurge(); return; }
  // Purges the personal journal only (OurJournal's trash is the OJ engine's).
  if (_tjIsOJ() && !_tjHidden) return _tjWithPersonal(function() { purgeExpiredTrash(opts); });
  if (_tjPurgeDone) return;
  _tjPurgeDone = true;
  const cutoff = Date.now() - TJ_TRASH_TTL;
  const doomed = state.entries.filter(e => e.trashed && e.trashed < cutoff).map(e => e.id);
  if (!doomed.length) return;
  console.warn('[TJ] purging ' + doomed.length + ' entr' + (doomed.length === 1 ? 'y' : 'ies') +
               ' past the ' + (TJ_TRASH_TTL / 86400000) + '-day trash limit');
  doomed.forEach(hardDeleteEntry);
}
/* Gated on an AUTHORITATIVE remote update, not fb-tj-synced — that event also
 * fires for cache-sourced snapshots, and purging off the cache is the very bug
 * being fixed. See the BJ twin. */
function _tjSchedulePurge() {
  if (_tjPurgeDone || _tjPurgeScheduled) return;
  _tjPurgeScheduled = true;
  window.addEventListener('fb-tj-remote-update', function _once(ev) {
    if (!ev || !ev.detail || !ev.detail._authoritative) return;   // cached view — keep waiting
    window.removeEventListener('fb-tj-remote-update', _once);
    setTimeout(() => purgeExpiredTrash({ authoritative: true }), 0);
  });
}
window._tjTrashAPI = {
  list: () => state.entries.filter(e => e.trashed && _tjInFolder(e)).sort((a,b) => (b.trashed||0)-(a.trashed||0)),
  restore: (ids) => {
    (ids||[]).forEach(id => {
      const e = state.entries.find(x => x.id === id);
      if (e) { var _rTs = Date.now(); delete e.trashed; e.trashChangedAt = _rTs; e.updated = _rTs; _tjFbSaveEntry(e); }
    });
    saveState(); renderSidebar();
  },
  purge: (ids) => { (ids||[]).forEach(hardDeleteEntry); },
  ttlDays: 30
};

// ── Per-page margins (Batch 10 #3): stored on the active entry, synced to
// Firebase with it, so dragging a margin affects only that document. Both sheet
// templates — Page and Journal Entries — carry their own margins. ──
const _TJ_SHEET_TEMPLATES = ['page', 'journal-entries'];
// A dragged margin waits here, not on the entry, until saveCurrentEntry commits
// it like any edit (updated, rev, dirty, cloud). Written straight onto the entry
// it made the save's no-op guard see nothing new, and the pill sat at Syncing.
// Both hooks deal in COPIES: the ruler edits what Get returns in place, and
// handing it the entry's own object changed the entry before the save looked.
let _tjPendingMargins = null;   // { id, m }
window._tjGetPageMargins = function() {
  const e = state.entries.find(x => x.id === state.activeId);
  if (!e || !_TJ_SHEET_TEMPLATES.includes(e.template)) return null;
  if (_tjPendingMargins && _tjPendingMargins.id === e.id) return Object.assign({}, _tjPendingMargins.m);
  if (e.data && e.data.margins && typeof e.data.margins.ml === 'number') return Object.assign({}, e.data.margins);
  return null;
};
window._tjSetPageMargins = function(m) {
  const e = state.entries.find(x => x.id === state.activeId);
  if (e && _TJ_SHEET_TEMPLATES.includes(e.template)) { _tjPendingMargins = { id: e.id, m: Object.assign({}, m) }; autoSave(); }
};

// ── UNIFIED SEARCH: title + full content ──
function _tjEntryText(e) {
  const d = e.data || {};
  const parts = [e.title || ''];
  if (d.html) parts.push(String(d.html).replace(/<[^>]*>/g, ' '));
  if (d.dates) Object.values(d.dates).forEach(dd => { if (dd && dd.html) parts.push(String(dd.html).replace(/<[^>]*>/g, ' ')); });
  if (d.nodes) d.nodes.forEach(n => parts.push(n.label || ''));
  return parts.join(' ').toLowerCase();
}
function _tjHlTitle(text, q) {
  const esc = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  if (!q) return esc(text);
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return esc(text);
  return esc(text.slice(0,i)) + '<mark class="docx-hl">' + esc(text.slice(i, i+q.length)) + '</mark>' + esc(text.slice(i+q.length));
}
function _tjRenderTrashBtn() {
  let btn = document.getElementById('tj-trash-btn');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'tj-trash-btn';
    btn.className = 'docx-trash-btn';
    btn.onclick = () => { if (window._docxOpenTrash) window._docxOpenTrash('tj'); };
    const sidebar = document.getElementById('tj-sidebar');
    if (sidebar) sidebar.appendChild(btn);
  }
  const n = state.entries.filter(e => e.trashed && _tjInFolder(e)).length;
  btn.innerHTML = window.TNI.trash + '<span>Trash</span>' + (n ? ' <span class="docx-trash-count">' + n + '</span>' : '');
}

function renderSidebar() {
  if (_tjHidden) return;
  // A redraw never lands under a row that is being dragged.
  if (window.A1Drag && window.A1Drag.active) { window.A1Drag.later(renderSidebar); return; }
  _tjPinFirst();
  const list = document.getElementById('tj-entries-list');
  const search = document.getElementById('tj-search-box').value.toLowerCase().trim();
  const live = state.entries.filter(e => !e.trashed && _tjInFolder(e));
  const entries = live.filter(e => {
    // Locked entries: search the title only (never their hidden content)
    const isLocked = window._tjGetLock && window._tjGetLock(e.id) && !(window._tjIsUnlocked && window._tjIsUnlocked(e.id));
    const hay = isLocked ? (e.title||'').toLowerCase() : _tjEntryText(e);
    return !search || hay.includes(search);
  });
  list.innerHTML = '';
  if (entries.length === 0) {
    list.innerHTML = `<div class="list-empty">${search ? 'No entries match your search.' : (_tjIsOJ() ? 'Nothing shared yet.<br>Anything created here is visible to Tony and Veda.' : 'No entries yet.<br>Click "New Entry" to begin.')}</div>`;
  }
  // Reordering is MAGI's drag (dragsort.js, theme overhaul phase 2): a mouse
  // takes the row anywhere, a finger only by its grip, and the grip's arrow
  // keys move it one place. Off while a search is narrowing the
  // list, because a move between two filtered rows has no clear meaning.
  const isDraggable = !search;

  entries.forEach(entry => {
    const div = document.createElement('div');
    div.className = 'entry-item' + (entry.id === state.activeId ? ' active' : '');
    div.dataset.entryId = entry.id;
    div.dataset.dkey = entry.id;
    const tmap = { whiteboard: 'BOARD', mindmap: 'MAP', page: 'PAGE', 'journal-entries': 'JOURNAL' };
    // A pinned page the store has not saved yet has no date (updated 0).
    const date = entry.updated ? new Date(entry.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
    const titleClass = entry.title ? '' : ' untitled';
    div.innerHTML = `
      <div class="entry-item-title${titleClass}">${_tjHlTitle(entry.title || 'Untitled', search)}</div>
      <div class="entry-item-meta">
        <span class="template-badge">${tmap[entry.template]||'NOTE'}</span>
        <span>${date}</span>
        ${_tjIsOJ() && entry.creator && window.OJ ? `<span class="oj-by oj-by-${entry.creator}" title="Created by ${window.OJ.name(entry.creator)}">${window.OJ.name(entry.creator)}</span>` : ''}
      </div>
      <button class="entry-delete" data-id="${entry.id}" title="Move to Trash">${window.TNI.x}</button>
    `;
    if (_tjIsPinned(entry.id)) { div.classList.add('nb-pinned'); div.querySelector('.entry-delete').style.setProperty('display', 'none', 'important'); 
      // A pin where the x would be: this page stays first and is never trashed.
      div.insertAdjacentHTML('beforeend', `<span class="entry-pin" title="Pinned: always first, can't be moved to Trash" aria-label="Pinned">${(window.TNI.pin || '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>')}</span>`);
    }
    div.addEventListener('click', e => {
      if (e.target.closest('.entry-delete')) return;
      // Flush the just-edited entry BEFORE changing activeId — see BJ sidebar handler.
      saveCurrentEntry(); _tjFbFlush(); state.activeId = entry.id; renderSidebar(); loadActiveEntry();
    });
    div.querySelector('.entry-delete').addEventListener('click', async e => {
      e.stopPropagation();
      // A locked entry this device has not opened takes its password first
      // (Guardian's verify screen); the lock record goes with the entry.
      // No lock helper must never mean no password: a locked entry then stays.
      var pw = window._tjLockDeleteAsk ? await window._tjLockDeleteAsk(entry.id) : (entry.lock ? null : '');
      if (pw === null) return;
      if (await window.uiConfirm(`Delete "${entry.title || 'Untitled'}"?`, {danger:true, okLabel:'Delete'})) {
        if (pw && window._tjLockForget) await window._tjLockForget(entry.id, pw);
        deleteEntry(entry.id);
      }
    });
    list.appendChild(div);
  });
  if (window.A1Drag) {
    // Rows as drawn are `entries`; state.entries also holds the trashed ones,
    // so a move is "put this id before / after that id", not an index shift.
    const move = (from, to) => {
      if (from === to || !entries[from] || !entries[to]) return;
      const fi = state.entries.findIndex(x => x.id === entries[from].id);
      if (fi < 0) return;
      const [moved] = state.entries.splice(fi, 1);
      const ti = state.entries.findIndex(x => x.id === entries[to].id);
      state.entries.splice(to > from ? ti + 1 : ti, 0, moved);
      _tjPinFirst();
      saveState(); renderSidebar(); _tjFbOrder();
    };
    // A row: a mouse takes it anywhere, a finger after a 300ms hold (no grip: Tony, 2026-10-02).
    window.A1Drag.sort(list, {
      row: '.entry-item',
      hold: 300,
      canDrag: (row) => isDraggable && !_tjIsPinned(row.dataset.entryId),
      onDrop: move,
    });
  }
  _tjRenderTrashBtn();
}

function showTemplate(name) {
  // name: 'page', 'journal-entries', 'converting' (an old template's entry
  // turning into a page, core/convert.js) or null (nothing open).
  document.getElementById('tj-page-area').style.display = name === 'page' ? 'flex' : 'none';
  _tjConvertPane(name === 'converting');
  document.getElementById('tj-je-area').style.display = name === 'journal-entries' ? 'flex' : 'none';
  document.getElementById('tj-empty-state').style.display = name ? 'none' : 'flex';
  // Nothing open (the empty state): View / Edit and Export PDF have nothing to
  // act on (Export only said "No entry selected."); dimmed until an entry opens.
  var _nbRoot = document.getElementById('tj-root'); if (_nbRoot) _nbRoot.classList.toggle('nb-noentry', !name);
  // Page toolbar edit-mode sync
  const pt = document.getElementById('tj-page-toolbar');
  if (pt) { if (name === 'page' && isEditMode) pt.classList.add('edit-mode'); else pt.classList.remove('edit-mode'); }
  // Journal Entries toolbar edit-mode sync
  const jet = document.getElementById('tj-je-toolbar');
  if (jet) { if (name === 'journal-entries' && isEditMode) jet.classList.add('edit-mode'); else jet.classList.remove('edit-mode'); }
}

function loadActiveEntry() {
  if (_tjHidden) return;
  const entry = getActive();
  // Nothing painted for any entry yet — see _tjDomOwner. Cleared BEFORE the early
  // returns below, so the blank editor they leave behind can never be read back as
  // an entry's new content.
  _tjDomOwner = null;
  if (!entry) { document.getElementById('tj-entry-title-input').value = ''; showTemplate(null); if (_tjIsOJ() && window.OJ) window.OJ.painted('tj', null); return; }
  // A shared entry's content is fetched on first open (only the index is kept
  // live for the whole list). The engine calls back here once it has it.
  if (_tjIsOJ() && window.OJ && !window.OJ.isLoaded(entry)) {
    document.getElementById('tj-entry-title-input').value = entry.title || '';
    showTemplate(null);
    window.OJ.open('tj', entry);
    return;
  }
  // Lock guard: if entry is locked and not yet unlocked this session, show lock screen — no content
  if (window._tjGetLock && window._tjGetLock(entry.id) && !(window._tjIsUnlocked && window._tjIsUnlocked(entry.id))) {
    document.getElementById('tj-entry-title-input').value = '';
    showTemplate(null);
    if (window._tjLockCheck) window._tjLockCheck();
    return;
  }
  // An entry that has come back empty while a local copy of its content survives is
  // healed here, before it is painted — otherwise the blank paint is what the next
  // save would publish. Only ever fills an EMPTY entry, so it can never overwrite
  // anything the user still has. See JGuard.recover.
  if (window.JGuard && window.JGuard.recover('tj', entry)) { entry.updated = Date.now(); _tjWriteCache(); }
  document.getElementById('tj-entry-title-input').value = entry.title;
  // Made with a template that is gone: it becomes a page first (core/convert.js),
  // then opens as one.
  if (window.NotebookConvert && window.NotebookConvert.legacy(entry)) {
    showTemplate('converting');
    _tjConvertOne(entry).then(function (ok) { if (state.activeId === entry.id && getActive() === entry && (ok || !window.NotebookConvert.legacy(entry))) loadActiveEntry(); });
    return;
  }
  showTemplate(entry.template);
  if (entry.template === 'page') {
    const ed = document.getElementById('tj-page-editor');
    const html = entry.data.html || '';
    ed.innerHTML = html;
    ed.contentEditable = isEditMode ? 'true' : 'false';
    updatePageToolbarState();
    if (window._docxOnLoad) window._docxOnLoad('tj-page-editor', entry.id);
    // Rebind image handlers lost when innerHTML was set
    ed.querySelectorAll('.pg-img-wrap').forEach(_pgBindImgWrap);
    if (html.includes('tj-fbimg://') && window._fbRehydrateTonyPageImages) {
      window._fbRehydrateTonyPageImages(html).then(rehydrated => {
        if (rehydrated !== html) {
          ed.innerHTML = rehydrated; if (window._docxUnnestHeadings) window._docxUnnestHeadings(ed);
          entry.data.html = rehydrated;
          // Rebind again after rehydration replaces innerHTML
          ed.querySelectorAll('.pg-img-wrap').forEach(_pgBindImgWrap);
        }
      });
    }
  }
  if (entry.template === 'journal-entries') {
    if (!entry.data) entry.data = {};
    if (!entry.data.dates) entry.data.dates = {};
    if (!entry.data.dateOrder) entry.data.dateOrder = Object.keys(entry.data.dates).sort();
    _jeRenderTabs(entry);
  }
  // The DOM now genuinely shows THIS entry, so saveCurrentEntry may read it. Last
  // line on purpose: everything above either paints or bails, and a save that lands
  // mid-paint must find the editor still marked as nobody's.
  _tjDomOwner = entry.id;
  if (_tjIsOJ() && window.OJ) window.OJ.painted('tj', entry);
}

function saveCurrentEntry() {
  const entry = getActive(); if (!entry) return;
  clearTimeout(autoTimer); _tjAutoFirstAt = 0;   // this IS the save the pending timer was for
  const _userEdit = _tjUserEdited; _tjUserEdited = false;
  // GUARD: see BJ — do not persist a locked-but-not-unlocked entry's blank DOM.
  if (window._tjGetLock && window._tjGetLock(entry.id) && !(window._tjIsUnlocked && window._tjIsUnlocked(entry.id))) return;
  // GUARD (DOM ownership): every template shares one set of DOM nodes, and a cloud
  // document borrows the page editor outright. Reading that DOM for an entry it was
  // not painted for files someone else's content — or a blank, still-loading
  // editor — under this id, and the whole-entry cloud write then propagates it to
  // every device. loadActiveEntry() stamps the id it painted; anything else means
  // the DOM is not ours to read. See the JGuard block for the full list of ways
  // this used to happen.
  if (_tjDomOwner !== entry.id) return;

  // Read the DOM into a PROPOSED copy of data rather than straight into the entry,
  // so the two guards below can still refuse it. Nothing is committed until both pass.
  const _next = Object.assign({}, entry.data);
  if (_tjPendingMargins && _tjPendingMargins.id === entry.id) _next.margins = _tjPendingMargins.m;
  // Only a page or a Journal Entries entry is ever painted (an old template's
  // entry is converted first).
  if (entry.template !== 'page' && entry.template !== 'journal-entries') return;
  if (entry.template === 'page') { const _pe = document.getElementById('tj-page-editor'); _next.html = window._docxHtml ? window._docxHtml(_pe) : _pe.innerHTML; }
  if (entry.template === 'journal-entries') {
    // _jeSaveActiveDate writes into entry.data.dates, so give it a detached dates
    // map — otherwise the proposal would mutate the entry before it is vetted.
    _next.dates = Object.assign({}, entry.data && entry.data.dates);
    _jeSaveActiveDate({ template: 'journal-entries', data: _next });
  }

  // Auto-title: derive from content while the title is empty; a user-typed title
  // always wins. Read from the PROPOSED data above, not the stored data — see the BJ twin for why.
  let _title = document.getElementById('tj-entry-title-input').value;
  if (!_title.trim()) {
    const _auto = _tjAutoTitle(entry, _next);
    if (_auto) {
      _title = _auto;
      const _ti = document.getElementById('tj-entry-title-input');
      if (_ti && document.activeElement !== _ti) _ti.value = _auto;
    }
  }

  // GUARD (blank overwrite): never let an empty field replace stored content unless
  // this save came from a real edit. A blank editor here is almost never something
  // the user did — it is a load that has not painted, a lock screen, or a hidden
  // template area. A genuine select-all-and-delete goes
  // through autoSave (_userEdit === true) and is allowed straight through; its
  // previous version is kept locally first so even that is reversible.
  if (window.JGuard && window.JGuard.wouldLose(entry.template, entry.data, _next)) {
    if (!_userEdit) {
      console.warn('[JGuard] refused a blank overwrite of tj entry ' + entry.id + ' (editor was not user-edited)');
      return;
    }
    window.JGuard.backup('tj', entry, _next);
    // A deliberate clear must not be undone by recovery on the next open.
    if (window.JGuard.emptyData(entry.template, _next)) window.JGuard.markCleared('tj', entry.id);
  }

  // GUARD (no-op): only stamp `updated` when something ACTUALLY changed. The remote
  // merge resolves conflicts on that timestamp, so a no-op save on a session holding
  // stale content used to make the stale copy the permanent winner — the real remote
  // content was dropped on arrival and overwritten on the next write. This is the
  // root cause of content silently reverting after a background/refresh.
  if (window.JGuard && (window.JGuard.same ? window.JGuard.same(entry.template, entry.data, _next, entry.title, _title)
                       : window.JGuard.sig(entry.template, entry.data, entry.title) === window.JGuard.sig(entry.template, _next, _title))) {
    // Nothing new to save: autoSave already said Syncing, so say Synced again
    // unless some entry is still waiting for the cloud to confirm it.
    if (!state.entries.some(function (x) { return x._dirty; })) _tjSetSync('synced');
    return;
  }

  entry.title = _title;
  // Merged in place rather than reassigned (the entry's data object is shared by reference).
  Object.assign(entry.data, _next);
  if (_tjPendingMargins && _tjPendingMargins.id === entry.id) _tjPendingMargins = null;
  entry.updated = Date.now();
  // rev counts committed content changes, which is how two copies of an entry get
  // ordered WITHOUT trusting a device clock — see the merge rules in applyRemote.
  entry.rev = (entry.rev || 0) + 1;
  // Unsynced until the cloud confirms it. Nothing arriving from a remote view may
  // overwrite an entry in this state, and an authoritative resync will push it.
  entry._dirty = true;
  saveState(); renderSidebar();
}

// First meaningful content line → title (max 60 chars)
function _tjAutoTitle(entry, dataOverride) {
  const d = dataOverride || entry.data || {};
  let src = '';
  if (entry.template === 'page') { const ed = document.getElementById('tj-page-editor'); src = ed && ed.innerText ? ed.innerText : String(d.html||'').replace(/<[^>]*>/g,'\n'); }
  else if (entry.template === 'journal-entries') {
    const k = d.activeDateKey || (d.dateOrder||[])[0];
    const dd = (k && d.dates) ? d.dates[k] : null;
    src = (dd && dd.html) ? String(dd.html).replace(/<[^>]*>/g,'\n') : '';
  }
  const line = (src||'').split('\n').map(s=>s.trim()).find(s=>s.length > 1) || '';
  if (!line) return '';
  return line.length > 60 ? line.slice(0, 57).trimEnd() + '…' : line;
}

/* ── PAGE ONLY (2026-11-17) ──────────────────────────────────────────────────
 * Every entry made with a template that is gone (Whiteboard, Mind Map) becomes
 * a page: core/convert.js builds its page and backs the entry up first
 * (dashboards/tony_journal_legacy_<id>); here it is saved like any edit.
 * Tony's own entries convert as soon as they are loaded; an OurJournal entry
 * when it is opened (its content arrives then). Journal Entries stays. */
var _tjConverting = {};
function _tjConvertPane(on) {
  var pane = document.getElementById('tj-convert-pane');
  if (!pane && on) {
    pane = document.createElement('div');
    pane.id = 'tj-convert-pane';
    pane.className = 'nb-convert-pane';
    pane.innerHTML = '<div class="nb-convert-spin" aria-hidden="true"></div><div class="nb-convert-t">Turning this into a page…</div><div class="nb-convert-s">Whiteboards and mind maps become a picture with their words. The original is kept as a backup.</div>';
    var area = document.getElementById('tj-content-area'); if (area) area.appendChild(pane);
  }
  if (pane) pane.style.display = on ? 'flex' : 'none';
}
function _tjConvertOne(e) {
  var C = window.NotebookConvert;
  if (!C || !C.legacy(e) || _tjIsPinned(e.id)) return Promise.resolve(false);
  if (_tjConverting[e.id]) return _tjConverting[e.id];
  var shared = !!(_tjOJState && _tjOJState.entries.indexOf(e) >= 0);
  var prefix = shared && window.OJ ? window.OJ.NS : 'tony_journal';
  var p = C.backup(prefix, e).then(function (backedUp) {
    if (!backedUp) return false;
    return C.page(e, { app: 'tj', prefix: 'tony_journal', prefixFor: function () { return prefix; }, chipClass: 'tj-file-chip' }).then(function (html) {
      if (html == null || !C.legacy(e)) return false;
      var coll = shared ? _tjOJState : null;
      var write = function () {
        var cur = state.entries.find(function (x) { return x.id === e.id; });
        if (cur !== e) return false;
        e.template = 'page';
        e.data = { html: html, attachments: [] };
        delete e.vizRev; delete e.vizCount; delete e.vizKind; delete e.vizTitle;
        e.updated = Date.now(); e.rev = (e.rev || 0) + 1; e._dirty = true;
        saveState(); renderSidebar();
        if (state.activeId === e.id && !_tjHidden) loadActiveEntry();
        _tjFbSaveEntry(e);
        return true;
      };
      if (shared) return (coll && state === coll) ? write() : false;   // OurJournal writes only while it is on screen
      return _tjWithPersonal(write);
    });
  }).catch(function (err) { console.warn('[TJ] conversion failed, entry left as it is:', e.id, err); return false; })
    .then(function (r) { delete _tjConverting[e.id]; return r; });
  _tjConverting[e.id] = p;
  return p;
}
var _tjConvertRun = null;
function _tjConvertAll() {
  if (_tjConvertRun || !window.NotebookConvert || !window._fbViz) return;
  var todo = [];
  _tjWithPersonal(function () { state.entries.forEach(function (e) { if (window.NotebookConvert.legacy(e)) todo.push(e); }); });
  if (!todo.length) return;
  _tjConvertRun = todo.reduce(function (p, e) { return p.then(function () { return _tjConvertOne(e); }); }, Promise.resolve())
    .then(function () { _tjConvertRun = null; }, function () { _tjConvertRun = null; });
}
window._tjConvertAll = _tjConvertAll;

/* PAGE EDITOR */
// Reflects the caret back into a ribbon. Both sheet templates run the same
// toolbar, so this takes the id prefix rather than hard-coding the Page one.
function updateSheetToolbarState(areaId, prefix) {
  const area = document.getElementById(areaId);
  if (!area || area.style.display === 'none') return;
  const cmds = ['bold','italic','underline','strikeThrough'];
  const names = ['bold','italic','underline','strike'];
  cmds.forEach((cmd,i) => {
    const btn = document.getElementById(prefix + names[i]);
    if (btn) btn.classList.toggle('active', document.queryCommandState(cmd));
  });
  // Sync block selector
  const sel = document.getElementById(prefix + 'block');
  if (!sel) return;
  const node = window.getSelection()?.anchorNode;
  if (!node) return;
  let el = node.nodeType === 3 ? node.parentElement : node;
  const tag = el.tagName ? el.tagName.toLowerCase() : 'p';
  const map = {h1:'h1',h2:'h2',h3:'h3',pre:'pre',blockquote:'blockquote'};
  sel.value = map[tag] || 'p';
  // Sync font-size selector: read computed size at cursor
  const fsSel = document.getElementById(prefix + 'fontsize');
  if (fsSel) {
    const computedPx = parseFloat(window.getComputedStyle(el).fontSize);
    const rounded = Math.round(computedPx);
    const SIZES = ['10','12','14','16','18','20','24','28','32','36','48','64'];
    // Find closest matching size option
    const match = SIZES.reduce(function(best, s) {
      return Math.abs(parseInt(s) - rounded) < Math.abs(parseInt(best) - rounded) ? s : best;
    }, SIZES[0]);
    fsSel.value = (Math.abs(parseInt(match) - rounded) <= 2) ? match : '';
  }
}
function updatePageToolbarState() { updateSheetToolbarState('tj-page-area', 'tj-pt-'); }
function updateJeToolbarState()   { updateSheetToolbarState('tj-je-area', 'tj-je-pt-'); }

function pgCmd(cmd, val) {
  document.getElementById('tj-page-editor').focus();
  document.execCommand(cmd, false, val || null);
  autoSave();
}

function pgWrapBlock(tag) {
  const ed = document.getElementById('tj-page-editor');
  ed.focus();
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  // Find block ancestor inside editor
  let node = sel.anchorNode;
  while (node && node !== ed) {
    if (node.nodeType === 1 && ['P','H1','H2','H3','PRE','BLOCKQUOTE','LI','DIV'].includes(node.tagName)) break;
    node = node.parentNode;
  }
  if (!node || node === ed) {
    document.execCommand('formatBlock', false, tag);
  } else {
    const newEl = document.createElement(tag);
    node.parentNode.replaceChild(newEl, node);
    newEl.appendChild(node.childNodes.length ? node : document.createTextNode('\u200B'));
    const r2 = document.createRange();
    r2.selectNodeContents(newEl);
    r2.collapse(false);
    sel.removeAllRanges(); sel.addRange(r2);
  }
  updatePageToolbarState(); autoSave();
}

// Compress an image dataURL to JPEG at max 1200px wide, quality 0.82
function _tjCompressImage(src, callback) {
  const MAX_W = 1200, QUALITY = 0.82;
  const img = new Image();
  img.onload = function() {
    let w = img.naturalWidth, h = img.naturalHeight;
    if (w > MAX_W) { h = Math.round(h * MAX_W / w); w = MAX_W; }
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(img, 0, 0, w, h);
    callback(cv.toDataURL('image/jpeg', QUALITY));
  };
  img.onerror = function() { callback(src); }; // fallback: use original
  img.src = src;
}

// Bind all interactive handlers to a pg-img-wrap element.
// Called both when inserting a new image AND after ed.innerHTML = html (rebind).
window._tjBindImg = function(w){ return _pgBindImgWrap(w); };
function _pgBindImgWrap(wrap) {
  // Avoid double-binding
  if (wrap._pgBound) return;
  wrap._pgBound = true;
  var img = wrap.querySelector('img');
  var rsz = wrap.querySelector('.pg-img-resize-handle');
  var del = wrap.querySelector('.pg-img-del-handle');
  if (!img || !rsz || !del) return;
  // Resize handle
  rsz.addEventListener('pointerdown', function(e) {
    e.preventDefault(); e.stopPropagation();
    rsz.setPointerCapture(e.pointerId);
    var startX = e.clientX, startW = img.offsetWidth;
    function onMove(ev) {
      var nw = Math.max(60, startW + (ev.clientX - startX));
      img.style.width = nw + 'px';
      img.style.height = '';
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      autoSave();
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  });
  // Delete handle
  del.addEventListener('pointerdown', function(e) {
    e.preventDefault(); e.stopPropagation();
    wrap.parentNode && wrap.parentNode.removeChild(wrap);
    autoSave();
  });
  // Tap to select (iPad: no hover)
  wrap.addEventListener('pointerdown', function(e) {
    if (e.target === del || e.target === rsz) return;
    var ed = document.getElementById('tj-page-editor');
    ed.querySelectorAll('.pg-img-wrap').forEach(function(w) { w.classList.remove('selected'); });
    wrap.classList.add('selected');
    function onOutside(ev) {
      if (!wrap.contains(ev.target)) { wrap.classList.remove('selected'); document.removeEventListener('pointerdown', onOutside, true); }
    }
    document.addEventListener('pointerdown', onOutside, true);
  });
  // Right-click / long-press: copy image
  wrap.addEventListener('contextmenu', function(e) {
    e.preventDefault(); e.stopPropagation();
    var existing = document.getElementById('_pg_ctx_menu');
    if (existing) existing.remove();
    var menu = document.createElement('div');
    menu.id = '_pg_ctx_menu';
    menu.style.cssText = 'position:fixed;z-index:99999;background:#232327;border:1px solid #45454c;border-radius:8px;padding:4px 0;box-shadow:0 8px 32px rgba(0,0,0,0.55);min-width:160px;font-family:Inter,system-ui,sans-serif;font-size:12px;';
    var copyBtn = document.createElement('div');
    copyBtn.innerHTML = window.TNI.copy + '<span>Copy Image</span>';
    copyBtn.style.cssText = 'padding:9px 16px;cursor:pointer;color:#f4f3f0;white-space:nowrap;';
    copyBtn.onmouseenter = function() { copyBtn.style.background='#2c2c31'; };
    copyBtn.onmouseleave = function() { copyBtn.style.background=''; };
    copyBtn.addEventListener('pointerdown', function(ev) {
      ev.preventDefault();
      menu.remove();
      try {
        var canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        var ctx2 = canvas.getContext('2d'); ctx2.drawImage(img, 0, 0);
        canvas.toBlob(function(blob) {
          if (!blob) return;
          try { navigator.clipboard.write([new ClipboardItem({'image/png': blob})]); } catch(err) { console.warn('Copy failed', err); }
        }, 'image/png');
      } catch(err) { console.warn('Copy failed', err); }
    });
    menu.appendChild(copyBtn);
    var dlBtn = document.createElement('div');
    dlBtn.innerHTML = window.TNI.download + '<span>Download</span>';
    dlBtn.style.cssText = 'padding:9px 16px;cursor:pointer;color:#f4f3f0;white-space:nowrap;';
    dlBtn.onmouseenter = function() { dlBtn.style.background='#2c2c31'; };
    dlBtn.onmouseleave = function() { dlBtn.style.background=''; };
    dlBtn.addEventListener('pointerdown', function(ev) {
      ev.preventDefault();
      menu.remove();
      try {
        var canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        canvas.toBlob(function(blob) {
          if (!blob) return;
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url; a.download = (img.getAttribute('alt') || 'image') + '.png';
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function(){ URL.revokeObjectURL(url); }, 4000);
        }, 'image/png');
      } catch(err) { console.warn('Download failed', err); }
    });
    menu.appendChild(dlBtn);
    var mx = e.clientX || (e.touches && e.touches[0] ? e.touches[0].clientX : window.innerWidth/2);
    var my = e.clientY || (e.touches && e.touches[0] ? e.touches[0].clientY : window.innerHeight/2);
    menu.style.left = Math.min(mx, window.innerWidth - 180) + 'px';
    menu.style.top  = Math.min(my, window.innerHeight - 60) + 'px';
    document.body.appendChild(menu);
    function dismiss(ev) { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('pointerdown', dismiss, true); } }
    setTimeout(function() { document.addEventListener('pointerdown', dismiss, true); }, 50);
  });
}

function pgInsertImage(src) {
  _tjCompressImage(src, function(compressed) {
    const ed = document.getElementById('tj-page-editor');
    ed.focus();
    const wrap = document.createElement('span');
    wrap.className = 'pg-img-wrap';
    wrap.contentEditable = 'false';
    const img = document.createElement('img');
    img.src = compressed;
    img.alt = 'image';
    img.style.width = '320px';
    const entryId = (state && state.activeId) ? state.activeId : 'noid';
    const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    img.setAttribute('data-tjkey', 'tony_journal_img_' + entryId + '_' + nonce);
    const rsz = document.createElement('span');
    rsz.className = 'pg-img-resize-handle';
    rsz.title = 'Drag to resize';
    const del = document.createElement('span');
    del.className = 'pg-img-del-handle';
    del.innerHTML = window.TNI.x;
    del.title = 'Remove image';
    wrap.appendChild(img);
    wrap.appendChild(rsz);
    wrap.appendChild(del);
    _pgBindImgWrap(wrap);
    const sel = window.getSelection();
    if (sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.insertNode(wrap);
      range.collapse(false);
      sel.removeAllRanges(); sel.addRange(range);
    } else { ed.appendChild(wrap); }
    autoSave();
  });
}

// Block format selector
(function() {
  var _tjBlkSel = null;
  var blkSel = document.getElementById('tj-pt-block');
  var tjEd2 = document.getElementById('tj-page-editor');
  function saveBlkSel() {
    var s = window.getSelection();
    if (s && s.rangeCount && tjEd2.contains(s.anchorNode)) _tjBlkSel = s.getRangeAt(0).cloneRange();
  }
  blkSel.addEventListener('mousedown', saveBlkSel);
  blkSel.addEventListener('touchstart', saveBlkSel, { passive: true });
  blkSel.addEventListener('change', function() {
    var tag = this.value;
    tjEd2.focus();
    if (_tjBlkSel) { var s = window.getSelection(); s.removeAllRanges(); s.addRange(_tjBlkSel); }
    _tjBlkSel = null;
    pgWrapBlock(tag);
  });
})();

// Font size
// Save selection before font-size select steals focus (critical for iOS)
(function() {
  var _tjFsSel = null;
  var fsSel = document.getElementById('tj-pt-fontsize');
  var tjEd = document.getElementById('tj-page-editor');
  function saveSel() {
    var s = window.getSelection();
    if (s && s.rangeCount && !s.isCollapsed && tjEd.contains(s.anchorNode)) {
      _tjFsSel = s.getRangeAt(0).cloneRange();
    }
  }
  fsSel.addEventListener('mousedown', saveSel);
  fsSel.addEventListener('touchstart', saveSel, { passive: true });
  fsSel.addEventListener('change', function() {
    var px = this.value;
    this.value = '';
    if (!px) return;
    tjEd.focus();
    // Restore saved selection (iOS collapses it when select gets focus)
    if (_tjFsSel) {
      var s = window.getSelection();
      s.removeAllRanges();
      s.addRange(_tjFsSel);
    }
    _tjFsSel = null;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    document.execCommand('fontSize', false, '7');
    tjEd.querySelectorAll('font[size="7"]').forEach(function(f) {
      var span = document.createElement('span');
      span.style.fontSize = px + 'px';
      span.innerHTML = f.innerHTML;
      f.parentNode.replaceChild(span, f);
      var li = span.closest('li');
      if (li) li.style.fontSize = px + 'px';
    });
    autoSave();
  });
})();

// Prevent toolbar from stealing editor focus/selection on tap (critical for iOS)
// All toolbar buttons use mousedown prevention; color picker and file input exempt
(function() {
  var toolbar = document.getElementById('tj-page-toolbar');
  if (toolbar) {
    toolbar.addEventListener('mousedown', function(e) {
      var t = e.target;
      // Allow color picker and file inputs to receive focus normally
      if (t.type === 'color' || t.type === 'file' || t.type === 'range') return;
      // Allow selects to receive focus (they need it; we handle selection save separately)
      if (t.tagName === 'SELECT') return;
      e.preventDefault();
    });
  }
})();

// Inline format buttons
document.getElementById('tj-pt-bold').addEventListener('click', () => pgCmd('bold'));
document.getElementById('tj-pt-italic').addEventListener('click', () => pgCmd('italic'));
document.getElementById('tj-pt-underline').addEventListener('click', () => pgCmd('underline'));
document.getElementById('tj-pt-strike').addEventListener('click', () => pgCmd('strikeThrough'));
document.getElementById('tj-pt-code').addEventListener('click', () => {
  const sel = window.getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const code = document.createElement('code');
  try { range.surroundContents(code); } catch(e) { pgCmd('insertHTML', '<code>' + range.toString() + '</code>'); }
  autoSave();
});

// Text color
document.getElementById('tj-page-color-pick').addEventListener('input', function() {
  pgCmd('foreColor', this.value);
});

// Lists
document.getElementById('tj-pt-ul').addEventListener('click', () => pgCmd('insertUnorderedList'));
document.getElementById('tj-pt-ol').addEventListener('click', () => pgCmd('insertOrderedList'));

// Alignment
document.getElementById('tj-pt-alignL').addEventListener('click', () => pgCmd('justifyLeft'));
document.getElementById('tj-pt-alignC').addEventListener('click', () => pgCmd('justifyCenter'));
document.getElementById('tj-pt-alignR').addEventListener('click', () => pgCmd('justifyRight'));

// Link
document.getElementById('tj-pt-link').addEventListener('click', async () => {
  const url = await window.uiPrompt('Enter URL:', {title:'Insert link', placeholder:'https://…'});
  if (url) pgCmd('createLink', url);
});

// Divider
document.getElementById('tj-pt-md').addEventListener('click', () => {
  var ed = document.getElementById('tj-page-editor');
  var raw = ed.innerText.trim();
  var html = ed.innerHTML;
  var alreadyRendered = /<(h[1-6]|ul|ol|blockquote|table|pre)\b/i.test(html);
  if (raw.length > 0 && !alreadyRendered) {
    ed.innerHTML = window._mdToHtml(raw);
    if (window._docxRenderMath) window._docxRenderMath(ed);
    autoSave();
  } else {
    // already rendered: convert any raw markdown tables left behind
    var before = ed.innerHTML;
    window._renderMdTables(ed);
    if (window._docxRenderMath) window._docxRenderMath(ed);
    if (ed.innerHTML !== before) { autoSave(); }
  }
});

document.getElementById('tj-pt-hr').addEventListener('click', () => {
  pgCmd('insertHorizontalRule');
});

// Table
document.getElementById('tj-pt-table').addEventListener('click', () => {
  const cols = 3, rows = 3;
  let html = '<table><tr>' + '<th>Header</th>'.repeat(cols) + '</tr>';
  for (let r=0;r<rows-1;r++) { html += '<tr>' + '<td>Cell</td>'.repeat(cols) + '</tr>'; }
  html += '</table><p></p>';
  pgCmd('insertHTML', html);
});

// Image via file picker
document.getElementById('tj-page-img-file').addEventListener('change', function() {
  Array.from(this.files).forEach(function(file) {
    const reader = new FileReader();
    if (file.type.startsWith('image/')) {
      reader.onload = e => { pgInsertImage(e.target.result); };
      reader.readAsDataURL(file);
    } else {
      reader.onload = e => { _tjPageInsertFileChip(file.name, e.target.result, file.type); };
      reader.readAsDataURL(file);
    }
  });
  this.value = '';
});

// A file is kept as a data URL inside a Firestore document (a page's file chip
// in its own image document, an attachment inside the journal's), and a
// document over 1 MiB can never be written: the entry's every later save
// failed with no clear cause. So a file over 650 KB (about 870 KB once
// encoded, under the 900 KB write guard) is refused up front, saying why.
var TJ_FILE_MAX = 650 * 1024;
function _tjFileTooBig(name, dataURL) {
  var s = String(dataURL || '');
  var bytes = Math.floor((s.length - s.indexOf(',') - 1) * 3 / 4);
  if (bytes <= TJ_FILE_MAX) return false;
  window.uiAlert('"' + name + '" is ' + (bytes / 1048576).toFixed(1) + ' MB. Files up to 650 KB can be attached, so it was not added.', { title: 'File too large' });
  return true;
}

// Insert non-image file as downloadable chip in page editor
function _tjPageInsertFileChip(name, dataURL, mimeType) {
  if (_tjFileTooBig(name, dataURL)) return;
  const ed = document.getElementById('tj-page-editor');
  ed.focus();
  const escaped = _tjEsc(name);
  const clip = (window._docxPaperclipSVG || window.TNI.clip);
  const html = '<a class="tj-file-chip" href="' + dataURL + '" download="' + escaped + '" contenteditable="false" style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px;background:var(--card2);border:1px solid var(--border);border-radius:4px;text-decoration:none;color:var(--text2);font-size:11px;font-weight:600;margin:2px 3px;cursor:pointer;">' + clip + '<span class="tj-file-name">' + escaped + '</span></a>';
  document.execCommand('insertHTML', false, html);
  autoSave();
}

// ── DRAG & DROP FILE UPLOAD (all templates) ─────────────────────────────────
(function() {
  var DROP_ZONES = [
    { areaId: 'tj-page-area',      zoneId: 'tj-page-drop-zone',    tmpl: 'page'       },
  ];

  

  function processFiles(files, tmpl) {
    Array.from(files).forEach(function(file) {
      var reader = new FileReader();
      reader.onload = function(ev) {
        if (tmpl === 'page') {
          // Mirror existing page file input behavior
          if (file.type.startsWith('image/')) {
            if (typeof pgInsertImage === 'function') pgInsertImage(ev.target.result);
          } else {
            if (typeof _tjPageInsertFileChip === 'function') _tjPageInsertFileChip(file.name, ev.target.result, file.type);
          }
          return;
        }
        // All other templates: use shared addAttachment
        if (typeof window._tjAddAttachment === 'function') {
          window._tjAddAttachment(file.name, file.type, ev.target.result);
        }
      };
      reader.readAsDataURL(file);
    });
  }

  DROP_ZONES.forEach(function(cfg) {
    var area = document.getElementById(cfg.areaId);
    var zone = document.getElementById(cfg.zoneId);
    if (!area || !zone) return;

    var dragCount = 0;

    area.addEventListener('dragenter', function(e) {
      if (!e.dataTransfer || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      dragCount++;
      zone.classList.add('active');
    });

    area.addEventListener('dragover', function(e) {
      if (!e.dataTransfer || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });

    area.addEventListener('dragleave', function(e) {
      dragCount--;
      if (dragCount <= 0) { dragCount = 0; zone.classList.remove('active'); }
    });

    area.addEventListener('drop', function(e) {
      e.preventDefault();
      dragCount = 0;
      zone.classList.remove('active');
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      var tmpl = cfg.tmpl;
      // Page template: land the dropped file/image at the EXACT drop point (item 10).
      if (tmpl === 'page') {
        var ped = document.getElementById('tj-page-editor');
        if (ped && ped.getAttribute('contenteditable') === 'true' && document.caretRangeFromPoint) {
          var rng = document.caretRangeFromPoint(e.clientX, e.clientY);
          if (rng && ped.contains(rng.startContainer)) { ped.focus(); var s = window.getSelection(); s.removeAllRanges(); s.addRange(rng); }
        }
      }
      processFiles(files, tmpl);
    });
  });

  // Whiteboard drops still park the file on the entry; the Page template lands
  // it in the editor above and never reaches here.
  window._tjAddAttachment = function(name, mime, data) {
    var entry = (typeof getActive === 'function') ? getActive() : null;
    if (!entry) return;
    if (_tjFileTooBig(name, data)) return;
    if (!entry.data.attachments) entry.data.attachments = [];
    var id = 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    entry.data.attachments.push({ id: id, name: name, mime: mime, data: data });
    if (typeof autoSave === 'function') autoSave();
  };
})();

// Image paste from clipboard
document.getElementById('tj-page-editor').addEventListener('paste', function(e) {
  const items = e.clipboardData.items;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      const blob = item.getAsFile();
      const reader = new FileReader();
      reader.onload = ev => pgInsertImage(ev.target.result);
      reader.readAsDataURL(blob);
      return;
    }
  }
  // Rich paste: preserve formatting (fonts, sizes, colors, lists, tables, links)
  // from Word / Google Docs / web pages via sanitized HTML insertion.
  e.preventDefault();
  const htmlData = e.clipboardData.getData('text/html');
  if (htmlData && window._docxCleanHTML) {
    var _clean = window._docxCleanHTML(htmlData);
    if (window._docxPasteListFix) _clean = window._docxPasteListFix(_clean, document.getElementById('tj-page-editor'));
    document.execCommand('insertHTML', false, _clean);
  } else {
    const text = e.clipboardData.getData('text/plain');
    document.execCommand('insertText', false, text);
  }
  autoSave();
});

// Update toolbar state on selection change — whichever sheet has the caret
document.addEventListener('selectionchange', () => {
  const ed = document.getElementById('tj-page-editor');
  if (ed && document.activeElement === ed) { updatePageToolbarState(); return; }
  const jeEd = document.getElementById('tj-je-editor');
  if (jeEd && document.activeElement === jeEd) updateJeToolbarState();
});

// Clear page
document.getElementById('tj-pt-clear').addEventListener('click', async () => {
  if (!(await window.uiConfirm('Clear all page content?', {danger:true, okLabel:'Clear'}))) return;
  document.getElementById('tj-page-editor').innerHTML = '';
  if (window._docxScrollToTop) window._docxScrollToTop('tj-page-editor');
  autoSave();
});

// Helper: walk up DOM to find a mark/highlighted ancestor within editor


// Highlight palette
(function() {
  var activeHlColor = '#FFE066';
  var palette = document.getElementById('tj-pt-hl-palette');
  var trigger = document.getElementById('tj-pt-hl-trigger');
  var icon = document.getElementById('tj-pt-hl-icon');
  var savedRange = null;

  function _tjSaveRange() {
    var sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  }
  trigger.addEventListener('mousedown', function(e) {
    _tjSaveRange();
    e.preventDefault();
  });
  // touchstart: block blur so selection survives; do NOT read selection yet (iOS hasn't committed it)
  trigger.addEventListener('touchstart', function(e) {
    e.preventDefault();
  }, { passive: false });
  // Toggle-off: if the selection is already highlighted, clicking the trigger removes it.
  function _tjTriggerToggle() {
    var ed = document.getElementById('tj-page-editor');
    if (savedRange) { var s = window.getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
    if (savedRange && !savedRange.collapsed && window._docxSelectionHighlighted && window._docxSelectionHighlighted(ed)) {
      applyHighlight('none', savedRange.cloneRange());
      savedRange = null;
      return true;
    }
    return false;
  }
  // touchend: selection IS committed by now — save it, then toggle-off or open palette
  trigger.addEventListener('touchend', function(e) {
    e.preventDefault(); e.stopPropagation();
    _tjSaveRange();
    if (_tjTriggerToggle()) return;
    palette.classList.add('open');
  }, { passive: false });
  trigger.addEventListener('click', function(e) {
    e.stopPropagation();
    // Desktop: toggle; touchend already handled palette open on mobile
    if ('ontouchend' in window) return;
    if (_tjTriggerToggle()) return;
    palette.classList.toggle('open');
  });

  palette.addEventListener('mousedown', function(e) { e.preventDefault(); });
  palette.addEventListener('touchstart', function(e) { e.preventDefault(); }, { passive: false });
  function _tjApplySwatch(swatch, e) {
    e.stopPropagation();
    var color = swatch.getAttribute('data-color');
    palette.classList.remove('open');
    var rangeToUse = savedRange;
    savedRange = null;
    if (rangeToUse) {
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(rangeToUse);
    }
    applyHighlight(color, rangeToUse);
    if (color !== 'none') {
      activeHlColor = color;
      icon.style.background = color;
      palette.querySelectorAll('.pt-hl-swatch').forEach(function(s) {
        s.classList.toggle('active', s.getAttribute('data-color') === color);
      });
    }
  }
  palette.querySelectorAll('.pt-hl-swatch').forEach(function(swatch) {
    swatch.addEventListener('click', function(e) { _tjApplySwatch(swatch, e); });
    swatch.addEventListener('touchend', function(e) { e.preventDefault(); _tjApplySwatch(swatch, e); }, { passive: false });
  });
  // Close palette on outside click/touch
  document.addEventListener('click', function(e) {
    if (!document.getElementById('tj-pt-hl-wrap').contains(e.target)) {
      palette.classList.remove('open');
    }
  });
  document.addEventListener('touchend', function(e) {
    if (!document.getElementById('tj-pt-hl-wrap').contains(e.target)) {
      palette.classList.remove('open');
    }
  }, { passive: true });

  // Dark text color for each highlight bg to ensure contrast
  var HL_TEXT = {
    '#FFE066': '#2a2000',
    '#A8F0B0': '#082b0e',
    '#A8D8FF': '#052240',
    '#FFB3C6': '#3a0012',
    '#F9C784': '#2d1a00',
    '#D4B0FF': '#1e0050'
  };

  function applyHighlight(color, rangeArg) {
    var ed = document.getElementById('tj-page-editor');
    // Use passed range if available (avoids ed.focus() collapsing selection)
    var range = rangeArg;
    if (!range) {
      ed.focus();
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      range = sel.getRangeAt(0).cloneRange();
    }
    if (color === 'none') {
      // Robust removal (handles <mark> AND background-color spans) via the shared stripper.
      if (window._docxStripHighlight) {
        window._docxStripHighlight(ed, range.cloneRange());
      }
      window.getSelection().removeAllRanges();
      autoSave();
      return;
    }
    // Apply highlight — need focus + live selection for execCommand fallback
    ed.focus();
    var liveSel = window.getSelection();
    // Re-apply the range so it's the live selection
    liveSel.removeAllRanges();
    liveSel.addRange(range);
    var textColor = HL_TEXT[color] || '#111111';
    var mark = document.createElement('mark');
    mark.setAttribute('data-tj-hl', '1');
    mark.style.background = color;
    mark.style.color = textColor;
    mark.style.borderRadius = '2px';
    mark.style.padding = '0 1px';
    var insertedMark = null;
    try {
      range.surroundContents(mark);
      insertedMark = mark;
    } catch(ex) {
      var html = '<mark data-tj-hl="1" style="background:' + color + ';color:' + textColor + ';border-radius:2px;padding:0 1px">' + range.toString() + '</mark>';
      document.execCommand('insertHTML', false, html);
    }
    // Collapse cursor AFTER mark so continued typing is unhighlighted
    liveSel = window.getSelection();
    if (insertedMark && insertedMark.parentNode) {
      var afterRange = document.createRange();
      afterRange.setStartAfter(insertedMark);
      afterRange.collapse(true);
      liveSel.removeAllRanges();
      liveSel.addRange(afterRange);
    } else if (liveSel.rangeCount) {
      liveSel.getRangeAt(0).collapse(false);
    }
    autoSave();
  }
  window._tjApplyHighlight = applyHighlight;
})();



// ══════════════════════════════════════════════════════
// JOURNAL ENTRIES TEMPLATE ENGINE
// ══════════════════════════════════════════════════════
(function() {

  // ── Helpers ──────────────────────────────────────────
  function _jeGetEntry() {
    return typeof getActive === 'function' ? getActive() : null;
  }

  function _jeDate(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function _jeFormatDateLabel(key) {
    // key = "YYYY-MM-DD"
    try {
      return _jeDate(key).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    } catch(e) { return key; }
  }

  // Menu / phone-chip label: weekday + date, year only when it is not this year.
  function _jeMediumLabel(key) {
    try {
      const y = Number(key.slice(0, 4));
      const opts = { weekday: 'short', month: 'short', day: 'numeric' };
      if (y !== new Date().getFullYear()) opts.year = 'numeric';
      return _jeDate(key).toLocaleDateString('en-US', opts);
    } catch(e) { return key; }
  }

  // Strip label. Inside a run of one month only the day number is shown — the run
  // is already introduced by its own month marker — so twenty dates in September
  // read as "SEP 1 2 3 …" instead of twenty copies of the word September.
  function _jeTabLabel(key, sameMonthAsPrev) {
    try {
      const y = Number(key.slice(0, 4));
      if (sameMonthAsPrev) return String(Number(key.slice(8, 10)));
      var s = _jeDate(key).toLocaleDateString('en-US', { day: 'numeric' });
      return (y !== new Date().getFullYear()) ? s + " '" + key.slice(2, 4) : s;
    } catch(e) { return key; }
  }

  function _jeMonthLabel(key) {
    try {
      const y = Number(key.slice(0, 4));
      const opts = { month: 'short' };
      if (y !== new Date().getFullYear()) opts.year = '2-digit';
      return _jeDate(key).toLocaleDateString('en-US', opts);
    } catch(e) { return key.slice(0, 7); }
  }

  function _jeTodayKey() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  // ── Save currently-displayed editor content into entry.data.dates ──
  window._jeSaveActiveDate = function(entry) {
    if (!entry || entry.template !== 'journal-entries') return;
    const key = entry.data.activeDateKey;
    if (!key) return;
    const ed = document.getElementById('tj-je-editor');
    if (!ed) return;
    if (!entry.data.dates) entry.data.dates = {};
    entry.data.dates[key] = { html: ed.innerHTML };
  };

  // ── Date switching ──────────────────────────────────────────
  function _jeSwitchTo(key) {
    const cur = _jeGetEntry();
    if (!cur || !key || key === cur.data.activeDateKey) return;
    _jeSaveActiveDate(cur);
    cur.data.activeDateKey = key;
    _jeRenderTabs(cur);
    if (typeof autoSave === 'function') autoSave();
  }

  async function _jeDeleteDate(key) {
    const cur = _jeGetEntry();
    if (!cur) return;
    if (!(await window.uiConfirm('Delete entry for ' + _jeFormatDateLabel(key) + '?', {danger:true, okLabel:'Delete'}))) return;
    delete cur.data.dates[key];
    cur.data.dateOrder = cur.data.dateOrder.filter(function(k) { return k !== key; });
    if (cur.data.activeDateKey === key) cur.data.activeDateKey = '';
    _jeCloseMenu();
    _jeRenderTabs(cur);
    if (typeof autoSave === 'function') autoSave();
  }

  // ── Jump menu (all dates, newest first, grouped by month) ────
  function _jeCloseMenu() {
    const menu = document.getElementById('tj-je-menu');
    const btn  = document.getElementById('tj-je-jump');
    if (menu) menu.classList.remove('open');
    if (btn) btn.classList.remove('open');
  }

  function _jeOpenMenu() {
    const entry = _jeGetEntry();
    const menu = document.getElementById('tj-je-menu');
    const btn  = document.getElementById('tj-je-jump');
    if (!entry || !menu || !btn) return;
    const order = (entry.data.dateOrder || []).slice().reverse();   // newest first
    menu.innerHTML = '';
    let lastMonth = null;
    order.forEach(function(key) {
      const month = key.slice(0, 7);
      if (month !== lastMonth) {
        lastMonth = month;
        const h = document.createElement('div');
        h.className = 'je-menu-head';
        h.textContent = _jeDate(key).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        menu.appendChild(h);
      }
      const it = document.createElement('button');
      it.type = 'button';
      it.className = 'je-menu-item' + (key === entry.data.activeDateKey ? ' active' : '');
      it.dataset.dateKey = key;
      it.innerHTML = '<span class="je-menu-lbl"></span><span class="je-menu-del" title="Delete this date">' + window.TNI.x + '</span>';
      it.querySelector('.je-menu-lbl').textContent = _jeMediumLabel(key);
      menu.appendChild(it);
    });
    menu.classList.add('open');
    btn.classList.add('open');
    // Anchor under the button, clamped to the viewport (the menu is position:fixed
    // so a scrolled editor never drags it off-screen).
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
    menu.style.top = (r.bottom + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
  }

  (function _jeWireMenu() {
    const menu = document.getElementById('tj-je-menu');
    const btn  = document.getElementById('tj-je-jump');
    if (!menu || !btn) return;
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      if (menu.classList.contains('open')) _jeCloseMenu(); else _jeOpenMenu();
    });
    menu.addEventListener('click', function(e) {
      const del = e.target.closest('.je-menu-del');
      const item = e.target.closest('.je-menu-item');
      if (!item) return;
      e.stopPropagation();
      if (del) { _jeDeleteDate(item.dataset.dateKey); return; }
      _jeCloseMenu();
      _jeSwitchTo(item.dataset.dateKey);
    });
    document.addEventListener('click', function(e) {
      if (!menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) _jeCloseMenu();
    });
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape') _jeCloseMenu(); });

    // Prev / next walk the ordered dates — the only way to move between them on a
    // phone, where the strip itself is hidden.
    function step(dir) {
      const cur = _jeGetEntry();
      if (!cur || !cur.data || !cur.data.dateOrder) return;
      const idx = cur.data.dateOrder.indexOf(cur.data.activeDateKey);
      const next = cur.data.dateOrder[idx + dir];
      if (next) _jeSwitchTo(next);
    }
    const prevB = document.getElementById('tj-je-prev');
    const nextB = document.getElementById('tj-je-next');
    if (prevB) prevB.addEventListener('click', function() { step(-1); });
    if (nextB) nextB.addEventListener('click', function() { step(1); });

    // Delegated once: the pills themselves are rebuilt on every render.
    const tabsEl = document.getElementById('tj-je-tabs');
    if (tabsEl) tabsEl.addEventListener('click', function(e) {
      const tab = e.target.closest('.je-tab');
      if (!tab) return;
      if (e.target.closest('.je-tab-del')) { e.stopPropagation(); _jeDeleteDate(tab.dataset.dateKey); return; }
      _jeSwitchTo(tab.dataset.dateKey);
    });

    // The arrows and the jump menu only earn their space once the strip overflows.
    if (window.ResizeObserver) {
      const strip = document.getElementById('tj-je-tabs');
      if (strip) new ResizeObserver(function() { _jeSyncOverflow(); }).observe(strip);
    }
    window.addEventListener('resize', _jeSyncOverflow);
  })();

  function _jeSyncOverflow() {
    const bar = document.getElementById('tj-je-tabs-bar');
    const tabs = document.getElementById('tj-je-tabs');
    if (!bar || !tabs) return;
    bar.classList.toggle('je-overflow', tabs.scrollWidth > tabs.clientWidth + 2);
  }

  // ── Render tabs + show active date's content ──
  window._jeRenderTabs = function(entry, preserveEditorDOM) {
    if (!entry || entry.template !== 'journal-entries') return;
    if (!entry.data) entry.data = {};
    if (!entry.data.dates) entry.data.dates = {};
    if (!entry.data.dateOrder) entry.data.dateOrder = Object.keys(entry.data.dates).sort();

    const tabsEl = document.getElementById('tj-je-tabs');
    const emptyEl = document.getElementById('tj-je-empty');
    const edWrap = document.getElementById('tj-je-editor-wrap');
    const ed = document.getElementById('tj-je-editor');
    const barEl = document.getElementById('tj-je-tabs-bar');
    const jumpLbl = document.getElementById('tj-je-jump-lbl');
    const jumpCount = document.getElementById('tj-je-jump-count');
    const prevB = document.getElementById('tj-je-prev');
    const nextB = document.getElementById('tj-je-next');
    if (!tabsEl || !ed) return;

    const order = entry.data.dateOrder;
    tabsEl.innerHTML = '';
    _jeCloseMenu();

    if (order.length === 0) {
      if (emptyEl) { emptyEl.style.display = 'flex'; }
      if (edWrap) { edWrap.style.display = 'none'; edWrap.classList.remove('active'); }
      if (barEl) barEl.classList.remove('je-overflow');
      if (jumpLbl) jumpLbl.textContent = 'Dates';
      if (jumpCount) jumpCount.textContent = '';
      if (prevB) prevB.disabled = true;
      if (nextB) nextB.disabled = true;
      entry.data.activeDateKey = '';
      ed.innerHTML = '';
      return;
    }

    if (emptyEl) emptyEl.style.display = 'none';
    if (edWrap) edWrap.classList.add('active');
    if (edWrap) edWrap.style.display = 'block';

    // Ensure activeDateKey is valid
    if (!order.includes(entry.data.activeDateKey)) {
      entry.data.activeDateKey = order[order.length - 1];
    }

    let activeBtn = null, lastMonth = null;
    order.forEach(function(key) {
      const month = key.slice(0, 7);
      const sameMonth = month === lastMonth;
      if (!sameMonth) {
        lastMonth = month;
        const marker = document.createElement('span');
        marker.className = 'je-month';
        marker.textContent = _jeMonthLabel(key);
        tabsEl.appendChild(marker);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = key === entry.data.activeDateKey;
      btn.className = 'je-tab' + (isActive ? ' active' : '');
      btn.dataset.dateKey = key;
      btn.title = _jeFormatDateLabel(key);
      btn.innerHTML = '<span></span><span class="je-tab-del" title="Delete this date">' + window.TNI.x + '</span>';
      btn.firstChild.textContent = _jeTabLabel(key, sameMonth);
      tabsEl.appendChild(btn);
      if (isActive) activeBtn = btn;
    });

    // Phone chip + the desktop jump button both name the date you are on.
    if (jumpLbl) jumpLbl.textContent = _jeMediumLabel(entry.data.activeDateKey);
    if (jumpCount) jumpCount.textContent = order.length > 1 ? '(' + order.length + ')' : '';
    const ai = order.indexOf(entry.data.activeDateKey);
    if (prevB) prevB.disabled = ai <= 0;
    if (nextB) nextB.disabled = ai < 0 || ai >= order.length - 1;

    // Load active date content
    if (!preserveEditorDOM) {
      _jeLoadDateContent(entry.data.activeDateKey, entry);
    }

    _jeSyncOverflow();
    requestAnimationFrame(_jeSyncOverflow);   // again once the strip has laid out
    if (activeBtn) {
      // Keep the date you are editing visible after a re-render or a prev/next step.
      requestAnimationFrame(function() {
        try { activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (err) {}
      });
    }
  };

  // ── Load a specific date's HTML into the editor ──
  function _jeLoadDateContent(key, entry) {
    const ed = document.getElementById('tj-je-editor');
    if (!ed || !key) return;
    const dateData = (entry.data.dates || {})[key] || {};
    const html = dateData.html || '';
    ed.innerHTML = html;
    ed.contentEditable = (typeof isEditMode !== 'undefined' && isEditMode) ? 'true' : 'false';
    // Each date is a separate document — reseed the docx undo stack so undo never
    // reaches back across a date switch.
    if (window._docxOnLoad) window._docxOnLoad('tj-je-editor', (entry.id || 'je') + '::' + key);
    // Rebind image handles
    ed.querySelectorAll('.pg-img-wrap').forEach(function(w) {
      if (typeof _pgBindImgWrap === 'function') _pgBindImgWrap(w);
    });
    // Rehydrate Firebase images
    if (html.includes('tj-fbimg://') && window._fbRehydrateTonyPageImages) {
      window._fbRehydrateTonyPageImages(html).then(function(rehydrated) {
        if (rehydrated !== html) {
          ed.innerHTML = rehydrated; if (window._docxUnnestHeadings) window._docxUnnestHeadings(ed);
          entry.data.dates[key].html = rehydrated;
          ed.querySelectorAll('.pg-img-wrap').forEach(function(w) {
            if (typeof _pgBindImgWrap === 'function') _pgBindImgWrap(w);
          });
        }
      });
    }
  }

  // ── Add Date button ──
  var addDateBtn = document.getElementById('tj-je-add-date');
  if (addDateBtn) {
    addDateBtn.addEventListener('click', async function() {
      var entry = _jeGetEntry();
      if (!entry || entry.template !== 'journal-entries') return;
      // Prompt for date; default today
      var defaultKey = _jeTodayKey();
      var input = await window.uiPrompt('Enter date (YYYY-MM-DD):', {title:'Add date', default:defaultKey});
      if (!input) return;
      input = input.trim();
      // Validate format
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) {
        (window.uiAlert || window.alert)('Invalid date format. Use YYYY-MM-DD.');
        return;
      }
      if (!entry.data.dates) entry.data.dates = {};
      if (!entry.data.dateOrder) entry.data.dateOrder = [];
      if (entry.data.dates[input]) {
        // Just switch to it
        _jeSaveActiveDate(entry);
        entry.data.activeDateKey = input;
        _jeRenderTabs(entry);
        return;
      }
      _jeSaveActiveDate(entry);
      entry.data.dates[input] = { html: '' };
      entry.data.dateOrder.push(input);
      entry.data.dateOrder.sort();
      entry.data.activeDateKey = input;
      _jeRenderTabs(entry);
      if (typeof autoSave === 'function') autoSave();
    });
  }

  // ── JE Editor toolbar — mirrors TJ page toolbar ──
  var jeEd = document.getElementById('tj-je-editor');
  if (!jeEd) return;

  function jeCmd(cmd, val) {
    jeEd.focus();
    document.execCommand(cmd, false, val || null);
    if (typeof autoSave === 'function') autoSave();
  }

  function jeBlock(tag) {
    jeEd.focus();
    document.execCommand('formatBlock', false, tag);
    if (typeof autoSave === 'function') autoSave();
  }

  // Block format select
  var jeBlockSel = document.getElementById('tj-je-pt-block');
  if (jeBlockSel) {
    jeBlockSel.addEventListener('change', function() {
      jeBlock(jeBlockSel.value);
      jeBlockSel.value = 'p';
    });
  }

  // Font size select
  var jeFontSel = document.getElementById('tj-je-pt-fontsize');
  if (jeFontSel) {
    jeFontSel.addEventListener('change', function() {
      var sz = jeFontSel.value;
      if (!sz) return;
      jeEd.focus();
      document.execCommand('fontSize', false, '7');
      jeEd.querySelectorAll('font[size="7"]').forEach(function(el) {
        el.removeAttribute('size');
        el.style.fontSize = sz + 'px';
      });
      jeFontSel.value = '';
      if (typeof autoSave === 'function') autoSave();
    });
  }

  // Inline formatting
  document.getElementById('tj-je-pt-bold')      && document.getElementById('tj-je-pt-bold').addEventListener('click', function() { jeCmd('bold'); });
  document.getElementById('tj-je-pt-italic')    && document.getElementById('tj-je-pt-italic').addEventListener('click', function() { jeCmd('italic'); });
  document.getElementById('tj-je-pt-underline') && document.getElementById('tj-je-pt-underline').addEventListener('click', function() { jeCmd('underline'); });
  document.getElementById('tj-je-pt-strike')    && document.getElementById('tj-je-pt-strike').addEventListener('click', function() { jeCmd('strikeThrough'); });
  document.getElementById('tj-je-pt-code')      && document.getElementById('tj-je-pt-code').addEventListener('click', function() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    var range = sel.getRangeAt(0);
    var code = document.createElement('code');
    try { range.surroundContents(code); } catch(ex) { document.execCommand('insertHTML', false, '<code>' + range.toString() + '</code>'); }
    if (typeof autoSave === 'function') autoSave();
  });
  document.getElementById('tj-je-pt-ul')       && document.getElementById('tj-je-pt-ul').addEventListener('click', function() { jeCmd('insertUnorderedList'); });
  document.getElementById('tj-je-pt-ol')       && document.getElementById('tj-je-pt-ol').addEventListener('click', function() { jeCmd('insertOrderedList'); });
  document.getElementById('tj-je-pt-alignL')   && document.getElementById('tj-je-pt-alignL').addEventListener('click', function() { jeCmd('justifyLeft'); });
  document.getElementById('tj-je-pt-alignC')   && document.getElementById('tj-je-pt-alignC').addEventListener('click', function() { jeCmd('justifyCenter'); });
  document.getElementById('tj-je-pt-alignR')   && document.getElementById('tj-je-pt-alignR').addEventListener('click', function() { jeCmd('justifyRight'); });
  document.getElementById('tj-je-pt-link')     && document.getElementById('tj-je-pt-link').addEventListener('click', async function() {
    // Read the selection first: the dialog takes focus and would lose it.
    var sel = window.getSelection(), range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    var url = await window.uiPrompt('Enter URL:', {title:'Insert link', placeholder:'https://…'});
    if (!url) return;
    if (range) { sel.removeAllRanges(); sel.addRange(range); }
    jeCmd('createLink', url);
  });
  document.getElementById('tj-je-pt-hr')       && document.getElementById('tj-je-pt-hr').addEventListener('click', function() {
    jeEd.focus(); document.execCommand('insertHTML', false, '<hr>');
    if (typeof autoSave === 'function') autoSave();
  });
  document.getElementById('tj-je-pt-table')    && document.getElementById('tj-je-pt-table').addEventListener('click', async function() {
    var _dims = await window.uiForm({ title:'Insert table', okLabel:'Insert', fields:[ {name:'rows',label:'Rows',value:'3'}, {name:'cols',label:'Columns',value:'3'} ] });
    if (!_dims) return;
    var rows = parseInt(_dims.rows, 10) || 3;
    var cols = parseInt(_dims.cols, 10) || 3;
    var th = Array.from({ length: cols }, function(_, i) { return '<th>Col ' + (i + 1) + '</th>'; }).join('');
    var td = Array.from({ length: cols }, function() { return '<td></td>'; }).join('');
    var tbody = Array.from({ length: rows }, function() { return '<tr>' + td + '</tr>'; }).join('');
    var tbl = '<table><thead><tr>' + th + '</tr></thead><tbody>' + tbody + '</tbody></table>';
    jeEd.focus(); document.execCommand('insertHTML', false, tbl);
    if (typeof autoSave === 'function') autoSave();
  });
  document.getElementById('tj-je-pt-clear')    && document.getElementById('tj-je-pt-clear').addEventListener('click', async function() {
    if (!(await window.uiConfirm('Clear content for this date?', {danger:true, okLabel:'Clear'}))) return;
    jeEd.innerHTML = '';
    var cur = _jeGetEntry();
    if (cur && cur.data.activeDateKey) {
      if (!cur.data.dates) cur.data.dates = {};
      cur.data.dates[cur.data.activeDateKey] = { html: '' };
    }
    if (typeof autoSave === 'function') autoSave();
  });

  // Text color
  var jeColorPick = document.getElementById('tj-je-color-pick');
  if (jeColorPick) {
    jeColorPick.addEventListener('input', function() { jeCmd('foreColor', jeColorPick.value); });
  }

  // Keyboard shortcuts in JE editor
  jeEd.addEventListener('keydown', function(e) {
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'b') { e.preventDefault(); jeCmd('bold'); }
      if (e.key === 'i') { e.preventDefault(); jeCmd('italic'); }
      if (e.key === 'u') { e.preventDefault(); jeCmd('underline'); }
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) { document.execCommand('insertParagraph'); if (typeof autoSave === 'function') autoSave(); return; }
      var editor = document.getElementById('tj-je-editor');
      var n = sel.getRangeAt(0).commonAncestorContainer;
      var codeEl = null, preEl = null, bqEl = null;
      while (n && n !== editor) {
        if (n.nodeName === 'CODE') codeEl = n;
        if (n.nodeName === 'BLOCKQUOTE') bqEl = n;
        if (n.nodeName === 'PRE') { preEl = n; break; }
        n = n.parentNode;
      }
      if (preEl && !e.shiftKey) {
        // Exit <pre> block: DOM-insert a new <p> after it, place caret inside
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        var newP = document.createElement('p');
        newP.appendChild(document.createElement('br'));
        if (preEl.parentNode) preEl.parentNode.insertBefore(newP, preEl.nextSibling);
        var nr = document.createRange();
        nr.setStart(newP, 0); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
        newP.focus && newP.focus();
      } else if (preEl && e.shiftKey) {
        // Stay in <pre>: insert newline; execCommand handles trailing-newline rendering correctly
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        document.execCommand('insertText', false, '\n');
      } else if (codeEl && !e.shiftKey) {
        // Exit inline <code>: DOM-insert new <p> after its block parent
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        var newP = document.createElement('p');
        newP.appendChild(document.createElement('br'));
        if (codeEl.parentNode) codeEl.parentNode.insertBefore(newP, codeEl.nextSibling);
        var nr = document.createRange();
        nr.setStart(newP, 0); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
      } else {
        document.execCommand(e.shiftKey ? 'insertLineBreak' : 'insertParagraph');
      }
      if (typeof autoSave === 'function') autoSave();
    }
  });

  // Autosave on JE editor input
  jeEd.addEventListener('input', function() {
    if (typeof autoSave === 'function') autoSave();
  });

  // Clipboard: mirrors the Page editor — an image lands as a resizable wrapper,
  // anything else as sanitized rich HTML (Word / Docs / web keep their formatting).
  jeEd.addEventListener('paste', function(e) {
    const items = e.clipboardData ? e.clipboardData.items : null;
    if (items) {
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          e.preventDefault();
          const blob = item.getAsFile();
          const reader = new FileReader();
          reader.onload = ev => _jeInsertImage(ev.target.result);
          reader.readAsDataURL(blob);
          return;
        }
      }
    }
    e.preventDefault();
    const htmlData = e.clipboardData ? e.clipboardData.getData('text/html') : '';
    if (htmlData && window._docxCleanHTML) {
      var _clean = window._docxCleanHTML(htmlData);
      if (window._docxPasteListFix) _clean = window._docxPasteListFix(_clean, jeEd);
      document.execCommand('insertHTML', false, _clean);
    } else {
      document.execCommand('insertText', false, e.clipboardData ? e.clipboardData.getData('text/plain') : '');
    }
    if (typeof autoSave === 'function') autoSave();
  });

  // Shared by paste, the toolbar picker and drag-and-drop.
  function _jeInsertImage(src) {
    const put = function(data) {
      jeEd.focus();
      const wrap = document.createElement('span');
      wrap.className = 'pg-img-wrap';
      wrap.contentEditable = 'false';
      const img = document.createElement('img');
      img.src = data;
      img.alt = 'image';
      img.style.width = '320px';
      wrap.appendChild(img);
      const sel = window.getSelection();
      const range = sel && sel.rangeCount && jeEd.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
      if (range) { range.insertNode(wrap); range.collapse(false); }
      else { jeEd.appendChild(wrap); }
      if (typeof _pgBindImgWrap === 'function') _pgBindImgWrap(wrap);
      if (typeof autoSave === 'function') autoSave();
    };
    if (typeof _tjCompressImage === 'function') _tjCompressImage(src, put); else put(src);
  }
  window._jeInsertImage = _jeInsertImage;

  // Image / file insert
  var jeImgFile = document.getElementById('tj-je-img-file');
  if (jeImgFile) {
    jeImgFile.addEventListener('change', function() {
      var files = Array.from(jeImgFile.files);
      jeImgFile.value = '';
      files.forEach(function(file) {
        var reader = new FileReader();
        reader.onload = function(ev) { _jeInsertImage(ev.target.result); };
        reader.readAsDataURL(file);
      });
    });
  }

  // Drag-and-drop files into JE area
  var jeDropZone = document.getElementById('tj-je-drop-zone');
  var jeArea = document.getElementById('tj-je-area');
  if (jeArea && jeDropZone) {
    jeArea.addEventListener('dragover', function(e) { e.preventDefault(); jeDropZone.classList.add('active'); });
    jeArea.addEventListener('dragleave', function(e) { if (!jeArea.contains(e.relatedTarget)) jeDropZone.classList.remove('active'); });
    jeArea.addEventListener('drop', function(e) {
      e.preventDefault(); jeDropZone.classList.remove('active');
      var files = Array.from(e.dataTransfer.files).filter(function(f) { return f.type.startsWith('image/'); });
      files.forEach(function(file) {
        var reader = new FileReader();
        reader.onload = function(ev) { _jeInsertImage(ev.target.result); };
        reader.readAsDataURL(file);
      });
    });
  }

  // ── JE Highlight palette ──
  (function() {
    var HL_TEXT = { '#FFE066':'#111111','#A8F0B0':'#0a2a10','#A8D8FF':'#0a1a40','#FFB3C6':'#2a0010','#F9C784':'#1a0d00','#D4B0FF':'#1a0030' };
    var activeHlColor = '#FFE066';
    var palette = document.getElementById('tj-je-pt-hl-palette');
    var trigger = document.getElementById('tj-je-pt-hl-trigger');
    var icon = document.getElementById('tj-je-pt-hl-icon');
    var savedRange = null;

    function saveSel() {
      var sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) savedRange = sel.getRangeAt(0).cloneRange();
    }

    if (trigger) trigger.addEventListener('mousedown', saveSel);
    if (trigger) trigger.addEventListener('click', function(e) {
      e.stopPropagation();
      if (palette) palette.classList.toggle('open');
    });

    document.addEventListener('click', function(e) {
      if (palette && !palette.contains(e.target) && e.target !== trigger) palette.classList.remove('open');
    });

    if (palette) palette.querySelectorAll('.pt-hl-swatch').forEach(function(sw) {
      sw.addEventListener('mousedown', saveSel);
      sw.addEventListener('click', function(e) {
        e.stopPropagation();
        palette.classList.remove('open');
        var color = sw.dataset.color;
        if (!savedRange) return;
        jeEd.focus();
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(savedRange);
        savedRange = null;
        if (color === 'none') {
          document.execCommand('removeFormat', false, null);
        } else {
          activeHlColor = color;
          if (icon) { icon.style.background = color; }
          var textColor = HL_TEXT[color] || '#111111';
          var mark = document.createElement('mark');
          mark.setAttribute('data-tj-hl', '1');
          mark.style.background = color;
          mark.style.color = textColor;
          mark.style.borderRadius = '2px';
          mark.style.padding = '0 1px';
          try { sel.getRangeAt(0).surroundContents(mark); }
          catch(ex) { document.execCommand('insertHTML', false, '<mark data-tj-hl="1" style="background:' + color + ';color:' + textColor + ';border-radius:2px;padding:0 1px">' + sel.toString() + '</mark>'); }
        }
        if (typeof autoSave === 'function') autoSave();
      });
    });
  })();

})(); // end Journal Entries engine

// Keyboard shortcuts inside page editor
document.getElementById('tj-page-editor').addEventListener('keydown', e => {
  if ((e.ctrlKey||e.metaKey)) {
    if (e.key==='b') { e.preventDefault(); pgCmd('bold'); }
    if (e.key==='i') { e.preventDefault(); pgCmd('italic'); }
    if (e.key==='u') { e.preventDefault(); pgCmd('underline'); }
  }
    if (e.key === 'Enter') {
      e.preventDefault();
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) { document.execCommand('insertParagraph'); if (typeof autoSave === 'function') autoSave(); return; }
      var editor = document.getElementById('tj-page-editor');
      var n = sel.getRangeAt(0).commonAncestorContainer;
      var codeEl = null, preEl = null, bqEl = null;
      while (n && n !== editor) {
        if (n.nodeName === 'CODE') codeEl = n;
        if (n.nodeName === 'BLOCKQUOTE') bqEl = n;
        if (n.nodeName === 'PRE') { preEl = n; break; }
        n = n.parentNode;
      }
      if (preEl && !e.shiftKey) {
        // Exit <pre> block: DOM-insert a new <p> after it, place caret inside
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        var newP = document.createElement('p');
        newP.appendChild(document.createElement('br'));
        if (preEl.parentNode) preEl.parentNode.insertBefore(newP, preEl.nextSibling);
        var nr = document.createRange();
        nr.setStart(newP, 0); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
        newP.focus && newP.focus();
      } else if (preEl && e.shiftKey) {
        // Stay in <pre>: insert newline; execCommand handles trailing-newline rendering correctly
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        document.execCommand('insertText', false, '\n');
      } else if (codeEl && !e.shiftKey) {
        // Exit inline <code>: DOM-insert new <p> after its block parent
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        var newP = document.createElement('p');
        newP.appendChild(document.createElement('br'));
        if (codeEl.parentNode) codeEl.parentNode.insertBefore(newP, codeEl.nextSibling);
        var nr = document.createRange();
        nr.setStart(newP, 0); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
      } else if (bqEl && !e.shiftKey) {
        // Exit blockquote: Enter escapes the box (new <p> after it) — never leaves a blank line inside
        var r = sel.getRangeAt(0); if (!r.collapsed) r.deleteContents();
        var newP = document.createElement('p');
        newP.appendChild(document.createElement('br'));
        if (bqEl.parentNode) bqEl.parentNode.insertBefore(newP, bqEl.nextSibling);
        var nr = document.createRange();
        nr.setStart(newP, 0); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
      } else if (bqEl && e.shiftKey) {
        // Stay inside the box: soft line break
        document.execCommand('insertLineBreak');
      } else {
        document.execCommand(e.shiftKey ? 'insertLineBreak' : 'insertParagraph');
      }
      if (typeof autoSave === 'function') autoSave();
    }
});

/* AUTO-SAVE */
let autoTimer=null;
let _tjAutoFirstAt = 0;   // when the current unsaved burst of edits began
function autoSave() {
  // Only real editing reaches here (input, paste, toolbar command, undo), which is
  // what makes this the signal that a blank editor is a deliberate clear rather
  // than an unpainted one — see the blank-overwrite guard in saveCurrentEntry.
  _tjUserEdited = true;
  _tjSetSync('syncing');
  const _now = Date.now();
  if (!_tjAutoFirstAt) _tjAutoFirstAt = _now;
  clearTimeout(autoTimer);
  // MAX WAIT. The 500ms debounce restarts on every keystroke, so a long
  // uninterrupted burst of typing reached neither localStorage nor the cloud until
  // the user paused — a crash or a closed lid in the middle of a paragraph lost all
  // of it. However long the burst runs, the entry is now persisted at least every 1.5s.
  // A very long page (pasted pictures: every save reads, compares and uploads
  // the whole thing, MBs at a time) saves on a longer rhythm, at least every 5s:
  // at 1.5s its saves were a steady stutter under the typing (2026-11-20).
  // The tab-hide flush (_tjPersistNow) still saves the last keystrokes.
  const _a = getActive(), _big = !!(_a && _a.data && typeof _a.data.html === 'string' && _a.data.html.length > 1500000);
  autoTimer = setTimeout(saveCurrentEntry, (_now - _tjAutoFirstAt >= (_big ? 5000 : 1500)) ? 0 : (_big ? 1200 : 500));
}
// Persist the current entry synchronously RIGHT NOW — see _bjPersistNow.
window._tjPersistNow = function() {
  try { clearTimeout(autoTimer); if (getActive()) saveCurrentEntry(); } catch(e) {}
  try { return _tjFbFlush(); } catch(e) {}
};
// Open an entry from outside (Notebook.open): what a click on its sidebar row
// does, then edit or view mode if asked. Waits for the entry to arrive from the
// server (a host may ask before the first load). Resolves false if it never does,
// or if a newer open call took over while it waited.
// Notebook.putPage: a host writes one page of its own (StudyOS's generated
// notes). A page the store lacks is made (in p.folder, else the folder on
// screen); one it has takes the new title, html, tags, folder and host data
// that are given, as an edit would: a new revision, saved and synced like any
// edit, out of the Trash if it was there. The page being edited is saved
// first and repainted after. A pinned page, or one that is not a plain page,
// is refused (null). Returns a copy of the page as stored.
window._tjPutEntry = function(p) {
  if (!p || !p.id || /[.\/~*\[\]]/.test(String(p.id)) || _tjIsPinned(p.id)) return null;
  return _tjWithPersonal(function() {
    var now = Date.now(), e = state.entries.find(function(x) { return x.id === p.id; });
    if (e && e.template !== 'page') return null;
    var open = !_tjHidden && state.activeId === p.id;
    if (open) { try { clearTimeout(autoTimer); saveCurrentEntry(); } catch (err) {} }
    if (!e) {
      e = { id: String(p.id), title: '', template: 'page', created: p.created || now, updated: now, tags: [], data: { html: '', attachments: [] }, rev: 0 };
      var f = p.folder !== undefined ? p.folder : _tjFolder;
      if (f != null && f !== '') e.folder = String(f);
      state.entries.unshift(e);
      // Made again on purpose: no longer a page this device purged.
      if (Array.isArray(state.deletedIds)) state.deletedIds = state.deletedIds.filter(function(id) { return id !== e.id; });
    } else if (p.folder !== undefined) {
      if (p.folder == null || p.folder === '') delete e.folder; else e.folder = String(p.folder);
    }
    if (p.title !== undefined) e.title = String(p.title == null ? '' : p.title);
    if (Array.isArray(p.tags)) e.tags = p.tags.map(String);
    if (p.data && typeof p.data.html === 'string') e.data = Object.assign({ attachments: [] }, e.data || {}, { html: p.data.html });
    if (p.host && typeof p.host === 'object') e.host = JSON.parse(JSON.stringify(p.host));
    if (e.trashed) { delete e.trashed; e.trashChangedAt = now; }
    e.updated = now; e.rev = (e.rev || 0) + 1; e._dirty = true;
    saveState(); renderSidebar();
    if (open) loadActiveEntry();
    _tjFbSaveEntry(e);
    var out = JSON.parse(JSON.stringify(e)); delete out._dirty; delete out._fbPushed;
    return out;
  });
};
// Notebook.pages / Notebook.page: the pages, read from outside (Neo answers
// questions about them). The personal journal's, even with OurJournal on
// screen. A page with its own lock, not opened in this session, is listed
// with locked: true and never gives its words.
function _tjPageMeta(e) {
  var locked = !!(window._tjGetLock && window._tjGetLock(e.id)) && !(window._tjIsUnlocked && window._tjIsUnlocked(e.id));
  return { id: e.id, title: e.title || '', template: e.template || 'page', folder: e.folder || null, tags: (e.tags || []).slice(),
    created: e.created || 0, updated: e.updated || 0, pinned: _tjIsPinned(e.id), locked: locked };
}
window._tjPages = function() {
  return _tjWithPersonal(function() { return state.entries.filter(function(e) { return e && !e.trashed; }).map(_tjPageMeta); });
};
window._tjGetPage = function(id) {
  return _tjWithPersonal(function() {
    var e = state.entries.find(function(x) { return x && x.id === id && !x.trashed; });
    if (!e) return null;
    var m = _tjPageMeta(e);
    if (!m.locked) m.data = JSON.parse(JSON.stringify(e.data || {}));
    return m;
  });
};
let _tjOpenSeq = 0;
window._tjOpenEntry = function(id, opts) {
  opts = opts || {};
  const seq = ++_tjOpenSeq;
  return new Promise(function(resolve) {
    var tries = 0;
    (function attempt() {
      if (seq !== _tjOpenSeq) { resolve(false); return; }
      // A page pinned since the mount (Notebook.pin) is made here, as the list would.
      if (_tjIsPinned(id) && !state.entries.some(function(x) { return x.id === id; })) _tjPinFirst();
      var e = state.entries.find(function(x) { return x.id === id && !x.trashed; });
      if (!e) { if (++tries < 80) setTimeout(attempt, 100); else resolve(false); return; }
      if (state.activeId !== id) { saveCurrentEntry(); _tjFbFlush(); state.activeId = id; renderSidebar(); loadActiveEntry(); }
      if (opts.edit !== undefined && !!opts.edit !== isEditMode) setEditMode(!!opts.edit);
      resolve(true);
    })();
  });
};
// Notebook.search / mode / exportPdf / openTrash / current: what the list's search box, the
// View/Edit switch, Export PDF and the Trash button do, asked from outside (TradeHub's Iris).
// The Trash opens to look: restoring or deleting there stays with whoever is at the screen.
window._tjControl = function(cmd, arg) {
  if (cmd === 'search') {
    var sb = document.getElementById('tj-search-box'); if (!sb) return false;
    sb.value = String(arg == null ? '' : arg); renderSidebar();
    try { sb.dispatchEvent(new Event('input')); } catch (e) {}
    return state.entries.filter(function(e) { return e && !e.trashed; }).length;
  }
  if (cmd === 'mode') { if (!getActive()) return false; if (!!arg !== isEditMode) setEditMode(!!arg); return isEditMode ? 'edit' : 'view'; }
  if (cmd === 'pdf') { var b = document.getElementById('tj-btn-export-pdf'); if (!b || !getActive() || typeof b.onclick !== 'function') return false; b.onclick(); return true; }
  if (cmd === 'trash') { if (!window._docxOpenTrash) return false; window._docxOpenTrash('tj'); return true; }
  if (cmd === 'current') {
    var e = getActive(), sb2 = document.getElementById('tj-search-box');
    return { id: e ? e.id : null, title: e ? (e.title || '') : null, mode: isEditMode ? 'edit' : 'view', search: sb2 ? sb2.value : '' };
  }
  return false;
};
document.getElementById('tj-entry-title-input').addEventListener('input', autoSave);
document.getElementById('tj-page-editor').addEventListener('input', autoSave);
// Journal Entries editor (contenteditable) — must listen for input to catch paste, typing, etc.
const _jeEdEl = document.getElementById('tj-je-editor');
if (_jeEdEl) _jeEdEl.addEventListener('input', autoSave);

/* KEYBOARD SHORTCUTS */
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault(); saveCurrentEntry();
  }
});

/* EDIT MODE */
let isEditMode = false;
function setEditMode(enabled) {
  isEditMode = enabled;
  const checkbox = document.getElementById('tj-btn-edit');
  checkbox.checked = enabled;
  const modeLabel = document.getElementById('tj-mode-label');
  if (modeLabel) {
    modeLabel.textContent = enabled ? 'EDIT' : 'VIEW';
    modeLabel.classList.toggle('edit-active', enabled);
  }
  const titleIn = document.getElementById('tj-entry-title-input');
  if (titleIn) titleIn.readOnly = !enabled;
  // Page editor
  const pgEd = document.getElementById('tj-page-editor');
  if (pgEd) pgEd.contentEditable = enabled ? 'true' : 'false';
  const pgTb = document.getElementById('tj-page-toolbar');
  if (pgTb) {
    const activeEntry = getActive();
    const isPage = activeEntry && activeEntry.template === 'page';
    if (enabled && isPage) pgTb.classList.add('edit-mode');
    else pgTb.classList.remove('edit-mode');
  }
  // Journal Entries editor
  const jeEd = document.getElementById('tj-je-editor');
  if (jeEd) jeEd.contentEditable = enabled ? 'true' : 'false';
  const jeTb = document.getElementById('tj-je-toolbar');
  if (jeTb) {
    const activeEntry = getActive();
    if (enabled && activeEntry && activeEntry.template === 'journal-entries') jeTb.classList.add('edit-mode');
    else jeTb.classList.remove('edit-mode');
  }
  // Sync bottom bar edit button label
  const bbEdit = document.getElementById('tj-bb-edit');
  if (bbEdit) bbEdit.textContent = enabled ? 'Done' : 'Edit';
  if (enabled && window._docxRefreshRulers) window._docxRefreshRulers('tj');
}

/* ── Fast touch response for all TJ toolbar controls ──
   iOS/iPadOS adds ~300ms delay to click/change events even with touch-action:manipulation
   on label elements. We intercept touchstart, act immediately, and preventDefault to
   stop the ghost click from double-firing. A simple flag guards each handler. */
(function() {
  function fastTouch(el, handler) {
    if (!el) return;
    var pending = false;
    el.addEventListener('touchstart', function(e) {
      e.preventDefault(); // kill 300ms delay + ghost click
      pending = true;
      handler.call(el, e);
    }, { passive: false });
    el.addEventListener('click', function(e) {
      if (pending) { pending = false; return; } // already handled by touchstart
      handler.call(el, e);
    });
  }

  /* Mode toggle label — touchstart fires setEditMode instantly */
  var modeLabel = document.querySelector('#tj-root .mode-toggle');
  if (modeLabel) {
    var pending = false;
    modeLabel.addEventListener('touchstart', function(e) {
      e.preventDefault();
      pending = true;
      var cb = document.getElementById('tj-btn-edit');
      cb.checked = !cb.checked;
      setEditMode(cb.checked);
    }, { passive: false });
    // Suppress the ghost click that would double-toggle
    modeLabel.addEventListener('click', function(e) {
      if (pending) { pending = false; e.preventDefault(); return; }
      // mouse click path — let change event on checkbox fire normally
    });
  }

  /* tj-btn-export-pdf */
  (function() {
    var tjExportBtn = document.getElementById('tj-btn-export-pdf');
    if (tjExportBtn) tjExportBtn.onclick = function() {
      var entry = getActive();
      if (!entry) { (window.uiAlert || window.alert)('No entry selected.'); return; }
      if (window._tjGetLock && window._tjGetLock(entry.id) && !(window._tjIsUnlocked && window._tjIsUnlocked(entry.id))) { return; }
      saveCurrentEntry();
      exportEntryAsPDF(getActive());
    };
  })();

  /* tj-fullscreen-btn */
  fastTouch(document.getElementById('tj-fullscreen-btn'), function() {
    var root = document.getElementById('tj-root');
    var isFs = root.classList.toggle('tj-fullscreen');
    var show = document.getElementById('tj-fs-icon-show');
    var hide = document.getElementById('tj-fs-icon-hide');
    if (show) show.style.display = isFs ? '' : 'none';
    if (hide) hide.style.display = isFs ? 'none' : '';
  });

  /* tj-new-entry-btn */
  fastTouch(document.getElementById('tj-new-entry-btn'), function() {
    document.getElementById('tj-new-entry-btn')._creating = true;
    document.getElementById('tj-template-modal').classList.add('open');
  });

  /* Bottom bar buttons */
  var tjBbEditBtn = document.getElementById('tj-bb-edit');
  fastTouch(tjBbEditBtn, function() {
    var checkbox = document.getElementById('tj-btn-edit');
    if (checkbox) {
      checkbox.checked = !checkbox.checked;
      setEditMode(checkbox.checked);
      tjBbEditBtn.textContent = checkbox.checked ? 'Done' : 'Edit';
    }
  });

  fastTouch(document.getElementById('tj-bb-new'), function() {
    document.getElementById('tj-new-entry-btn')._creating = true;
    document.getElementById('tj-template-modal').classList.add('open');
  });
})();

/* TOOLBAR — mouse/keyboard change handler (touchstart path handled above) */
document.getElementById('tj-btn-edit').addEventListener('change', function() { setEditMode(this.checked); });
// Escape closes the template picker (it only closed on X or a click outside).
document.addEventListener('keydown', function(e) {
  if (e.key !== 'Escape') return;
  var m = document.getElementById('tj-template-modal');
  if (!m || !m.classList.contains('open')) return;
  e.preventDefault(); e.stopPropagation();
  document.getElementById('tj-close-modal').click();
}, true);
document.getElementById('tj-close-modal').addEventListener('click', () => {
  document.getElementById('tj-new-entry-btn')._creating=false;
  document.getElementById('tj-template-modal').classList.remove('open');
});
// One template on screen (OurJournal: Page): + makes a page straight away.
new MutationObserver(function () {
  var m = document.getElementById('tj-template-modal');
  if (!m.classList.contains('open')) return;
  var cards = Array.prototype.filter.call(m.querySelectorAll('.template-card'), function (c) { return getComputedStyle(c).display !== 'none'; });
  if (cards.length === 1) cards[0].click();
}).observe(document.getElementById('tj-template-modal'), { attributes: true, attributeFilter: ['class'] });
document.getElementById('tj-template-modal').addEventListener('click', e => {
  if (e.target === document.getElementById('tj-template-modal')) {
    document.getElementById('tj-new-entry-btn')._creating=false;
    document.getElementById('tj-template-modal').classList.remove('open');
    return;
  }
  const card=e.target.closest('.template-card'); if (!card) return;
  const tmpl=card.dataset.template;
  document.getElementById('tj-template-modal').classList.remove('open');
  document.getElementById('tj-new-entry-btn')._creating=false;
  // Always create a new entry — never mutate/wipe the current one. Flush the entry
  // we're leaving BEFORE createEntry reschedules the debounce onto the new one.
  saveCurrentEntry(); _tjFbFlush(); createEntry(tmpl); saveState(); renderSidebar(); loadActiveEntry();
  setEditMode(true);
});
document.getElementById('tj-new-entry-btn').addEventListener('click', () => {
  document.getElementById('tj-new-entry-btn')._creating=true;
  document.getElementById('tj-template-modal').classList.add('open');
});
document.getElementById('tj-search-box').addEventListener('input', renderSidebar);
// The search box's clear button: shown only while there is text; one click
// empties it, re-lists every entry and leaves the cursor in the box.
(function() {
  var box = document.getElementById('tj-search-box'), x = document.getElementById('tj-search-clear');
  if (!box || !x) return;
  var sync = function() { x.hidden = !box.value; };
  box.addEventListener('input', sync);
  // Code that empties the box (a folder change, OurJournal) sets .value and
  // fires nothing: re-check whenever the list redraws.
  new MutationObserver(sync).observe(document.getElementById('tj-entries-list'), { childList: true });
  box.addEventListener('keydown', function(e) { if (e.key === 'Escape' && box.value) { e.preventDefault(); e.stopPropagation(); box.value = ''; sync(); renderSidebar(); } });
  x.addEventListener('pointerdown', function(e) { e.preventDefault(); });   // keep the box focused
  x.addEventListener('click', function() { box.value = ''; sync(); renderSidebar(); box.focus(); });
})();

loadState(); purgeExpiredTrash();
// Mounted on a folder: open that folder's page, not the last one open anywhere.
if (_tjFolder !== null && !_tjInFolder(getActive())) state.activeId = _tjFirstLive();
renderSidebar(); loadActiveEntry(); setEditMode(false);

// Notebook.folder(key, id): show folder id (null: every page). The page being
// edited is saved first; the folder's last open page (or its first) opens.
window._tjSetFolder = function(folder) {
  folder = (folder == null || folder === '') ? null : String(folder);
  if (folder === _tjFolder) return true;
  if (_tjIsOJ()) _tjOJLeave();
  try { saveCurrentEntry(); } catch (e) {}
  try { _tjFbFlush(); } catch (e) {}
  if (_tjFolder !== null && state.activeId) _tjFolderActive[_tjFolder] = state.activeId;
  _tjFolder = folder; _tjCfg.folder = folder;
  var sb = document.getElementById('tj-search-box'); if (sb) sb.value = '';
  var back = folder !== null && _tjFolderActive[folder];
  if (back && state.entries.some(function(e) { return e.id === back && !e.trashed; })) state.activeId = back;
  else if (!getActive() || getActive().trashed || !_tjInFolder(getActive())) state.activeId = _tjFirstLive();
  renderSidebar(); loadActiveEntry();
  return true;
};

/* ── OurJournal tab ──────────────────────────────────────────────────────────
 * Sits first in the sidebar's rail (OurJournal · Journal). The rail module
 * (MJDocsUI) builds that rail, so the tab is added when the rail appears; until
 * then a stand-in rail carries it. Choosing the Journal button always returns
 * to Tony's own journal first. */
function _tjModeUI() {
  var on = _tjIsOJ();
  var root = document.getElementById('tj-root');
  if (root) root.classList.toggle('oj-on', on);
  var nav = document.getElementById('mjd-nav');
  if (nav) {
    if (on) {
      // OurJournal lists natively, like the Journal tab — never under #mjd-panel.
      var panel = document.getElementById('mjd-panel');
      var pages = nav.querySelector('[data-sec="pages"]');
      if (panel && panel.classList.contains('on') && pages) { _tjRailBusy = true; try { pages.click(); } finally { _tjRailBusy = false; } }
      nav.querySelectorAll('[data-sec]').forEach(function(b) { b.classList.remove('on'); });
    } else if (!nav.querySelector('[data-sec].on')) {
      var pg = nav.querySelector('[data-sec="pages"]'); if (pg) pg.classList.add('on');
    }
  }
  document.querySelectorAll('#tj-root .oj-tab').forEach(function(b) {
    var mine = b.getAttribute('data-oj') === '1';
    b.classList.toggle('on', mine === on);
    b.setAttribute('aria-selected', mine === on ? 'true' : 'false');
  });
  var sb = document.getElementById('tj-search-box');
  if (sb) sb.placeholder = on ? 'Search OurJournal…' : 'Search entries…';
}
var _tjRailBusy = false;
function _tjOJEnter() {
  if (_tjIsOJ() || !window.OJ) return;
  if (window._tjCloudMode && window.MJDocsUI && window.MJDocsUI.release) { try { window.MJDocsUI.release(); } catch (e) {} }
  try { saveCurrentEntry(); } catch (e) {}
  try { _tjFbFlush(); } catch (e) {}
  _tjPersonal = state;
  _tjOJState = window.OJ.state('tj');
  state = _tjOJState;
  var sb = document.getElementById('tj-search-box'); if (sb) sb.value = '';
  window.OJ.enter('tj');
  _tjModeUI();
  renderSidebar(); loadActiveEntry();
}
function _tjOJLeave() {
  if (!_tjIsOJ()) return;
  try { saveCurrentEntry(); } catch (e) {}
  state = _tjPersonal; _tjPersonal = null;
  if (window.OJ) window.OJ.leave('tj');
  var sb = document.getElementById('tj-search-box'); if (sb) sb.value = '';
  if (state.activeId && !state.entries.some(function(e) { return e.id === state.activeId && !e.trashed; })) {
    state.activeId = _tjFirstLive();
  }
  _tjModeUI();
  renderSidebar(); loadActiveEntry();
}
window._tjOJ = { enter: _tjOJEnter, leave: _tjOJLeave, active: _tjIsOJ };
(function() {
  if (!window.OJ || !_tjFeat.ourjournal) return;
  _tjOJState = window.OJ.register('tj', {
    shown: function() { return _tjIsOJ(); },
    render: function() { if (_tjIsOJ()) renderSidebar(); },
    reload: function() { if (_tjIsOJ()) loadActiveEntry(); },
    editor: function() { return document.getElementById('tj-page-editor'); },
    pageOwned: function(id) { var e = _tjIsOJ() && !window._tjCloudMode ? getActive() : null; return !!(e && e.id === id && e.template === 'page' && _tjDomOwner === id); },
    titleInput: function() { return document.getElementById('tj-entry-title-input'); },
    setSync: function(st) { if (_tjIsOJ()) _tjSetSync(st); },
    rebind: function(ed) { ed.querySelectorAll('.pg-img-wrap').forEach(_pgBindImgWrap); },
    pageSetup: function() { if (window._docxApplyPageSetup) window._docxApplyPageSetup('tj'); }
  });
  var ICON_OJ = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.6"/><path d="M15.5 14.2c3 .2 5.5 2.6 5.5 5.8"/></svg>';
  var ICON_J = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2.5Z"/><path d="M8 7h7"/></svg>';
  function onTab(ev) {
    var b = ev.target.closest('.oj-tab'); if (!b) return;
    if (b.getAttribute('data-oj') === '1') {
      // If #mjd-panel is showing, come back to the native list first, then go shared.
      var pages = document.querySelector('#mjd-nav [data-sec="pages"]');
      var panel = document.getElementById('mjd-panel');
      if (pages && panel && panel.classList.contains('on')) { _tjRailBusy = true; try { pages.click(); } finally { _tjRailBusy = false; } }
      _tjOJEnter();
    } else _tjOJLeave();
  }
  function standIn() {
    var side = document.getElementById('tj-sidebar'), nb = document.getElementById('tj-new-entry-btn');
    if (!side || !nb || document.getElementById('tj-oj-rail') || document.getElementById('mjd-nav')) return;
    var rail = document.createElement('div');
    rail.id = 'tj-oj-rail'; rail.className = 'oj-rail'; rail.setAttribute('role', 'tablist');
    rail.innerHTML = '<button class="oj-tab" data-oj="1" role="tab" title="OurJournal — shared with Veda">' + ICON_OJ + '<span class="oj-lbl">OurJournal</span></button>' +
                     '<button class="oj-tab" data-oj="0" role="tab" title="MyJournal — your own entries">' + ICON_J + '<span class="oj-lbl">MyJournal</span></button>';
    side.insertBefore(rail, nb);
    rail.addEventListener('click', onTab);
  }
  function intoMjd() {
    var nav = document.getElementById('mjd-nav');
    var rail = nav && nav.querySelector('.mjd-rail');
    if (!rail || rail.querySelector('.oj-tab')) return !!rail;
    var own = document.getElementById('tj-oj-rail'); if (own) own.remove();
    var b = document.createElement('button');
    b.className = 'mjd-rail-btn oj-tab';
    b.setAttribute('data-oj', '1'); b.setAttribute('role', 'tab');
    b.title = 'OurJournal — shared with Veda';
    b.innerHTML = ICON_OJ + '<span class="mjd-lbl">OurJournal</span>';
    rail.insertBefore(b, rail.firstChild);
    rail.classList.add('oj-has-tab');
    // Beside OurJournal, the own-entries tab says whose it is (Tony, 2026-10-13).
    var own_lbl = rail.querySelector('[data-sec="pages"] .mjd-lbl'); if (own_lbl) own_lbl.textContent = 'MyJournal';
    b.addEventListener('click', onTab);
    // The Journal button is Tony's own: leave OurJournal before the rail
    // acts on the click (capture phase).
    nav.addEventListener('click', function(ev) {
      if (_tjRailBusy || ev.target.closest('.oj-tab')) return;
      if (ev.target.closest('[data-sec]') && _tjIsOJ()) _tjOJLeave();
    }, true);
    _tjModeUI();
    return true;
  }
  standIn();
  if (!intoMjd()) {
    var side = document.getElementById('tj-sidebar');
    if (side && window.MutationObserver) {
      var mo = new MutationObserver(function() { if (intoMjd()) mo.disconnect(); });
      mo.observe(side, { childList: true, subtree: true });
    }
  }
  _tjModeUI();
  if (window.OJ.wasOn('tj')) _tjOJEnter();
})();

/* ── MOBILE UI LOGIC ─────────────────────────────────────────────── */
var tjIsMobile = false;

function tjCheckMobile() {
  // The phone/tablet shell's breakpoint (notebook.css, core/mobile.js): up to
  // 900px the entry list is a screen of its own, closed by opening an entry.
  tjIsMobile = window.innerWidth <= 900;
}
tjCheckMobile();
window.addEventListener('resize', tjCheckMobile);

/* Hamburger: toggle sidebar */
var tjHamburger = document.getElementById('tj-hamburger');
var tjBackdrop = document.getElementById('tj-sidebar-backdrop');
var tjSidebar = document.getElementById('tj-sidebar');
// One place that owns drawer state. The root class is what lifts #tj-root above
// the body-level #tony-app-nav (z-index 10001) — without it the app header
// paints on top of the open drawer instead of being covered by its scrim.
function tjSetDrawer(open) {
  if (!tjSidebar || !tjBackdrop) return;
  tjSidebar.classList.toggle('tj-open', open);
  tjBackdrop.classList.toggle('tj-open', open);
  var root = document.getElementById('tj-root');
  if (root) root.classList.toggle('tj-drawer-open', open);
  document.body.classList.toggle('tj-drawer-open', open);
  // The host hears it (Notebook README, "Drawers"): a phone host with its own
  // drawer closes that one, so the two never lie on top of each other.
  try { window.dispatchEvent(new CustomEvent('notebook-drawer', { detail: { key: 'tj', open: !!open } })); } catch (e) {}
}
window._tjSetDrawer = tjSetDrawer;
if (tjHamburger) {
  tjHamburger.addEventListener('click', function() {
    tjSetDrawer(!tjSidebar.classList.contains('tj-open'));
  });
}
if (tjBackdrop) {
  tjBackdrop.addEventListener('click', function() { tjSetDrawer(false); });
}

/* Close sidebar after entry selected on mobile */
var _origRenderSidebar = renderSidebar;
renderSidebar = function() {
  _origRenderSidebar();
  // Re-attach click handlers to close sidebar on mobile
  document.querySelectorAll('#tj-entries-list .entry-item').forEach(function(el) {
    el.addEventListener('click', function() {
      if (tjIsMobile) tjSetDrawer(false);
    });
  });
};

/* Sync mobile title input with desktop title input */
var tjMobileTitle = document.getElementById('tj-mobile-title');
var tjDesktopTitle = document.getElementById('tj-entry-title-input');
if (tjMobileTitle && tjDesktopTitle) {
  tjMobileTitle.addEventListener('input', function() {
    tjDesktopTitle.value = this.value;
    autoSave();
  });
}

/* Patch loadActiveEntry to sync mobile title */
var _origLoadActive = loadActiveEntry;
loadActiveEntry = function() {
  _origLoadActive();
  if (tjMobileTitle) {
    var entry = getActive();
    tjMobileTitle.value = entry ? (entry.title || '') : '';
  }
};


/* iOS: prevent bounce scroll inside content area */
var tjContent = document.getElementById('tj-content-area');
if (tjContent) {
  tjContent.addEventListener('touchmove', function(e) {
    e.stopPropagation();
  }, { passive: true });
}

/* ── PDF EXPORT ── */
/* tj-btn-export-pdf handled by fastTouch above */

// The saved PDF is named after the printed page's <title>, so that title carries the
// filename (underscored, illegal characters removed) rather than the entry title itself.
function _tjPdfName(t) {
  return window._pdfFileName ? window._pdfFileName(t) : (t || 'Untitled_Entry');
}

function _tjOpenPrintBlob(htmlStr) {
  // Use a hidden iframe inside the current page — never blocked by popup blockers
  var iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;border:none;';
  document.body.appendChild(iframe);
  var doc = iframe.contentDocument || iframe.contentWindow.document;
  doc.open();
  doc.write(htmlStr);
  doc.close();
  var printed = false;
  function go() {
    if (printed) return; printed = true;
    // Some browsers seed the "Save as PDF" filename from the printed frame's title and
    // others from the host page's, so wear both while the dialog is being built.
    var hostTitle = document.title, frameTitle = '';
    try { frameTitle = (iframe.contentDocument && iframe.contentDocument.title) || ''; } catch (e) {}
    if (frameTitle) { try { document.title = frameTitle; } catch (e) {} }
    try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch (e) {}
    setTimeout(function() {
      try { document.title = hostTitle; } catch (e) {}
      try { document.body.removeChild(iframe); } catch (e) {}
    }, 2000);
  }
  // Wait for KaTeX CSS/JS + web fonts so rendered math prints accurately (item 8); hard fallback at 4s.
  iframe.onload = function() {
    var d = iframe.contentDocument;
    var fonts = (d && d.fonts && d.fonts.ready) ? d.fonts.ready : Promise.resolve();
    Promise.resolve(fonts).then(function() { setTimeout(go, 250); });
  };
  setTimeout(go, 4000);
}

function exportEntryAsPDF(entry) {
  var title = entry.title || 'Untitled Entry';
  var date = new Date(entry.updated || entry.created).toLocaleDateString('en-US', { year:'numeric', month:'long', day:'numeric' });

  // Text-based templates: build styled HTML print page
  var bodyHTML = '';
  if (entry.template === 'page') {
    bodyHTML = '<div class="page-content">' + (window._docxPdfBlackText ? window._docxPdfBlackText(entry.data.html || '') : (entry.data.html || '')) + '</div>';
  } else if (entry.template === 'journal-entries') {
    var activeKey = entry.data.activeDateKey;
    var dateLabel = '';
    if (activeKey) {
      var parts = activeKey.split('-');
      if (parts.length === 3) {
        var d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
        dateLabel = d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
      } else {
        dateLabel = activeKey;
      }
    }
    var pageHtml = (activeKey && entry.data.dates && entry.data.dates[activeKey]) ? (entry.data.dates[activeKey].html || '') : '';
    bodyHTML = (dateLabel ? '<div class="je-date-label">' + _tjEsc(dateLabel) + '</div>' : '')
      + '<div class="page-content">' + pageHtml + '</div>';
  }

  var html = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>' + _tjEsc(_tjPdfName(title)) + '</title><style>'
    + 'body{font-family:Georgia,serif;max-width:750px;margin:32px auto;color:#1a1a2e;font-size:14px;line-height:1.7;padding:0 24px;}'
    + 'h1{font-size:22px;font-weight:700;margin:0 0 6px;color:#1a1a1d;}'
    + '.meta{font-size:11px;color:#888;font-family:sans-serif;margin-bottom:20px;}'
    + '.section{margin-bottom:18px;}'
    + '.section-label{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px;color:#6b6b73;margin-bottom:6px;font-family:sans-serif;border-bottom:1px solid #e4e4e8;padding-bottom:4px;}'
    + '.section-body{white-space:pre-wrap;word-break:break-word;}'
    + '.page-content{line-height:1.7;}'
    + 'table{border-collapse:collapse;width:100%;margin:10px 0;}th,td{border:1px solid #dcdce0;padding:6px 10px;text-align:left;}th{background:#f5f5f7;}'
    + 'ul.docx-checklist{list-style:none;padding-left:8px;}li.docx-cl-item{list-style:none;}.docx-cl-box{margin-right:8px;}li.docx-cl-item.done .docx-cl-text{text-decoration:line-through;opacity:.6;}'
    + 'hr.docx-pagebreak{page-break-after:always;break-after:page;border:none;margin:0;}'
    + '.je-date-label{font-family:sans-serif;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px;color:#6b6b73;margin-bottom:14px;}'
    + 'hr{border:none;border-top:1px solid #e4e4e8;margin:20px 0;}'
    + '@media print{body{margin:0;padding:16px;}}'
    + '</style>'
    + ((entry.template === 'page' && window._docxExportPageCss) ? '<style>' + window._docxExportPageCss('tj') + '</style>' : '')
    + (/docx-math/.test(bodyHTML) && window._docxExportMathHead ? window._docxExportMathHead() : '')
    + '</head><body>'
    + '<h1>' + _tjEsc(title) + '</h1>'
    + '<div class="meta">' + _tjEsc(date)
    + '</div><hr/>'
    + bodyHTML
    + (/docx-math/.test(bodyHTML) && window._docxExportMathScript ? window._docxExportMathScript() : '')
    + '</body></html>';

  _tjOpenPrintBlob(html);
}

function _tjEsc(s) {
  return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}


// ══════════════════════════════════════════
// TJ LOCK SYSTEM → Guardian
// ══════════════════════════════════════════
// A locked entry is a Guardian lock (Guardian/guardian.js, docs/Guardian/README.md):
// id 'tj:<entryId>', worker record jlock:tj:<entryId>. Guardian owns the screens,
// passwords, biometrics and hint/reset mail. This block only keeps entry.lock —
// the synced "this entry is locked" marker the sidebar and the load/save guards
// read without a network call — and the pane that covers a locked entry's editor.
(function() {
  var G = window.Guardian;
  var lockBtn = document.getElementById('tj-btn-lock');
  var mobileLockBtn = document.getElementById('tj-mobile-lock-btn');
  var pane = document.getElementById('tj-locked-pane');

  function tlEntry(id) { return state.entries.find(function(e) { return e.id === id; }); }
  function tlGetLock(id) { var e = tlEntry(id); return (e && e.lock) ? e.lock : null; }
  function gid(id) { return 'tj:' + id; }
  // Declare the entry's lock to Guardian (idempotent; keeps the label current).
  function tlDefine(id) {
    var e = tlEntry(id);
    return G.define(gid(id), {
      journal: 'tj', entryId: id, kind: 'entry', owner: 'tony',
      label: (e && e.title) || 'Untitled entry', appName: 'MyJournal',
      // First sight on this device: the old per-entry unlock marker decides.
      legacy: {
        locked: function() { return !!tlGetLock(id); },
        open: G.legacy.marker('tj_', id, (tlGetLock(id) || {}).v || 0, 'tj').open,
        bio: G.legacy.marker('tj_', id, (tlGetLock(id) || {}).v || 0, 'tj').bio
      },
      onChange: function(_g, what) {
        var en = tlEntry(id); if (!en) return;
        if (what === 'remove') delete en.lock;
        else en.lock = { locked: true, v: Date.now() };
        en.updated = Date.now();
        saveState();
        tlUpdateLockBtn(); try { renderSidebar(); } catch (e) {}
      },
      // Locked here again (lock now, or a new password elsewhere): reload the
      // entry so the load guard blanks its editor behind the pane.
      onBlock: function() { if (state.activeId === id) { try { loadActiveEntry(); } catch (e) { tlCheckEntry(); } } }
    });
  }
  function tlIsUnlocked(id) { return !tlGetLock(id) || G.isUnlocked(tlDefine(id)); }

  function tlShowPane(show) { if (pane) pane.style.display = show ? 'flex' : 'none'; }
  function tlOpened(id) {
    tlShowPane(false); tlUpdateLockBtn();
    try { loadActiveEntry(); renderSidebar(); } catch (e) {}
  }
  // Ask for the active entry's password (Cancel leaves the pane over it).
  function tlAsk() {
    var entry = getActive(); if (!entry || !tlGetLock(entry.id)) return;
    var id = entry.id;
    G.gate(tlDefine(id)).then(function(ok) {
      // The server reported no lock: the marker was stale (deleted + re-synced).
      if (ok && G.status(gid(id)).hasLock === false && tlGetLock(id)) { var en = tlEntry(id); delete en.lock; en.updated = Date.now(); saveState(); }
      if (ok && state.activeId === id) tlOpened(id);
    });
  }
  pane && pane.querySelector('button') && pane.querySelector('button').addEventListener('click', tlAsk);

  function tlManage() {
    var entry = getActive(); if (!entry) return;
    var id = entry.id;
    G.manage(tlDefine(id)).then(function() { if (state.activeId === id) tlCheckEntry(); });
  }

  function tlUpdateLockBtn() {
    var entry = getActive();
    if (!entry || !_tjFeat.locks || _tjIsPinned(entry.id)) {
      lockBtn.style.display = 'none';
      if (mobileLockBtn) mobileLockBtn.style.display = 'none';
      return;
    }
    lockBtn.style.display = '';
    if (mobileLockBtn) mobileLockBtn.style.display = '';
    var lock = tlGetLock(entry.id);
    if (lock) {
      lockBtn.classList.add('locked');
      lockBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
      lockBtn.setAttribute('aria-label', 'Entry locked: manage its lock');
      // Class, not an inline colour — the unlocked branch used to clear the
      // inline colour and fall back to the UA's black buttontext.
      if (mobileLockBtn) { mobileLockBtn.innerHTML = TNI.lock; mobileLockBtn.classList.add('tl-locked'); mobileLockBtn.style.color = ''; }
    } else {
      lockBtn.classList.remove('locked');
      lockBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.75-1.4"/></svg>';
      lockBtn.setAttribute('aria-label', 'Lock this entry');
      if (mobileLockBtn) { mobileLockBtn.innerHTML = TNI.unlock; mobileLockBtn.classList.remove('tl-locked'); mobileLockBtn.style.color = ''; }
    }
  }
  lockBtn && lockBtn.addEventListener('click', tlManage);
  mobileLockBtn && mobileLockBtn.addEventListener('click', tlManage);

  // Gate the active entry: a locked entry this device has not opened shows the
  // pane (never its content) and asks.
  function tlCheckEntry() {
    var entry = getActive();
    tlUpdateLockBtn();
    if (!entry || !tlGetLock(entry.id)) { tlShowPane(false); return; }
    if (!tlIsUnlocked(entry.id)) {
      tlShowPane(true);
      if (!G.isOpen()) tlAsk();
    } else {
      tlShowPane(false);
    }
  }

  // Run the lock check after every entry load.
  var _origLoadActive = loadActiveEntry;
  loadActiveEntry = function() {
    _origLoadActive.apply(this, arguments);
    tlCheckEntry();
  };
  // …and right now, so an entry loaded before this patch is gated too.
  tlCheckEntry();

  // Lock badges in the sidebar.
  var _origRenderSidebar = renderSidebar;
  renderSidebar = function() {
    _origRenderSidebar.apply(this, arguments);
    document.querySelectorAll('#tj-entries-list .entry-item').forEach(function(div) {
      var id = div.dataset.entryId;
      if (!id) return;
      var titleEl = div.querySelector('.entry-item-title');
      if (!titleEl) return;
      var existing = titleEl.querySelector('.tl-badge');
      if (existing) existing.remove();
      if (tlGetLock(id)) {
        var badge = document.createElement('span');
        badge.className = 'tl-badge';
        badge.innerHTML = TNI.lock;
        titleEl.appendChild(badge);
      }
    });
  };

    // Resolves '' (no password needed), the verified password, or null (cancelled).
  window._tjLockDeleteAsk = function(id) {
    if (!tlGetLock(id)) return Promise.resolve('');
    var g = tlDefine(id);
    if (G.isUnlocked(g)) return Promise.resolve('');
    return G.verify(g, { title: 'Delete entry', message: 'This entry is locked. Enter its password to delete it.' });
  };
  // The entry is gone: drop its lock here, and on the server when the password is known.
  window._tjLockForget = function(id, pw) { return G.forget(gid(id), pw || undefined); };

  window._tjLockCheck = tlCheckEntry;
  window._tjLockUpdateBtn = tlUpdateLockBtn;
  window._tjGetLock = tlGetLock;
  window._tjIsUnlocked = tlIsUnlocked;
})();

// ── TJ THEME TOGGLE ──────────────────────────────────────────────────
(function() {

  function tjApplyTheme() {
    var titleEl = document.getElementById('tj-nav-title');
    var mark = titleEl && titleEl.querySelector('.suite-title');
    if (mark) mark.classList.add('th-wordmark');
  }


  window._tjApplyTheme = tjApplyTheme;
  document.addEventListener('DOMContentLoaded', tjApplyTheme);
})();

})();

// The DOCX editor config for this app (core/docx.js reads Notebook.docxApps).
Notebook.registerDocx('tj', {
  root: 'tj-root', lightClass: 'tj-light',
  ctxs: [
    // Both rich-text templates run the same editor: the Page template, and the
    // Journal Entries template (one docx context per date-tabbed editor).
    { ed: 'tj-page-editor', tb: 'tj-page-toolbar', wrap: 'tj-page-editor-wrap', area: 'tj-page-area', img: 'tj-page-img-file', md: 'tj-pt-md' },
    { ed: 'tj-je-editor',   tb: 'tj-je-toolbar',   wrap: 'tj-je-editor-wrap',   area: 'tj-je-area',   img: 'tj-je-img-file',   md: 'tj-je-pt-md' }
  ],
  mainToolbar: 'tj-toolbar', syncPill: 'tj-sync-pill', newBtn: 'tj-new-entry-btn',
  exportBtn: 'tj-btn-export-pdf', sidebarBtn: 'tj-fullscreen-btn', trashAPI: '_tjTrashAPI',
  aiProfile: 'tony', bindImg: '_tjBindImg',
  name: 'MyJournal', side: 'tony'
});

/* ══════════════════════════════════════════════════════════════════════════
     MyJournal sidebar rail  (Tony's MyJournal only)
     Brainstorm Journal (#bj-root, Veda's profile) is not touched by any of this.

     The rail at the top of MyJournal's sidebar. It holds one Journal button;
     OurJournal adds its own tab to it (see _tjModeUI / intoMjd), so the rail,
     #mjd-panel, the [data-sec="pages"] button and MJDocsUI.release must stay.
     ══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.MJDocsUI) return;
  // The rail exists for OurJournal's tab; a host without OurJournal has no rail.
  var _cfg = (window.Notebook && window.Notebook.mounts && window.Notebook.mounts.tj) || {};
  if (_cfg.features && _cfg.features.ourjournal === false) return;

  // MyJournal and OurJournal still read this flag. Nothing sets it any more.
  window._tjCloudMode = false;
  // What the removed rail features left in localStorage is swept by sweep.js
  // (cleanup-rules.json, item mjd-rail-leftovers).

  var ICON_J = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><path d="M8 7h7"/><path d="M8 11h7"/><path d="M8 15h4"/></svg>';
  function el(id) { return document.getElementById(id); }

  function buildNav() {
    var sidebar = el('tj-sidebar');
    if (!sidebar || el('mjd-nav')) return;

    var nav = document.createElement('div');
    nav.id = 'mjd-nav';
    nav.innerHTML =
      '<div class="mjd-rail" role="tablist">' +
        '<button class="mjd-rail-btn" data-sec="pages" title="MyJournal">' + ICON_J + '<span class="mjd-lbl">Journal</span></button>' +
      '</div>';
    sidebar.insertBefore(nav, el('tj-new-entry-btn'));

    var panel = document.createElement('div');
    panel.id = 'mjd-panel';
    var list = el('tj-entries-list');
    list.parentNode.insertBefore(panel, list.nextSibling);

    nav.addEventListener('click', function (e) {
      if (e.target.closest('[data-sec]')) setSection('pages');
    });
    setSection('pages');
  }

  // Journal is the only section left.
  function setSection() {
    document.querySelectorAll('#mjd-nav [data-sec]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-sec') === 'pages');
    });
  }

  // MyJournal and OurJournal call this when they take the editor back. There
  // is nothing left to release, so it only clears the flag.
  function releaseEditor() {
    window._tjCloudMode = false;
  }

  function boot() {
    if (!el('tj-sidebar')) return;
    buildNav();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  // MyJournal is created lazily on first open in some paths; retry once the app
  // is actually shown so the nav is never missing.
  var _origShow = window.showTonyJournal;
  if (typeof _origShow === 'function') {
    window.showTonyJournal = function () {
      var r = _origShow.apply(this, arguments);
      setTimeout(boot, 0);
      return r;
    };
  }

  window.MJDocsUI = { section: setSection, release: releaseEditor };
})();

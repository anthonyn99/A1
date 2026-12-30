# Notebook

The journals as one program: **MyJournal** (Tony), **Brainstorm Journal** (Veda),
**OurJournal** (shared), and the DOCX page editor they all use. It has no page of its
own. A program (a *host*) loads it and mounts an app into itself. It is built once, in
`Notebook/`, and every host runs those same files. A change there reaches every host
at once, so don't copy its code into a program.

**Two sides: T's Notebook and V's Notebook (named 2026-10-28).** A host names a
side, not an app, and every program says which side it mounted:

| Side | Mount | Header | Its line in an instance | app / key / store |
|---|---|---|---|---|
| **T's Notebook** (Tony) | `Notebook.mount({ profile: 'tony' })` | T's Notebook | Editing in T's Notebook | myjournal / `tj` / `tony_journal` |
| **V's Notebook** (Veda) | `Notebook.mount({ profile: 'veda' })` | V's Notebook | Editing in V's Notebook | brainstorm / `bj` / `journal` |

- `Notebook.side('tony')` gives `{ profile, name: "T's Notebook", editing: "Editing in T's Notebook" }`.
  A host that labels the editor itself (Everwell's bar) takes the words from
  here, never types them.
- Every instance shows its side's line beside the page title by itself.
  `sideNote: false` leaves it out (a host showing its own); `done.note` replaces it.
- Every mounted root carries `data-notebook-side="tony"` / `"veda"`, and its
  `aria-label` is the side's name.
- The names live once, in `PROFILES` in `notebook.js` (`Notebook.profiles`).

**The two sides are the same program.** Both sidebars are **OurJournal** and
**MyJournal**; the editor, its ribbon and menus, locks, AI tools and every other
feature are the same. What differs is only: the header (T's / V's Notebook) and
the colours and fonts. Since 2026-11-17 both sides and OurJournal have ONE
template, **Page** (Tony's Journal Entries stays until he retires it), and
Veda's tags are gone; see "Page only" below. Code, ids and data
keep the old `tj` / `bj` and Brainstorm names. The older `{ app, key, store }`
form still mounts, but nothing uses it; write new hosts with `profile`.

An **instance** (a program's own documents) is either side with its own key
and store: `{ profile: 'tony', key, store, ... }` or `{ profile: 'veda', key,
store, ... }` (2026-10-27). Both take the same options (below) and give the
same API (`Notebook.open`, `attach` / `detach`, `cfg.entries()`). A Veda
instance is her app (`apps/brainstorm.js`, rewritten by `rewriteBj`) in her
look: her colours, IBM Plex Mono, her purple hover glow; her
fonts load if the host has none, and index's header (TaskHub, Gita, App Lock)
is left out. Both sides' instances save through the same store template
(core/fb.js `@nb-store`).

| Host | Side | key | Store (`dashboards/…`) | Mode |
|---|---|---|---|---|
| index.html, Tony | T's Notebook | `tj` | `tony_journal` | overlay (native) |
| index.html, Veda | V's Notebook | `bj` | `journal` | overlay (native) |
| tradehub.html, Playbook (A1-Priv) | T's Notebook | `pb` | `tradehub_playbook` | inline (instance) |
| tradehub.html, Control's prompts (A1-Priv) | T's Notebook | `prm` | `tradehub_prompts` | inline (instance, no sidebar) |
| everwell.html, notes (A1-Priv) | T's Notebook | `ewn` | `everwell_notes` | inline (instance, `done`: Done beside the title; its own bar only while opening) |
| V1/studyos.html, Quick Notes + every Notes module (A1) | V's Notebook | `stn` | `studyos_notebook` | inline (instance, one folder per place; [../V1/notebook.md](../V1/StudyOS/notebook.md)) |
| V1/tradeboard.html, Strats (A1) | V's Notebook | `vtb` | `tradeboard_strats` | inline (instance; [../V1/notebook.md](../V1/StudyOS/notebook.md)) |

Plan and history: [plan.md](plan.md).

## What reaches which program

Every feature added, removed or changed in Notebook reaches every program that
mounts it, on its next load. Nothing in a host has to change. This is the rule:

| Change in | Reaches |
|---|---|
| `core/` (the DOCX editor, OurJournal, boards, md, the Firestore layer), `notebook.css` | every journal in every host: MyJournal, Brainstorm, OurJournal, every instance |
| `apps/myjournal.*` | Tony's journal and every Tony instance (Playbook, Everwell notes, any later one) |
| `apps/brainstorm.*` | Veda's journal and every Veda instance |

- **Build features in Notebook, never in a host.** A host only loads, mounts and
  configures. A feature written into a host reaches only that host.
- **A program leaves a feature out only through its mount config:** `features`
  (`ourjournal`, `locks`, `sidebar`), `templates`, `pinned`. A feature that some program
  should not get needs a `features` switch in Notebook, defaulting to on, so
  every other program still gets it.
- **Both sides get every feature.** A feature built in `core/` reaches both; one
  built in `apps/myjournal.*` must be built in `apps/brainstorm.*` too (and the
  other way round), since the sides differ only in header, look and Veda's
  templates (above). Never change how Veda's side looks unless asked. The mount contract
  (features, pinned, onSave, onReady, entries, open) is the one exception: it is
  in both apps, and `tests/live/notebook-host.live.js` runs it on both.
- **The cache can't hold a change back.** Hosts load Notebook with a `?v=` hash of
  this folder, and the pre-commit hook rewrites it in every host, A1-Priv's
  included, whenever Notebook changes. `tests/notebook-wiring.test.js` fails on
  a stale one.
- **What a host borrows has a stand-in.** An instance gets Notebook's own icon
  set, drag, Guardian and dialogs when the host has none. So a MyJournal feature
  must not depend on something only index.html provides (its nav, its app lock,
  its helpers); in an instance that feature would quietly do nothing.

## Files

```
Notebook/
  notebook.js         loader, Notebook.mount, instancing (rewrite + store template)
  notebook.css        DOCX + journal shell CSS (#tj-root/#bj-root scoped) and MyJournal's rail
  core/jguard.js      JGuard + the journal touch-drag helper
  core/viz.js/.css    VizEngine (whiteboard / mind map boards); since Page only it only draws old boards for core/convert.js
  core/convert.js     Page only: turns an entry made with a retired template into a page (backup first)
  core/oj.js/.css     OurJournal engine
  core/fb.js          the journals' Firestore layer (installed by the host)
  core/md.js          markdown -> HTML helpers
  core/plans.js       Plans: the engine (window.PlansCore = Notebook.plans) and its two-sided store
  core/docx.js        the DOCX editor; per-app config through Notebook.registerDocx
  core/mobile.js      phones and tablets: the list/editor screens, the editor bar, the docked ribbon
  core/typewriter.js  Typewriter mode: Tony's Page only (paper, rule, carriage, lamp light, fresh ink)
  apps/myjournal.*    MyJournal (written for key tj)
  apps/brainstorm.*   Brainstorm Journal (key bj)
tni.js                the suite's icon set (root; index loads it, Notebook loads it when a host has none)
```

## Page only

Since 2026-11-17 (Tony): one template, **Page**, on both sides and in
OurJournal; Tony's Journal Entries stays until he retires it. Veda's tags are
gone (no tag row, no tag filter, no tags in search; an entry's old `tags` field
is left alone in the data). With one template, New Entry (and the phone's +)
makes a page straight away.

Every entry made with a retired template (Whiteboard, Mind Map, the old canvas
Mind Map, Notes, Cornell) becomes a page the first time an app meets it,
`core/convert.js`:

- Notes and Cornell keep their words as headed sections; a mind map becomes a
  picture of the map plus its outline; a whiteboard a picture plus any text on
  it; attachments go onto the page; a first line says what it was. Pictures are
  drawn by VizEngine in a hidden, read-only board, shrunk to fit one image
  document, and moved out of the journal on save like any page image.
- **Backup first:** the whole entry as it was goes to
  `dashboards/<store>_legacy_<entryId>` (`ourjournal_legacy_<id>` for a shared
  one), and nothing changes until that write is confirmed. A first backup is
  never overwritten. Board documents (`<store>_viz_*`, `_canvas_*`) are never
  written.
- The person's own entries convert as soon as they load (and after every load
  from the cloud, in case another device made one); an OurJournal entry when it
  is opened. A board that cannot be drawn (offline) waits for a later visit.
- The converted entry is saved as a normal edit (a new revision).
- `tests/live/notebook-pageonly.live.js` proves it on both sides, with the real
  drawing engines.

## Typewriter mode

Since 2026-12-04 (Tony, from a reel of a writing app's typewriter mode). A
second way to write in a Page, on **Tony's side only** (every app registered
with `side: 'tony'`: MyJournal and every Tony instance) and only in the Page
editor, not Journal Entries. Veda's side has no switch and looks the same as before.

- **Switch:** View ▸ Writing ▸ Standard / Typewriter, or the typewriter
  button in the ribbon. The icon at top right or Esc goes back; the adjacent
  expand icon fills the browser tab and can restore the editor to its former size.
  While it fills the tab, the edit/view icon is beside those controls, and Esc
  restores the window size while keeping Typewriter mode. In TaskHub, the program
  buttons hide until the window size is restored. The
  choice is kept per app (`docx_tw_<app>` in localStorage). Turning it on puts
  the page in edit mode and the caret at the last line, unless a place in the
  text was already chosen. Reopening a Page restores a live caret at its last
  line and feeds that line above the rod.
- **The look:** the ribbon and rulers hide. The page is muted warm paper with a
  wide cream-yellow lamp beam with a soft gold tint, shining upward from the carriage and fading in a curved arc.
  A dark rod sits low across it (the paper bail). The line being typed sits just above the rod
  and the paper feeds up as lines are added. A T type bar rests just below the
  text, springs upward on each keystroke, and connects to a tan carriage
  pill with three dots on the rod. Text
  below the rod remains visible as a dim preview.
  Each character strikes in dark ink and settles to warm brown in under a second. Text
  is Courier Prime. Word count is at the top right. There are no sounds.
- **Typing cost:** the page's markup is never touched. Light, rod, pill, T and
  the fresh ink are drawn on two canvases. Styles are written only when the
  mode switches or the box resizes. The animation loop stops when nothing moves.
  Saving, undo and AI tools see the same page as in the standard editor.
- docx.js calls `Notebook.typewriter.attach(ctx)` for each editor and
  `onLoad(ctx)` when a page loads. `window._docxCtxs` lets the module attach to
  editors built before it loaded.

## Phones and tablets

Since 2026-11-17 (Tony: "the page gets the screen", Samsung Notes as the model).
`core/mobile.js` (loaded with the docx group) wires every app Notebook mounts,
both sides, every host; its look is the last section of `notebook.css`
("Phones and tablets"). A host does nothing for it.

- **Up to 900px (phones, portrait tablets): two screens.** The **list** (the
  entry list, full screen, a round **+** at the bottom right) is home: it shows
  when nothing is open and when the back arrow is tapped; opening an entry closes
  it (so does a new page, or a host's `Notebook.open`). The **editor** is the
  page edge to edge under ONE bar: back · title · sync word · Edit/Reading
  (pencil/book) · New · ⋮. ⋮ holds what the desktop title bar has and the phone
  bar has no room for: Lock and Export PDF. Reading a
  page shows a round pencil (edit). The old bottom bar and drawer are gone; their
  buttons stay in the markup and the new ones click them.
- **index.html:** the open page covers the program nav (`html[data-nb-doc]`);
  the list shows it again. In an instance the host's own header stays while
  reading and on the list.
- **Editing on a phone is full screen in every host** (Tony, 2026-11-18), as
  index.html's journals always were: an instance (TradeHub's Playbook and prompt
  editor, Everwell...) gets `nb-mfull` and its instance sheet pins it over the
  whole window (`instanceCss`: its ancestors drop transforms, filters and
  containment and are lifted to the root's z-index for that time; the host page
  stops scrolling under it). Lifted, not flattened to `z-index:auto`: a fixed
  ancestor (Everwell's editor overlay) stays a stacking context at level 0 even
  with auto, and the host's raised cards painted over the editor (Tony,
  2026-11-18). Reading mode or Back puts it back in the host's box. A host does
  nothing; its own floating buttons and bars are covered while editing, so a
  host without the list passes `done` for its way out (it shows at the far
  right end of the phone bar, after ⋮, so the sync word coming and going never
  moves it).
- **Editing a page on a touch screen up to 1366px** (a landscape tablet too, with
  the desktop layout): the ribbon is ONE row of 40px icons right under the header,
  in the page's own flow, the same on every screen and keyboard (it first sat
  above the keyboard; browsers disagree on where that is, so it moved, Tony
  2026-11-17). It scrolls sideways; Undo and Redo stay pinned at its right end;
  its first button swaps in the menus (File, Edit, View...), where everything the
  row leaves out lives. A tap on it keeps the editor focused (the keyboard stays
  up). While the keyboard is up the page gets that much room under its last line,
  and typing keeps the caret above the keyboard; nothing else ever scrolls the
  page for you.
- Desktop (a mouse above 900px) gets none of it.
- Classes on the root, for the stylesheet only (Notebook's, not a host's):
  `nb-shell`, `nb-mlist`, `nb-mdoc`, `nb-medit`, `nb-mpage`, `nb-m`, `nb-mdock`,
  `nb-kb`, `nb-nolist`, `nb-mfull`.
- `tests/live/notebook-mobile.live.js` proves it on both sides at phone,
  portrait tablet, landscape tablet and desktop, and in an instance.
  `tests/live/notebook-hosts-sizes.live.js` opens the editor in EVERY host at
  those four sizes and checks nothing of the host paints over it (a new host
  goes in its `HOSTS`).

## Add Notebook to a program

A MyJournal of the program's own: its own documents, with the same editor and
features as Tony's.

```html
<!-- 1. In <head>, a classic script (not async/defer): -->
<script src="Notebook/notebook.js?v=<stamp>"></script>
```

```js
// 2. Hand Notebook the program's Firestore (it never starts its own):
window.NotebookFirebase = () => ({ db, fs });   // fs = the firebase-firestore module namespace

// 3. Mount it where it should live, once the container exists:
Notebook.mount({
  profile: 'tony', key: 'pb', store: 'tradehub_playbook',
  container: document.getElementById('playbook-host'),   // it fills this element
  title: 'Playbook',                                      // replaces "MyJournal" in its UI
  // It shows "Editing in T's Notebook" beside the page title (sideNote: false: not)
  templates: ['page'],                                    // template cards offered (default: all)
  features: { ourjournal: false, locks: false, sidebar: true },   // an instance's defaults
  pinned: [{ id: 'daily-reminder', title: 'Daily Reminder' }],
  // displayDates: { day, time },   // optional host callbacks, each taking milliseconds
  // surface: 'clear', // optional see-through layers: 'clear', 'solid' or { layer: color } (below)
  // look: 'lumen',   // optional skin: 'lumen' (TradeHub's new look, apps/lumen.css) or 'off'
  onSave: (entry) => {},     // after the cloud confirms a save of `entry`
  onReady: () => {}          // after the first load from the server
}).then(() => { /* mounted */ });
```

There is nothing to register. `tools/notebook-stamp.js` finds every page in A1 and
A1-Priv that loads `notebook.js` and keeps its `?v=` current, and
`tests/notebook-hosts.test.js` holds the new page to the host rules below. Keep the
program's `window.uiAlert/uiConfirm/uiPrompt/uiForm` if it has them. Notebook borrows
them, and its stand-ins are the browser's own dialogs.

### Host rules

A host talks to its instance only through what this page documents: the mount
options, `Notebook.open`, `Notebook.attach` / `Notebook.detach`, `Notebook.pin`, `Notebook.folder`, `Notebook.importPages`, `Notebook.putPage`, `Notebook.flushAll`,
`Notebook.closeDrawer(key?)` and the window event `notebook-drawer` (`{ key, open }`, 2026-11-17: a phone host with a drawer of its own closes it when Notebook's list screen opens, and calls `closeDrawer` when its own opens, so the two never overlap; TradeHub does. Since the phone layout the "drawer" is the full-screen list, see Phones and tablets),
`Notebook.pages` / `Notebook.page` (read-only, 2026-11-06: the list, and one page's `html`
and plain `text`; a page with its own lock, not open in this session, comes without its
words; TaskHub's Neo reads V's Notebook through them),
and `cfg.entries()` (Notebook adds it to the config the host passed). Everything
else (the instance's ids and classes, its `_<key>…` functions, its `<key>_…`
storage keys, its ready events) is Notebook's to rename, so a host that touched
it would break silently the day Notebook changed. Concretely:

- Load `notebook.js` once, as a plain `<script>` (or with `data-lazy`), never
  async, deferred or as a module.
- Write the mount call with `app`, `key` and `store` spelled out, in that order.
- Set `window.NotebookFirebase` before mounting.
- No CSS for `#<key>-…` and no script that queries, clicks or moves the
  instance's elements. To hide part of Notebook, use a mount option; if none
  exists, add a `features` switch to Notebook (default on) and to `FEATURES` in
  `notebook.js`.
- `Notebook.mount` throws on an option or feature it doesn't know, so a typo
  fails at once instead of quietly leaving a program behind.

`tests/notebook-hosts.test.js` fails on any of these for every host it finds, and
A1-Priv's suite runs it too. index.html is the native host of `tj` and `bj` and is
exempt from the internals rule (it owns how they open inside TaskHub).

**An instance looks and behaves exactly like MyJournal in index.html.** Its
stylesheet (`instanceSheet` in `notebook.js`) is every tj rule MyJournal gets
there, in index's cascade order (core sheets, `brainstorm.css`'s shared ribbon
rule, `myjournal.css`, then `notebook.css`), opened by a guard that undoes the
host's bare element rules (`select { width: 100% }` and the like) and adds
index's default button glow. A host's own CSS never reaches the editor's
controls. `tests/live/notebook-look.live.js` compares every host's ribbon and
title bar to MyJournal's, element by element, at rest and under the cursor; a
new host goes in its `HOSTS` list.

| Option | Meaning |
|---|---|
| `key` | 2–8 lowercase letters. The prefix of every id, class, function and local-storage key (`pb-root`, `_pbSetSync`, `pb_unlockedat_…`). One per host page. |
| `store` | The Firestore document `dashboards/<store>`, and the prefix of its image and AI documents. Never `tony_journal` or `journal`. |
| `container` | Where it lives. Mode `inline` (the instance default) fills the element; `overlay` covers the page. |
| `title` | The name shown wherever MyJournal says "MyJournal". |
| `templates` | Which template cards the New Entry picker offers (Page, and on Tony's side Journal Entries). With one card left, New Entry makes that page straight away, no picker. |
| `features.ourjournal` | OurJournal's tab and rail. Off for an instance; offering it to another host is future work (OurJournal is wired to tj/bj). |
| `features.locks` | Per-entry password locks, namespaced by key on the taskhub-reminders worker. Off for an instance unless turned on. |
| `features.sidebar` | The entry list (and, on a phone, the list screen, its + button and the bar's New). On unless set to `false`, for a host that keeps its own list of pages and opens them with `Notebook.open` (Everwell). |
| `pinned` | Pages always at the top, never trashed, purged, dragged or locked. A pinned page missing from the store appears empty with `updated: 0`, so the cloud copy wins as soon as it loads. |
| `onSave(entry)` | Called when `fb-<key>-saved` confirms that entry. |
| `onReady()` | Called once, after the first server read. |
| `done` | `{ note, label, onClick }`: a host's way out of the editor (TradeHub's prompts: "Editing in Notebook" and Done), drawn beside the page title in the title bar and the phone header. |
| `folder` | The folder the instance opens on (default `null`: every page). See `Notebook.folder` below. |

To open a page from the host (its own list, a link), call
`Notebook.open(key, id, { edit: true })`. It does what a click on the page's row
does, switches edit (`true`) or view (`false`) mode when asked, and waits for the
mount and for the page to load. It resolves `true` once the page is open, and
`false` if the page never turns up or a newer `open` took over. Never click or
read Notebook's own elements from a host: their ids are Notebook's to change.

A host that files its pages in groups (StudyOS: one group per Notes module)
keeps ONE instance and switches its folder with `Notebook.folder(key, id)`
(added 2026-10-29). The list, its search and tags, the Trash and New Entry then
work inside that folder; a page made there carries it (`entry.folder`); the
page last open in a folder opens again when the host comes back to it; pinned
pages show in every folder. `null` shows every page. It saves the page being
edited first and resolves `true` once the folder is on screen (called before
the mount finishes, it sets the folder the app opens on). Both sides have it
(`_<key>SetFolder` in each app); `tests/live/notebook-host.live.js` runs it.

Outside control (added 2026-12-10 for TradeHub's Iris; both sides, `_<key>Control`
in each app). Each resolves once the mount is ready:
- `Notebook.search(key, text)` fills the list's search box (`''` empties it).
- `Notebook.mode(key, 'edit' | 'view')` switches the open page.
- `Notebook.exportPdf(key)` does Export PDF on the open page (a locked page does nothing).
- `Notebook.openTrash(key)` opens the Trash to look; restoring or deleting there
  stays with the person at the screen.
- `Notebook.current(key)` gives `{ id, title, mode, search }`.

Renaming a plain page is `Notebook.putPage(key, { id, title })`; a pinned page is
refused there.

A host moving its old pages in calls `Notebook.importPages(key, pages, tag)`
once mounted (added 2026-10-29; StudyOS's notes and TradeBoard's Strats came in
this way). `pages` are entries in the shape under "Data layout" (`id`, `title`,
`created`, `updated`, `tags`, `folder`, `data: { html }`; template `page`).
Only ids the store lacks go in, never overwriting a page; their images move
out to their own documents as on a save; the write is split under the size
guard; and `tag` is recorded in the store (`_imported.<tag>`) with the last
part, so every later call, on any device, resolves `'already'`. It resolves
`{ added, kept, failed }`; a page in `failed` (a bad id, or too big even with
its images moved out) leaves the tag unrecorded, so the next call retries.
It reads the server copy and rejects offline. Keep the old copy as the backup.

A host that writes a page of its own (StudyOS's AI-generated notes) calls
`Notebook.putPage(key, { id, title, data: { html }, tags, folder, host })`. A
new id makes the page; an existing one takes what is given as an edit would
(a new revision, synced by Notebook, out of the Trash). `host` is the host's
own data for the page, kept on it and read back through `cfg.entries()`.
It resolves the page, or `null` for a pinned page.

A host that keeps its own list and adds to it after mounting (TradeHub's
prompts) pins each new page with `Notebook.pin(key, { id, title, html })` before
opening it. `Notebook.open` then makes the page if the store lacks it, seeded
with `html`, exactly as a mount-time `pinned` page is made. It returns `false`
when nothing is mounted under `key`.

A host whose own markup comes and goes (TradeHub's React tab) moves the mounted
instance with `Notebook.attach(key, container)` and sets it aside, hidden and
still running, with `Notebook.detach(key)`. Both return `false` when nothing is
mounted under `key` yet, so `attach` doubles as "is it mounted?".

A mount takes a moment (the engines are fetched), and the host's `container`
may be gone by the time the instance is built (a tab switched mid-mount). An
instance whose container has left the page is built set aside, as `detach`
leaves it, so the host must **always `attach` once the mount resolves**, into
the container that is on screen then, never assume it landed in the one it
passed. A mount that fails is forgotten, so calling `mount` again retries it
(2026-11-11; before, the Playbook stayed empty until TradeHub was reloaded).

### How an instance works

`apps/myjournal.js` is written for key `tj`. For any other key, `notebook.js` fetches it
and rewrites the prefixes: `tj`→key, `TJ`→KEY, `Tony…`→`Key…` (loader names),
`tony_journal`→store, `myjournal_ai`→`<store>_ai`, `MyJournal`→title. It routes what
the source waits for at load (DOMContentLoaded, index's `fb-ready`) to the instance's
own signals, and runs the result inside the container. The Firestore layer is made the
same way from `core/fb.js`: everything between its `@nb-store` markers (tj's state,
guards and install block) plus its `@nb-shared` helpers, joined to the host through
`Notebook.fb.addStore`. `tests/notebook-instance.test.js` checks that nothing of tj's
survives a rewrite, and `tests/live/notebook-host.live.js` runs a throwaway host
end to end.

When editing MyJournal, keep its names prefixed (`tj-`, `_tj`, `tjX`, `TJ_`) and its
store named `tony_journal`. An unprefixed name would be shared by every instance on a page.

### A host's look (look, Notebook.look)

A host may skin its instance's page list (the sidebar) to match its own look; the
title bar, the View/Edit switch, the ribbon and the page stay MyJournal's, and what a
page says never changes. Pass
`look: 'lumen'` or `look: 'off'` at mount: either loads `apps/lumen.css`, rewritten
to the instance's key, and every rule in it needs the root's `nb-look-lumen` class.
`Notebook.look(key, 'lumen' | 'off')` turns that class on and off while the
instance runs (TradeHub mounts with lumen and never changes it). A mount
without `look` never loads the sheet and keeps MyJournal's look exactly. lumen is
TradeHub's list: Geist, sharp corners, a purple chosen page, the pink focus ring.

### A see-through instance (surface, Notebook.surface)

Any host, either side, may let what is behind an inline instance show through (2026-12-29).
Without it Notebook is solid, exactly as before. At mount, or later with
`Notebook.surface(key, value)` (false when the value or key is wrong):

- `surface: 'solid'` (the default) or `'clear'` (Notebook's own tints).
- `surface: { layer: color, ... }`: the host's own; a layer left out keeps `clear`'s tint.
  A color is anything CSS takes, the host's variables included: `'var(--v2-glass)'`.

| Layer | What it tints | Lies on |
|---|---|---|
| `shell` | the whole notebook | the host's page |
| `list` | the page list | shell |
| `bar` | the title bar (and the phone's) | shell |
| `stage` | everything under the title bar, around the page | shell |
| `ribbon` | the menus and ribbon | stage |
| `page` | the sheet of paper | stage |
| `field` | the search box | list |
| `line` | the hairlines between them, the page's edge | |

Each layer is painted once, so tints add up only where one lies on another. Popups, dialogs,
the lock screen, Typewriter's paper and the two full-window modes (a phone editing, page
fullscreen) stay solid. No layer blurs: a blur over a moving backdrop flashes at its edges.

## Data layout

| What | Where |
|---|---|
| Entries | `dashboards/<store>`: one field per entry `e_<id>`, plus `_order` (id list), `activeId`, `savedAt` |
| Page images | `dashboards/<store>_img_<entry>_<hash>` (`{ img }`), placeholders `<key>-fbimg://…` in the HTML |
| Boards | `dashboards/<store>_viz_…` (VizEngine chunks) |
| AI Format prompt / tools | `dashboards/<store>_aiprompt`, `dashboards/<store>_aitools` (MyJournal: `myjournal_*`) |
| Local cache | `localStorage['<store>_v3']`, `docx_*_<key>`, `<key>_unlocked*_<id>` |
| Locks | taskhub-reminders worker, `jKey(<key>, entryId)` |

An image key is assigned before its first upload, so the key alone never proves
the image document exists. The local cache keeps the inline bytes until `fb.js`
has confirmed those exact bytes in Firestore. First-upload bytes also wait in the
`a1_jguard` IndexedDB image store; a missing/failed cloud read recovers from that
copy, and a confirmed upload removes it. This prevents a close, refresh or network
failure during the first upload from leaving an unrecoverable `fbimg://` pointer.

**AI tools** (AI Format, AI Refine, custom tools) all post to personal-ai
`/journal/format` with the mount's `aiProfile`, so each side runs on its own
person's Gemini key (`TONY_` / `VEDA_GEMINI_KEY`, the same keys MAGI's Refine
uses). Since 2026-10-28 the worker races its chain (`MODELS`: Gemini Flash
models, Workers AI's Llama 4 Scout and Mistral Small behind them) and prefers
an answer that kept every `[[IMGn]]` token and section marker, and for AI Format
its length (`formatKeepsContent`); if a token is still lost, `aiRestoreImages`
puts that image, file or link back at the end of its piece.

**AI Format never changes wording** (since 2026-11-26). It changes layout only:
headings from existing lines, lists, tables, paragraphs, math delimiters. Three
layers hold that: its prompt locks the words; the worker adds `FORMAT_ONLY_RULE`
to every Format run whatever its saved prompt says, and prefers the answer with
no word drift (`formatWordDrift`); and the editor diffs the answer's words
against what was sent and puts back every changed, added or dropped word
(`aiKeepWording` in `core/docx.js`). **AI Refine** may rewrite but adds and drops
nothing: the worker prefers an answer that kept every number, URL and quote and
is not padded far past the original's length. Every tool sends existing
bold/italic/underline/strikethrough/code as inline tags so they survive. A saved
prompt that is word for word an old default moves to the new default; an edited
one is kept. Tests: `tests/personal-ai-refine.test.mjs`,
`tests/notebook-ai-restore.test.js`, `tests/notebook-ai-format-words.test.js`.

## Plans

Plans (the two-sided shared commitments in both TaskHubs: Weekly → Add → Plan)
are Notebook's since 2026-11-04: `core/plans.js`. **Each person's plan writes go to
their own side**, never the other's:

| Side | Plans document |
|---|---|
| T's Notebook (Tony) | `dashboards/tony_journal_plans` (`Notebook.profiles.tony.plans`) |
| V's Notebook (Veda) | `dashboards/journal_plans` (`Notebook.profiles.veda.plans`) |

- One field per plan, `p_<id>`, the whole record as its writer last left it. Both
  sides listen to both documents; per plan the copy with the later `updatedAt` wins,
  and every save stamps past the copy it was made from (`nextStamp`), so a slow
  clock cannot lose a change. A delete is a tombstone `{ id, deleted: true,
  updatedAt }` in the deleter's document, because the other side's copy remains.
- The old shared `dashboards/plans` is **read, never written**: its plans show, each
  side copies the ones it authored into its own document once, and a tab still
  running an older page (which writes there) still reaches the new one.
- Nothing is shown until all three documents have answered from the server once
  (both TaskHubs reconcile their grids from it); then cached snapshots count too.
- A save made without a connection (before `init`, or between a teardown and the
  re-init) waits for the next `Notebook.fb.install`; one cut off by a teardown is
  sent again on the new client. The push to the other person goes out only once the
  save has landed; a failed save says "Plan not saved" and pushes nothing.
- The host: `Notebook.fb.install / unsubscribe` install and drop the store. The
  TaskHubs draw the panel through `window.PlansCore` (`Notebook.plans`) and mirror
  confirmed plans from `window._plansLatest` / the `fb-plans-update` event. They
  never read the documents themselves.
- Tests: `tests/live/plans.live.js` (both sides, the whole lifecycle, the old
  document, tombstones, clock skew, teardown); `tests/notif-delivery.test.js`.

## Firebase cost

| Action | Reads | Writes |
|---|---|---|
| Open (each mount / reconnect) | 1 forced server read + the listener's first snapshot | 0 |
| Another device saves | 1 per change (listener) | 0 |
| Typing | 0 | 1 per autosave burst (≥ every 1.5 s while typing, 5 s on a page over 1.5 MB): the one entry field |
| New / trash / restore / reorder | 0 | 1 each |
| New image on a page | 0 | 1 image document (never re-uploaded: cached by signature) |
| Opening a page with images | from cache first (free); 1 per image not cached | 0 |

Writes wait until the server has been seen once per connection (the stale-overwrite
guard), so a cold start from cache never overwrites newer cloud data.

## Copy all and images

Copy all writes Markdown (plain text) and the page's HTML with its images inside.
Claude Code's prompt box takes image files or text from one paste, never both, and
ignores images inside HTML. So on Veda's side, on Windows, a page with images first
sends them to the StudyOS bridge on the PC (`POST /api/clip-images`,
`V1/tools/sos-browser/clip_images.py`). It saves them in
`%LOCALAPPDATA%\StudyOS\copied-images` and the Markdown names each file where the
image sits: `![image](C:/.../3f2a.png)`. Claude Code opens them by path.

- Names are content hashes, so copying a page again writes nothing new. Files unused
  for 14 days are removed on a later copy.
- With no bridge, or when the browser blocks it, the text is still copied and the
  button says "Copied, text only"; its tooltip says why.
- Tony's side, phones and pages without images never call the bridge.
- Ctrl+C on a selection still writes `embedded-image` for an image.

## Typing cost on long pages

A page's pictures live in its html as base64, so a page of screenshots is many
MB, and every step that copies or re-parses the page while typing shows up as
lag (Tony, 2026-11-20). The rules, held by `tests/notebook-typing-cost.test.js`:

- Read the editor through `window._docxHtml(ed)`, not `ed.innerHTML`: the undo
  history keeps one copy per change (its observer drops it on any edit).
- No whole-page string building on each keystroke or save: `JGuard.same`
  (not two `sig`s), `JGuard.emptyHtml` (stops at the first character), the
  cache write skipped past the localStorage quota instead of built and refused,
  `fb.js`'s image extraction on the string (`_jExtractImgs`, the DOM path only
  for markup it cannot be sure of).
- Saying the same sync state again (`Syncing` on every key) touches nothing:
  any change outside the editor wakes every page-wide observer.
- The undo history shares each picture once (`_HX`), lets go of pictures no
  history refers to when a page opens, and keeps at most 12M characters of steps.
- Page-wide observers (popups.js, TaskHub's backdrop check) ignore changes inside
  editable text.
- Nothing runs while nothing changes (2026-11-21, held by
  `tests/notebook-idle.test.js`). `core/mobile.js` writes a class, style or
  attribute only when its value changes: `classList.remove` of an absent class
  still rewrites the attribute, and its unconditional `remove('nb-kb')` re-ran
  its state pass on every frame, forever, on both sides and in every host. That
  pass forced a whole-page layout and woke every page-wide observer each frame,
  and on an illustrated page it held typed text back for seconds. Veda's
  Neo HUD (index.html) is hidden and its sweep is paused while it's off screen.
  Before, it redrew the screen on every refresh.

## Index.html (the native host)

index.html loads `notebook.js` where the journal code used to be, mounts
`{app:'brainstorm', key:'bj', store:'journal'}` and `{app:'myjournal', key:'tj',
store:'tony_journal'}`, calls `Notebook.load('docx')` after them, and from its Firebase
`init()` calls `Notebook.fb.install(F)` with its own helpers. Its teardown calls
`Notebook.fb.unsubscribe()` and `Notebook.fb.rearm()`. How MyJournal opens inside
TaskHub (`showTonyJournal`, the program nav), `_pwReset` and the `_fbFlushAll` safety
net (→ `Notebook.flushAll()`) are index's own. `tests/notebook-wiring.test.js` fails
if journal code comes back into index.html.

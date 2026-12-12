# StudyOS — architecture & extraction record

What StudyOS was inside the host page, every dependency that tied it there, and
what each one became once it was pulled out. This is the Phase 1 analysis plus
the record of what the extraction actually did.

---

## 1. Where it lived

StudyOS occupied **5,122 contiguous lines** of the host `index.html`
(lines 29,201–34,322 of 39,300), in three adjacent blocks:

| Block | Lines | Size |
|---|---|---|
| `<style id="study-root-css">` | 29,202–30,281 | 1,080 |
| `<div id="study-root">` markup | 30,283–30,909 | 627 |
| `<script id="study-root-js">` | 30,911–34,321 | 3,411 |

Everything else it needed was scattered across the rest of the file — that
scattering is what made this an extraction rather than a copy.

---

## 2. Dependency map

### 2.1 Firebase / Firestore

| Host symbol | Where | Role |
|---|---|---|
| `SOS_DOC_PATH` | line 5,498 | `dashboards/studyos` |
| `_sosSaveTimer`, `_sosUnsubscribe`, `_sosLastOwnSaveAt` | 5,512 / 5,524 / 5,542 | debounce + listener + echo-window state |
| `_sosServerSeen`, `_sosPendingWrites`, `_sosMarkServerSeen`, `_sosWhenServerSeen` | 5,590–5,601 | stale-overwrite guard |
| `window._fbLoadStudyOs` / `_fbSaveStudyOs` | 6,827 / 6,865 | load + debounced guarded write |
| `onSnapshot` listener + held-snapshot replay | 6,802–6,826 | live cross-device updates |
| `_guardedWrite`, `_freshGet` | 5,431 / 5,469 | shared write guard + fresh read |
| `window._fbReady`, `fb-ready` event | module-wide | boot ordering |
| events `fb-sos-remote` / `-synced` / `-saved` / `-error` | — | app ↔ sync channel |

All of it shared one `<script type="module">` with **twelve other apps**
(TaskHub, EventRec, journals, MotionCore, ProView, Keychain, …), one Firebase
app instance and one Firestore cache.

### 2.2 Cloudflare

| Dependency | Detail |
|---|---|
| `studyos-files` Worker | origin hardcoded at line 32,158 — now `config.cloudflare.filesWorker.baseUrl` |
| reminders Worker | App Lock hashes (KV namespace `applock`) + the reminder cron, shared with every other app — now the dedicated `studyos-api` Worker |

File **blobs** live in Workers KV, never Firebase — Firebase Storage needs the
paid Blaze plan. Firestore holds only `{name, size, mime, storageUrl}`.

### 2.3 Host globals StudyOS called

| Global | Guarded? | Fate |
|---|---|---|
| `window.uiConfirm` | **no** — awaited directly | ported → `js/ui.js` |
| `window.thScheduleNotif` / `thCancelNotif` | yes | rewritten → `js/push.js` |
| `window.sosPastel` | yes | moved into `js/studyos.js` |
| `window._vedaAddTask` / `_vedaUpdateTask` / `_vedaRemoveTask` / `_vedaTogTask` | yes | rebuilt on Firestore → `js/taskmirror.js` (see §4) |
| `window._vdCurApp`, `_navOrderModule`, `_navRecheckOverflow` | yes | host nav chrome — dropped |
| `window._fbLoadStudyOs` / `_fbSaveStudyOs` / `_fbReady` | mixed | → `js/firebase-sync.js` |

### 2.4 Host globals StudyOS published

`_sosRoot`, `_sosRenderCalendar`, `studyOsInit`, `studyOsOpen`, `studyOsClose`,
`sosRefreshStorage`, `sosSyncAllToCloud`, `sosUpdateCloudBadge`,
`sosCloudSyncClick`, `sosPastel`.

Of these, only `_sosRenderCalendar` was consumed by the host — from TaskHub's
`tog()`, to mirror a checkbox back into StudyOS. That call is gone.

### 2.5 App Lock

StudyOS was one entry (`veda_study`) in a **14-app** lock registry:
`AL_LABELS` (37,013), `AL_APP_ROOTS` (37,210), `alNavAppToId` (37,407),
`alUpdateVedaLockBtns` (37,437), plus a header button in the markup.

Backed by the shared reminders Worker's KV (`journal='applock'`,
`entryId='veda_study'`), with lock state synced through `dashboards/applock` and
hints emailed via a Formspree form belonging to the original project. All three
are replaced by Veda's own in the standalone build — no original account value
survives anywhere in this folder.

### 2.6 Shell / CSS / navigation

- `.veda-hdr-*` header classes — defined at lines 172–184, shared with five apps
- `--suite-display`, `--font-accent` — root typography tokens (line 61–62)
- Fonts: Lora, Nunito, Inter, Manrope, IBM Plex Mono, Playfair Display, Fraunces
- `#study-root` appeared in the body-font selector (150), a `#bj-root` reset
  (13,311), the drag guard (37,460), the nav hide list (8,450), the profile
  overlay (10,599), and `VEDA_ROOT_APP` (33,017)
- Routing: `_vedaNav('study')` → `studyOsOpen()`, plus five header buttons

### 2.7 Initialization flow (original)

```
host boots → profile routing → _vedaNav('study') → studyOsOpen()
  → hide #veda-root, show #study-root, claim nav state
  → first time only: studyOsInit()
      → _sosRoot = #study-root
      → init()             render everything from localStorage
      → sosInitFirebase()  load remote, subscribe, wire save events
```

StudyOS was **lazily** initialized — it did nothing until the host navigated to
it.

---

## 3. What the standalone build does differently

| Concern | Host build | Standalone |
|---|---|---|
| Boot | lazy, host-triggered | self-boots on `DOMContentLoaded`, gated on `SOS_GATE` |
| Config | hardcoded throughout | `config/config.js`, single source |
| Firebase | shared module, 13 apps | own module, one document |
| App Lock | 1 of 14 apps in a registry | one lock gating the whole page |
| Reminders | TaskHub's scanner (`td6_data`) | own registry + FCM |
| Header | 7 sibling-app buttons | title + lock, siblings from config |
| Unconfigured | n/a | every cloud feature dormant, app still fully usable |

### Boot gate

`js/applock.js` publishes `window.SOS_GATE`, a promise `js/studyos.js` waits on
before rendering. `body[data-sos-gate]` drives CSS that hides `#study-root`
while the value is `pending` or `locked`, so a locked StudyOS cannot flash its
data before the overlay paints. With the lock off or unconfigured the promise is
already resolved and boot is straight-through.

### The app body is verbatim

`js/studyos.js` is the original 3,411-line script with edits **only** at the
boundaries: the worker URL now comes from config, `sosPastel` is defined
locally, and the host-shell boot block is replaced. Every render function, every
persist call, every guard is unchanged — behaviour is identical by construction.

---

## 4. The task mirror — the one thing that needed a new transport

In the host page, StudyOS mirrored its dated tasks and events into Veda's
**weekly TaskHub** through four in-page globals
(`_vedaAddTask` / `_vedaUpdateTask` / `_vedaRemoveTask` / `_vedaTogTask`).

Those worked only because both apps lived in **one document**. StudyOS now ships
in a separate deployment, where a JS global call across pages is physically
impossible. The requirement survived — StudyOS must still feed TaskHub — so the
transport was rebuilt on **shared Firestore**.

### Two documents, exactly one writer each

| Document | Writer | Reader | Carries |
|---|---|---|---|
| `dashboards/studyos_mirror` | StudyOS | TaskHub | every dated StudyOS task/event |
| `dashboards/studyos_mirror_ack` | TaskHub | StudyOS | done-state flips |

The single-writer split is the core safety property. TaskHub persists its state
with a **whole-document** `setDoc()`; a shared writable document would make every
concurrent edit a last-writer-wins race, silently destroying habits, goals, or
the other side's same-day tasks. With one writer each, neither app can corrupt
the other no matter how the writes interleave.

Both apps must therefore reach the same Firestore database — Firestore cannot
read across projects. **StudyOS is explicitly pointed at the Index project**
(`task-dashboard-d2b53`), which also means its own data keeps living at the
`dashboards/studyos` document it already uses, so the move strands nothing.
`config/config.js` §7 keeps an escape hatch (`taskMirror.firebase`) that would
open a second named connection if StudyOS were ever split onto its own project.

Two consequences of sharing the project, both handled:

- **Reminder collections are namespaced.** Index runs its own cron over
  `reminders` / `fcm_tokens`. StudyOS uses `studyos_reminders` /
  `studyos_fcm_tokens`, because two crons sweeping one collection means
  duplicate notifications and a race on the delete.
- **App Check is enforced on this project.** StudyOS now registers reCAPTCHA v3
  with Index's site key, exactly as `index.html` does. The key is
  domain-restricted, so V1's host must be added to its allowlist — the one
  migration step that cannot be done from code. Verified: from an
  un-allowlisted origin, StudyOS and `index.html` fail identically
  (`appCheck/recaptcha-error` → `permission-denied`).
- **No Firestore rules ship with this project.** The Index project's rules cover
  every path StudyOS uses, and publishing a StudyOS-specific ruleset there would
  delete the rules protecting a dozen other apps.

### Derived, not incremental

The mirror is **rebuilt in full** from `tasks` + `events` + `classes` on every
change, rather than being mutated by the four legacy calls. That is a deliberate
upgrade over the original: an incremental stream drifts permanently the moment
one call is missed — a crash mid-edit, an edit made while offline, a call fired
before the module finished loading. A derived mirror is idempotent, so any write
reconciles the entire set.

The four globals are still defined (as one-line "mark dirty" triggers) because
`js/studyos.js` calls them throughout and they are its only signal that dated
data changed. **That is why `studyos.js` required no edits for any of this.**

It also fixed a latent bug: repeating *events* used to be mirrored under a
freshly minted `uid()` that matched no stored event, so a done-tick could never
be routed back. Deriving from source means every item carries its real id.

### Reconcile on the TaskHub side

TaskHub treats the mirror as the sole source of truth for anything tagged
`_sosId`: it strips all such items and re-adds from the mirror. Anything the
mirror no longer lists was deleted in StudyOS and disappears — which is what
`_vedaRemoveTask` used to do. Veda's own tasks carry no `_sosId` and are never
touched. Both sides skip the write entirely when nothing changed; without that,
each app's save would re-trigger the other's listener and they would ping-pong
forever.

### What the bridge is for

`classes`, `events` and `tasks` are top-level `let` bindings in a classic
script — they live in the global *lexical* scope and are **not** reachable as
`window.tasks`. `window._sosBridge`, defined at the end of `studyos.js`, is the
only supported way in and out: three getters plus `setTaskDone`, the return path
for acks.

**Functional parity with the original build is complete.**

---

## 5. Behaviours that must not be "simplified"

Each of these looks redundant and is a fixed bug.

1. **Stale-overwrite guard** — a session may not write until it has confirmed
   real server state once. Without it, a refresh that fell back to the offline
   cache rendered the OLD class list and the next edit wrote it back over newer
   server data, permanently deleting files uploaded on another device. Writes
   are queued, never dropped, and coalesced to the latest payload.

2. **Held-snapshot replay** — snapshots arriving inside the own-save echo window
   are held and re-applied, not dropped. `onSnapshot` only re-fires on the *next*
   change, so dropping one meant a genuine update from another device could be
   lost for good.

3. **Client-side size guard (900 KB)** — Firestore rejects documents over 1 MiB,
   and a rejected write wedges the sync queue for the whole app. Refusing early
   gives a clear warning instead.

4. **Single-tab Firestore cache on iOS** — the multi-tab manager elects a leader
   through an IndexedDB lease that iOS never releases when it kills a
   backgrounded PWA, so the next cold launch hangs waiting for it to expire.

5. **Monotonic unlock comparison** — the per-device unlock marker is compared
   `>=`, not `==`. Lock versions replicate through Firestore, so a device can
   briefly see a stale, missing or zero version; exact matching treated every one
   of those as "password changed → re-prompt".

6. **Chunked uploads** — a single KV value caps at 25 MB. Files above that are
   split client-side and described by a manifest written **last**, so
   `GET /f/<key>` 404s rather than serving a half-uploaded file.

7. **Data-only FCM messages** — no `notification` block, so the service worker's
   `onBackgroundMessage` runs for every message and draws it with a unique tag.
   Otherwise the browser's auto-display path can collapse two reminders that fire
   in the same minute.

---

## 6. What was removed from the host page

23 scripted edits plus follow-ups. **5,279 lines and 282 KB removed**
(39,300 → 34,021 lines; 2,237 KB → 1,955 KB):

- the 5,122-line StudyOS block
- the Firestore sync layer: doc path, timers, listener, load/save, stale-write guard
- nav routing (`_vedaNav('study')`), the hide list entry, `VEDA_ROOT_APP`
- five "Study" header buttons (3 HTML, 2 React)
- App Lock registry entries: `AL_LABELS`, `AL_APP_ROOTS`, `alNavAppToId`, `alUpdateVedaLockBtns`
- the NavOrder default entry
- the in-page cross-app task-injection API and the `studyos_tasks` write-back in TaskHub's `tog()`
- stray `#study-root` CSS selectors

### Added back to the host page

The cross-app link had to survive the split, so the host page gained a
Firestore-based receiver in place of the in-page API it lost:

- a read-only `dashboards/studyos_mirror` listener + `window._fbSaveSosAck`
  writer in the Firebase module
- a reconcile effect in Veda's TaskHub component that merges mirrored items into
  the weekly grid and removes ones the mirror has dropped
- an ack write in `tog()`, so ticking a mirrored task checks it off in StudyOS

This is strictly less coupling than before: the host page no longer knows
anything about StudyOS's internals, only about a document shape.

### Deliberately kept

`sosPastel` and the `SOS_PASTEL_MAP` at line 3,233, plus the `_sosClassName` /
`_sosClassColor` chip rendering in Veda's TaskHub.

These render **her existing task data** — tasks previously created from StudyOS
still carry those fields, and the badge colors are mapped through `sosPastel`.
Deleting it would blank badges on tasks she already has. Nothing writes those
fields any more; this is read-only support for pre-split data, not a live
StudyOS dependency. The comment at line 3,233 says so.

---

## 7. Verification performed

141 automated checks in headless Chrome. All passing, no uncaught errors.

| Suite | Checks | Covers |
|---|---:|---|
| App | 38 | boot, gate, CRUD, all six views, persistence across reload, IndexedDB, unconfigured-cloud guards, mobile 390px, desktop 1440px |
| App Lock | 31 | create, per-device unlock, gating a fresh device, wrong password, hint email, unlock, change password + version bump, old password rejected, remove lock |
| Recovery | 9 | reset-code request, bad code rejected, correct code, new password live, old password dead |
| Files | 10 | small upload/download, cloud-first blob resolution, 45 MB chunked upload with byte-integrity check, usage meter, delete |
| Task mirror | 30 | item derivation (task/event shape, zero-padded date keys, class badges, repeat ids, undated tasks excluded), deletion propagation, `setTaskDone` ack path, TaskHub reconcile, removal of dropped items, Veda's own tasks untouched, idempotence on a repeated payload |
| Host page | 23 | boots, React mounts, StudyOS fully absent, other apps still route, `sosPastel` intact |

TaskHub's edited `tog()` was additionally proven semantically identical to the
untouched Tony equivalent, including non-mutation and `_sos*` field preservation.

Not covered by automation, needs a real device or live Firestore: FCM delivery
with the app closed, WebAuthn biometrics, genuine two-device sync, and the mirror
running over a real Firestore connection rather than injected snapshots.

---

## 8. Brightspace import (`js/d2l-sync.js`, `workers/studyos-d2l/`)

Added after the extraction. Pulls the student's D2L calendar into `classes` /
`events` / `tasks` so assignment due dates do not have to be retyped.

### Scope, and why it is this small

**Two ways in, and only two.** The Worker reads the calendar ICS feed, the
one D2L source a server can reach without her session. Everything else
(course pages, course files, assignment details, submissions, announcements,
grades) is read by the helper on her PC (`V1/tools/sos-browser/`), inside a
Chrome profile she signed in to herself, through Brightspace's own JSON
routes (`/d2l/api/le/...`) called from the page. A student's session reaches
those routes; no administrator OAuth client is involved, because nothing
leaves her browser.

> **Do not scrape Brightspace HTML.** It breaks on every Brightspace release.
> The helper only calls the JSON routes, **read only** (GETs; it never
> submits, posts or changes anything), from Veda's PC, about once a day:
> the course pages check (v2), course files, and assignment prep (below).

### Why `js/studyos.js` was edited, given §3

§3 says the app body is verbatim, edits only at the boundaries. This feature
needed one boundary edit, because there was no way in.

`_sosBridge` exposed only readers plus `setTaskDone`. Its getters return live
array references, so a consumer *can* mutate them — but that path is a dead
end: nothing calls `persistEvents()` / `persistTasks_()`, so the change reaches
neither localStorage nor Firestore; every render function is lexically scoped
and unreachable; and the next `fb-sos-remote` assigns `events = remote.events`
and discards it.

The edit is therefore a **second sanctioned bridge extension**, mirroring
`setTaskDone` exactly:

- `_sosBridge.applyD2L(payload)` — a dumb, total setter. The caller hands over
  finished arrays; this assigns, persists and repaints. It knows nothing about
  D2L. All reconciliation lives in `js/d2l-sync.js`.
- `_sosBridge.getD2LMap()` — reads the course→class mapping.
- `d2lMap` state, `d2l` added to the save payload, and `remote.d2l` restored in
  **both** merge sites (the initial load and the live listener — missing the
  second means the mapping never propagates between devices).

No render function and no §5 behaviour was touched.

### Behaviours that must not be "simplified" (extends §5)

**8. `done` is learned from a LOCAL save, never from a remote replace.**
`js/d2l-sync.js` keeps a module-scope Map of `d2lKey → done` because
`tasks = remote.tasks` would otherwise discard every tick on an imported item —
the same hazard `_sosCloudUrls` solves for file URLs. The subtlety, and a bug
that was actually hit during development: a first cut re-read `done` from the
array on every reconcile, so the replace overwrote the very value the Map was
holding. Hence two learners —
`learnDone()` on `fb-sos-saved` (a local write; the array is freshest) and
`learnNewKeysOnly()` on `fb-sos-remote` (another device's flags may be older
than a tick made here). Collapsing them back into one re-introduces the bug.
`scripts/test-d2l-client.mjs` pins this.

**9. An empty feed must never delete anything.** An expired Brightspace link
returns an **HTML login page**, not an HTTP error. It parses to zero events,
which reconciles to "D2L deleted the whole semester". Two guards: the worker
refuses a `/feed/set` that yields zero events, and `reconcile`/`guard` refuse to
apply when incoming is empty but imported items exist. A removal of more than
half the imported items additionally asks for confirmation.

**10. Imported items keep their `id` across syncs.** `js/taskmirror.js` mirrors
tasks into TaskHub keyed on `id`. Minting a fresh one each sync would spawn a
duplicate TaskHub row every time and orphan the previous one. `reconcile` reuses
`prior.id` whenever `_d2l.k` matches.

**11. D2L wins only over its own fields.** Title and date come from Brightspace;
`done`, `weight`, `priority`, `notif` and `notes` are StudyOS's and must survive
every sync. Brightspace cannot supply them, so overwriting them is pure loss.

**12. UTC conversion happens in the browser, not the worker.** Workers run in
UTC and cannot know where the student is. `ics.js` returns the raw parts plus
`isUtc`/`tzid`; `localizeTime()` in the client finishes the job. A floating
`TZID` time is already the course's local wall clock and is left alone.

### Capacity

D2L items land in `dashboards/studyos`, which has a 900 KB soft ceiling
(`config/config.js`) whose breach wedges the sync queue for the whole app. Three
mitigations: the worker hashes each ICS UID to 16 chars (a raw UID is ~70), only
`{k, at}` is persisted per item, and the import window defaults to −30/+210 days.
The preview panel shows the projected size before applying, and refuses over
600 KB. A semester of five courses lands around 150 KB.

### Testing

```
npm run test:d2l           # parser + items (38) + client reconcile + auto-sync (49)
```

### v2 (2026-12-10): one deadline per item, synced automatically

The v1 course rule (a title prefix before " - " that repeats) was wrong for
Brightspace: every title is `<item> - Due | Available | Availability Ends`, so
"Final Exam" and "Quiz 1 (Chapter 1 & 2)" became 39 "courses". Checked against
KSU's live feed, the feed already says everything (`workers/studyos-d2l/src/items.js`):

| Fact | Where it is in the VEVENT |
|---|---|
| Course | `LOCATION` = `Data Structures Section W03 Fall Semester 2026 CO` (label, section, term) |
| Course id | `ou=` in any D2L link; course key = `ou<id>` |
| Tool | Description header (`Assignments:`, `Quizzes:`, `Discussions:`, `Checklists:`, `Modules:` …), else the link path |
| Item id | `db=` (dropbox), `qi=` (quiz), `/discussions/topics/<id>` |
| Deadline | `Due`; else `Availability Ends` |
| Start | `Available` (its own item, key `…|start`) |

- **Up to two items per D2L item: its deadline and its start.** Its events are grouped by course + tool + item id
  (title when there is none; same-named items without an id stay apart by UID).
  The key is `sha256(course|tool|id)`, so it survives an Ends → Due change.
- **This term only.** The term with most events within 120 days is current;
  other terms and dates outside its window (old course copies carry 2020
  items) are dropped.
- **What imports** is `d2lMap.types`, by tool. Default: assignments, quizzes
  and exams, discussions. Checklists, module dates, materials and plain
  events are off.
- **Start dates are events, due dates are tasks** (Veda, 2026-12-10). A start
  becomes the event `<item> opens`, typed `other`. Every deadline becomes a
  task, exams and quizzes included, typed `exam`/`quiz`/`hw` so the exam
  countdown still lists it (once). A task's first note is its D2L link.
  `RULES_V` on the map makes a rules change apply on the next open; an
  "Availability Ends" next to a Due is still dropped.
- **Courses match themselves.** `guessClassId` tries a code (read from the
  course's own titles, e.g. "CS3305 - …"), then the name, then word overlap.
  A course with no match offers "New class", created on apply through
  `applyD2L({ newClasses })`.
- **Auto-sync** (`autoSync()`): after `fb-sos-server-seen` and whenever the tab
  becomes visible, at most once per 6 h per device. It applies only what needs
  no question. An expired link, a removal of more than half, or a new course to
  match changes nothing and outlines the sidebar button (`sos_d2l_attn`,
  device-local). An unchanged result writes nothing.
- **v1 maps upgrade** (`upgradeMap`): title-guessed course keys are dropped. A v1
  import is adopted by the v2 item with the same class and name (same id,
  tick, notes), so nothing is duplicated or lost.
- The snapshot carries `v` (now 3); an older cached snapshot is refetched, not served.

### The course pages check (`V1/tools/sos-browser/d2l.py`)

The feed misses anything an instructor hid from the calendar. On the PC, the
StudyOS helper (the local bridge StudyOS's AI uses) reads the same items from
each course: dropbox folders, quizzes and discussion topics. It uses D2L's own
JSON routes (`/d2l/api/le/<v>/<ou>/dropbox/folders/`, `/quizzes/`,
`/discussions/forums/…/topics/`), called from inside a page of a Chrome profile
signed in once by hand (`profiles/d2l`), so the session authenticates. Read
only; about 3 requests per course plus one per forum.

```
StudyOS (PC) --POST /api/d2l/verify {host, ous}--> bridge (127.0.0.1:8781)
     ^                                                 | d2l.py: headless Chrome,
     |  {items: [{ou, tool, id, title, due}]}          | profiles/d2l, same-origin fetch
     +-------------------------------------------------+
map.verify (synced) --withVerify()--> every reconcile, on every device
```

- **When:** in auto-sync, at most once a day, only where the bridge answers.
  The bridge keeps one result for 6 h. The **Check course pages** and **Sign in
  to D2L** buttons in the panel run it now. Signed out → the button is
  outlined, nothing changes.
- **Merge** (`withVerify`, inside `reconcile`, so manual and automatic syncs
  agree): matched by item id (`db`/`qi`/`tp`), else course + tool + title.
  - Same time on both: ok.
  - Different times: the newer read wins.
  - Only on the course page: added.
  - Only in the feed: kept, counted.
  - A check older than 21 days adds nothing.
- **Gate:** the bridge's D2L routes answer only StudyOS's origin
  (`D2L_ORIGINS` in `server.py`).
- **Local only (rulebook 21):** `profiles/d2l` is a signed-in browser session
  and is never committed. On a new PC, sign in again from the panel, or run
  `py -3.11 d2l.py login --host <school host>`.
- Tests: `py -3.11 V1/tools/sos-browser/test_d2l.py`, plus the client cases in
  `test-d2l-client.mjs`.

### Automatic sign-in (2026-12-10)

When the check finds D2L signed out, the helper signs back in by itself with a
saved login. KSU signs in through Microsoft Entra with **Authenticator number
match**, so the helper reads the number off the page and pushes it to Veda's
phone; she types it into Authenticator. MFA stays hers: nothing is bypassed.

```
verify -> signin_needed -> saved login, good, not tried in 6 h?
  -> d2l.auto_login: profiles/d2l off-screen (not headless)
     email -> Next -> password (typed ONCE) -> number "42"
     -> POST studyos-api /notify (X-Reels-Key) -> FCM -> phone
     -> she enters 42 -> "Stay signed in?" ticked + Yes -> D2L
  -> verify again
```

- **Saved login:** Windows Credential Manager through Python `keyring`,
  service `studyos-d2l`, one entry per host: `{email, password, bad, lastTry}`.
  Never on disk, in the repo, in Firestore, in a log or in a reply
  (`login_status` returns a masked email). Saved from the panel (**Save
  sign-in**, posted to the bridge's origin-gated `/api/d2l/credentials`; the
  page keeps nothing) or `py -3.11 d2l.py save-login --host <h> --email <e>`.
- **Safety, do not loosen:**
  - The password is typed once per attempt.
  - A "password incorrect" message marks the entry `bad`, pushes "save it
    again" and stops. Nothing retries until it is saved again (no lockouts);
    the panel's outline says the same.
  - At most one automatic attempt per 6 h (`lastTry`), so the phone is never
    spammed. **Sign in to D2L** forces one attempt; with no saved login, or a
    bad one, it opens the manual window as before.
  - A sign-in not finished in 4 minutes pushes "timed out"; the next daily
    check tries again.
- **Push:** studyos-api `POST /notify {title, body}` sends straight to every
  device in `studyos_fcm_tokens`. Auth is the bridge's `REELS_KEY`; title ≤ 80,
  body ≤ 200; at most 6 an hour (`TOKEN_CACHE` key `notify:<hour>`). A device
  joins with the panel's **Notifications on this device → Turn on** (a tap, so
  the permission prompt may show; `sosEnablePush` in `push.js`). The bridge
  sends a `User-Agent`: Cloudflare refuses urllib's default (error 1010).
- **Selectors:** `selectors.yaml` → `d2l_login`. Repair with
  `py -3.11 d2l.py auto-login --host <h> --dry-run` (loads the page, reports
  which selectors match, types nothing), never by retrying a real sign-in.
- **Local only (rulebook 21):** the saved login stays on the PC. On a new PC,
  use **Save sign-in** again (and `setx REELS_KEY` if the helper is new there).

### Course files (2026-12-10)

Each mapped course's files come into its class by themselves: no downloading,
no converting, no Explorer clean-up. Built in `js/d2l-files.js` (plan + move),
`js/d2l-sync.js` (panel rows, `autoFiles`, the map record) and the helper
(`d2l.py` `list_content` / `fetch_files`, `server.py` `_d2l_files`).

```
StudyOS (the PC with the helper)
  POST /api/d2l/content {host, ous}     1 Chrome run: /content/toc per course
  planImport(course, map.files[ou], cls)
  POST /api/d2l/files {host, ou, files} 1 Chrome run per 25 files:
       ctx.request.get(/content/topics/<id>/file)  (signed-in cookies)
       .ppt/.pptx/.doc/.docx -> PDF (convert_to_pdf, copies removed)
       -> uploads/d2l-staging/<token>/   (the helper's own folder)
  GET  /api/d2l/staged/<token>/<i>      bytes, deleted as handed over
  _sosBridge.addModule / addFiles       -> handleFilesAdded (the one ingest path)
```

- **Modules:** one StudyOS module per D2L module that holds files itself
  (courses wrap everything in folders: "Learning Modules" > "Module 1" >
  "3. Recursion (Chapter 18)"; the folders alone would make one module of the
  whole term). Deeper files fold into it. Matched to an existing module by
  name, else created. A file linked from several modules comes in once.
- **What comes in:** PDFs, and slides and Word files as PDFs. Links, videos,
  zips, web pages and spreadsheets are listed as skipped. Hidden items are not
  visible to the student and are left out. Files over 40 MB are reported and
  recorded, never retried (a textbook would eat the 1 GB store).
- **Record, `map.files['ou<id>'] = {t: {topicId: modified ms}, mods:
  {d2lModuleId: modId}, at}`** in the synced D2L map. A recorded file is never
  imported again, so one deleted in StudyOS stays deleted; `0` marks too big.
  `mods` keeps a renamed module the target. Each file also carries
  `d2l: {ou, topicId}`. `commit()` takes `files` from the current map, so a
  calendar sync never writes an older copy over an import.
- **Already uploaded by hand:** a D2L file whose title or own file name
  ("19slide") matches a file in the class is recorded, not imported.
- **First import is a preview** (the course row's **Import files**); a course
  with a record is then checked once a day (`autoFiles`, after `autoSync`, in
  the background) and its new files come in with one toast. Files changed on
  D2L after import are shown in the preview; **Re-import changed** adds the new
  version beside the old one (notes may point at the old).
- **Usage (rulebook 20):** one Chrome run per check, cached 6 h by the helper;
  at most 150 files per run (KV's 1000 writes/day); nothing imports when the
  cloud store is 90% full; one map write per 25 files.
- **Nothing on the PC's folders:** staging is deleted file by file, a batch
  nobody collects goes after an hour, and the folder is emptied when the
  helper starts.
- **Repair:** `py -3.11 d2l.py content --host <h> --ou <id>` prints what the
  import sees, read only.

Both suites are pure node — `ics.js` and `classify.js` deliberately use no
Workers APIs, and the client tests run `d2l-sync.js` in a `vm` sandbox with a
fake DOM. The tenant-specific course-name format in `classify.js` is the part
most likely to need re-tuning against a real feed; `/feed/set` reports the
detected courses so that can be checked before any data is imported.

### Assignment prep (2026-12-12)

Every graded D2L item (assignment, homework, lab, quiz, exam, discussion) due
within a week gets its setup done before she starts: a brief, a folder with
the instructor's files, a draft check on request, a tick when D2L shows it
submitted, a push when it changes or an announcement names it. Veda's line:
**prep and a check of her draft; the AI never writes the deliverable.** The
record of the build and what is left: [assignment-prep.md](../StudyOS/assignment-prep.md).

```
StudyOS on the PC (d2l-sync autoSync -> autoFiles -> sosAssignPrep.auto)
  POST /api/d2l/detail {host, ous}     1 Chrome run, cached 6 h (d2l_detail.py)
       dropbox folders, quizzes, topics, toc, news, grades, whoami
       + per item due in 7 days: its Content module (by quick-link rCode),
         spec/starter files, submission state, announcements naming it
  merge -> dashboards/studyos_assignment_prep   (hash per item: change watch)
  applyDone: submitted -> setTaskDone; open -> "due in 24 hours" reminder
  build (<= 3 a pass): spec PDFs + texts -> ONE ask (Notes model, ORCA)
  POST /api/assign/workspace           Documents\StudyOS\<Class>\<Item>\
       from-d2l/ (instructor files, zips unpacked safely), BRIEF.md, CLAUDE.md
Task popup (any device): Prep line -> Prep popup
  Open folder (/api/assign/open) · Check my draft (/api/assign/draft + 1 ask)
  Rebuild (buildNow: one item, forced read) · Open in D2L
```

- **Where the spec is.** Measured on her fall courses: D2L's own assignment
  fields (CustomInstructions, Attachments, Rubrics) are almost always empty.
  The real instructions are files in Content, in the module that holds the
  item's quick link. A quick link's `rCode` equals the tail of the item's
  ActivityId, so the module is found exactly; else by the item's name tokens.
  Files that name another item ("Lab 1" beside "Assignment 1") and
  solutions/answer keys are left out (`d2l_detail.classify`).
- **Submitted?** Dropbox `mysubmissions` answers while the folder is open and
  403s once it closes, so a grade also counts. A discussion counts when one
  of its posts is hers (whoami). Quiz attempts are 403 for students: a quiz
  counts only once graded.
- **Change watch.** Each item's hash covers its due date, instructions, files
  (id + modified) and attachments. A new hash marks the brief stale, names
  what changed, pushes once (`aprep_chg_<key>_<hash>`), and the next pass
  rebuilds it. The first news read of a course only learns what is there.
- **Exam notes.** A quiz or exam's brief lists the modules it covers; the
  pass runs Generate notes once on those modules' PDFs that no generated note
  covers yet, with the module's (or class's) notes prompt.
- **Her work is safe.** The folder writer never overwrites her files: starters
  are copied to the top only the first time and only where no file of that
  name exists; BRIEF.md and CLAUDE.md are the only files it replaces. Zips
  refuse `..`, absolute and drive paths, links, and cap at 500 files / 200 MB.
  CLAUDE.md puts Claude Code in tutor mode for the folder.
- **The draft check** reads the folder's own text, code and Word files
  (skipping from-d2l/, build output, .git, node_modules; 200 KB total), asks
  once, and any code block over three lines in the reply is replaced with a
  note before it is shown or stored.
- **Usage (rulebook 20).** One D2L run a day (plus one when a brief is
  pending), cached 6 h; downloads only new or changed files. One ask per new
  or changed item, at most 3 a pass; a failed ask waits a day; the draft check
  only on a click. The pass runs at most once per 30 minutes per PC and is
  locked across tabs. The document is fetched, never subscribed; an unchanged
  document and an already-scheduled reminder cost no write. The document is
  pruned a week after each due date, capped at 30 items, and trimmed (oldest
  checks, then past briefs) above 650 KB.
- **Off the PC** the popup shows what the PC wrote, read only. Nothing runs.
- **Tests:** `node V1/scripts/test-assignment-prep.mjs` (in `test:studyos`),
  `py -3.11 V1/tools/sos-browser/test_assign.py`, and the in-browser
  `node V1/scripts/verify-assignment-prep.mjs` (after `npm run build`).

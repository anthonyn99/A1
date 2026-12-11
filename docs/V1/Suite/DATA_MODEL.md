# StudyOS — Data Model

Status: **v1 (as-built)**. This documents the shapes that exist in source *today*,
before any upgrade-spec feature work. Every field below was read out of
`js/studyos.js` / `js/firebase-sync.js`, not inferred.

Ticket F-1. Written before any schema change, per the spec's rule 4.

---

## 1. Where the source actually lives

The upgrade spec refers to `js/studyos.js` and `config/config.js` at the repo
root. In this repo those paths are:

| Spec path | Real path |
|---|---|
| `js/studyos.js` | `V1/StudyOS/js/studyos.js` |
| `config/config.js` | `V1/StudyOS/config/config.js` |
| the served app | `V1/studyos.html` |
| build output (generated) | `V1/dist/studyos/` |

`V1/dist/` is **generated** by `node scripts/build.mjs` and is wiped on every
build (`rmSync(dist, …)`). Never edit anything under `dist/` — the change will
be silently destroyed on the next build. All work happens in `V1/StudyOS/js/`,
`V1/StudyOS/css/`, `V1/StudyOS/config/`, and `V1/studyos.html`.

Line counts confirm the spec's audit is otherwise accurate:
`studyos.js` 4,764 · `docx-engine.js` 3,473 · `notes-sync.js` 932 (both removed 2026-10-29: notes are V's Notebook, [notebook.md](notebook.md)) ·
`d2l-sync.js` 679 · `firebase-sync.js` 481 · `taskmirror.js` 322.

---

## 2. Storage layers

Three layers hold state. They are not interchangeable.

### 2.1 localStorage — the working set

| Key | Holds | Loaded at |
|---|---|---|
| `studyos_classes` | `Class[]` incl. nested modules and file metadata | `studyos.js:116` |
| `studyos_events` | `Event[]` | `studyos.js:119` |
| `studyos_tasks` | `Task[]` | `studyos.js:120` |
| `studyos_notes_v2` | `Note[]` | `studyos.js:121` |
| `studyos_d2l` | `D2LMap` (object or `null`) | `studyos.js:125` |
| `studyos_ksu` | `{ modules: Module[] }` | `studyos.js:256` |
| `studyos_orphan_since` | `{ fileId: firstSeenOrphanMs }`, the self-cleanup's 30-day wait (sweep.js item `studyos-orphan-files`) | adapter in `studyos.js` |

All six are read synchronously at module top level with
`JSON.parse(localStorage.getItem(k) || '<default>')`. A corrupt value throws
during script evaluation and takes the whole app down — there is no try/catch.
**Any migration runner must therefore parse defensively.**

### 2.2 IndexedDB — file blobs

Two separate databases:

| DB | Store | keyPath | Purpose |
|---|---|---|---|
| `sos_file_store` (v1) | `files` | `id` | Uploaded document blobs (`studyos.js:1561`) |
| `sos_stage` | `pending` | `id` | Share-target staging, 24h TTL (`studyos.js:2679`) |

Blobs are deliberately kept out of localStorage and out of the Firestore
document; see `_sosSerializeClasses()` below.

### 2.3 Firestore — cloud sync

| Path | Contents |
|---|---|
| `dashboards/studyos` | One doc: `{ classes, events, tasks, notes, ksu, d2l }` |
| `studyos_notes/{moduleId}` | One doc per Notes module (rich-text bodies). Read-only backup since 2026-10-29: notes are V's Notebook, `dashboards/studyos_notebook` (see [notebook.md](notebook.md)) |
| `dashboards/studyos_lock` | App-lock state |
| `dashboards/studyos_shield_apps` | Shield app list |

Paths are overridable via `PATHS` in `config/config.js`; the values above are
the fallbacks hard-coded in `firebase-sync.js`.

---

## 3. Entity shapes

### Class — `studyos.js:828`

```js
{
  id: String,           // Date.now().toString()
  name: String,         // RAW text. Not HTML-escaped at rest. See §5.
  code: String,         // e.g. "CS 3410"
  instructor: String,
  color: String,        // hex; normalized through window.sosPastel() on load
  modules: Module[],
}
```

### Module — `studyos.js:2483`

```js
{
  id: String,           // Date.now().toString()
  name: String,
  type: 'documents' | 'prompts' | 'notes',
  icon: String,         // emoji
  files: FileEntry[],   // populated when type === 'documents'
  prompts: [],          // when type === 'prompts'
  notes: [],            // when type === 'notes'
}
```

All three arrays are created on every module regardless of `type`.

### FileEntry

A file imported from Brightspace also carries `d2l: {ou, topicId}` (plain key,
so it persists); what was imported per course is `D2LMap.files` (see
ARCHITECTURE.md section 8, "Course files").

Persisted form is whatever survives `_sosSerializeClasses()` (`studyos.js:4385`):
every own key **except** `dataUrl` and any key starting with `_`. So
`storageUrl` / `storagePath` persist (the cloud copy stays reachable from other
devices), while the inline blob and transient flags (`_uploading`,
`_cloudError`) are stripped before both localStorage and Firestore writes.

### Event — `studyos.js:3270`

```js
{
  id: String,
  name: String,
  date: String,         // 'YYYY-MM-DD'
  time: String,
  classId: String,
  type: 'exam'|'hw'|'quiz'|'lecture'|'lab'|'other',
  notif: String,        // ISO timestamp, or the literal 'none'
  weight: Number,       // grade weight %, 0 when unset
  repeat: 'none'|'weekly'|…,
  repeatDays: Number[],
  repeatEndDate: String,
  repeatId?: String,    // groups instances of one repeating series
}
```

### Task — `studyos.js:3933`

```js
{
  id: String,
  done: Boolean,
  createdAt: Number,    // Date.now()
  name: String,
  dueDate: String,      // 'YYYY-MM-DD'
  dueTime: String,
  priority: 'low'|'medium'|'high',
  type: String,         // default 'hw'
  classId: String,
  notes: String,
  notif: String,        // ISO timestamp or 'none'
  repeat, repeatDays, repeatEndDate, repeatId?,
}
```

Events and Tasks are unified for dashboard purposes by `_sosScheduleItems()`,
which tags each with `src: 'task' | 'event'`.

### KsuItem

`studyos_ksu` is `{ modules: Module[] }` — the same `Module` shape as above,
not attached to a class. `findClassOrKsu()` treats it as a pseudo-class.

KSU files used to keep their PDF inline as a base64 `dataUrl` (~580 KB on
Veda's account, inside the 1 MB `dashboards/studyos` doc, re-sent on every
edit). Since 2026-09-30 `_sosMigrateKsuFiles()` moves each into `sos_file_store`
under a **content-derived** `fileId` (`sf_ksu_<fnv1a>_<len>`), and
`_sosSerializeKsu()` drops a `dataUrl` only once the file has that `fileId`.
The id is derived rather than random because `remote.ksu` still carries the
dataUrl until a stripped save lands, and re-running the migration after each
remote apply must land on the same key on every device.

---

## 3a. Shapes added by Phase 1 (the pipeline)

All additive. No existing field changed type or meaning, so no migration was
needed and `schemaVersion` stays at 1.

### `Module.defaultPromptId` — new optional field

```js
{ ...Module, defaultPromptId?: String }   // P-4 auto-run
```

Stored on the module so it rides the same Firestore document as everything else
and syncs across devices for free. Absent means auto-run is off; the key is
deleted rather than set to null when switched off, so `mod.defaultPromptId`
stays falsy either way.

### Generated note — `Note` plus provenance

> **Superseded for decks.** Deck and rewrite jobs are now filed as a PDF
> `FileEntry` with provenance under `gen` (`{generated, sourceFileId, mode,
> promptId, …}`), deduped on `(gen.sourceFileId, gen.mode)` — see
> `_sosAddGeneratedDoc`.

A pipeline result is written as a normal note in a `type: 'notes'` module (so it
opens in the docx editor and is immediately editable), with one extra key:

```js
{
  id, title, body, updated,          // the existing Note shape, unchanged
  _sos: {
    generated: true,
    sourceFileId: String,            // which deck produced it
    promptId: String,
    promptVersion: Number,           // answers "why is this one worse"
    model: String,
    generatedAt: Number,
    costUsd: Number,
    slideRanges: [{ from, to }],     // per chunk
  },
}
```

`_sos` is underscore-prefixed but **not** stripped by `_sosSerializeClasses()` —
that only strips underscore keys from `FileEntry`, not from notes. Provenance
therefore persists and syncs, which is the point.

Re-running the same `sourceFileId` **replaces** that note (id kept) rather than
appending, because "regenerate with a different prompt" is a listed feature and
would otherwise stack near-identical copies.

### `studyos_prompts_v1` — new localStorage key

```js
Prompt[] = [{
  id: String,            // 'pr_<base36>_<rand>'
  name: String,
  text: String,
  version: Number,       // bumps only when `text` changes, not on rename
  classIds: String[],    // empty = offered to every class
  createdAt, updatedAt: Number,
  versions: [{ version, text, at }],   // prior texts, newest last
}]
```

Read defensively (`try/catch`, non-array coerced to `[]`) — unlike the six keys
in §2.1, a corrupt value here cannot take the app down.

**Not synced to Firestore yet.** The library is local-only yet; per-class prompts
continue to sync inside `studyos_classes` as they always have. Making the library
sync means adding it to `_sosFirebaseSave()`'s payload and to the remote-merge in
§5.2, which needs the conflict policy in §7 decided first.

**The existing per-module `prompts` arrays are untouched.** `js/modules/prompts.js`
reads them in place and never migrates or rewrites them, so her already-tuned
prompt is never relocated or at risk.

### Worker-side (KV, `workers/studyos-ai`)

Not part of the app's synced data; documented here because it is stored state.

| Key | Value |
|---|---|
| `job:<id>` | the job record (status, progress, sections, costUsd, …) |
| `queue:<padded-ts>:<id>` | pending marker; lexical order = FIFO |
| `idem:<sha256>` | fingerprint → job id, so the same file+prompt never re-spends |
| `spend:<YYYY-MM>` | month-to-date USD, checked before every model call |

Job records expire after 30 days; the spend ledger after ~400.

---

## 3b. Shapes added by Phases 2–3 (recall + sessions)

### `Card` — `localStorage['studyos_cards_<classId>']`, `studyos_cards/{classId}`

```js
{
  id: 'cd_<fp>',            // derived from fp, so it is stable across devices
  fp: 'k3f9x2',             // FNV-1a of kind + normalised question + answer
  kind: 'cloze'|'qa'|'list',
  q: 'What is Third Normal Form?',
  a: 'A relation is in 3NF when…',
  classId, moduleId,
  sourceNoteId,             // which note produced it
  sourceTitle,
  topic: 'Third Normal Form',
  sourceSlide: 9 | null,    // "## Slide 9" in a pipeline note → jump-to-source
  createdAt: 1789…,
  sched: Schedule | null,   // null until first reviewed
}
```

**`fp` is the identity that matters.** Re-extracting an edited note matches on
it, so unchanged cards keep their schedule, genuinely new content is added, and
cards whose source text is gone are *reported* rather than deleted — she may
have reviewed them for weeks.

### `Schedule` — FSRS state, inside `Card.sched`

```js
{
  stability: 12.4,          // days until recall decays to 90%
  difficulty: 5.1,          // 1–10, per card per person
  due: 1789…,
  lastReview: 1789… | null,
  reps: 3, lapses: 0,
  state: 'new'|'learning'|'review'|'relearning',
  lastInterval: 15,         // days, for the UI's "Good · 15d" label
}
```

Produced only by `fsrs.review()`, which is pure and returns a **new** object —
that is what makes preview-before-commit and undo possible at all.

### `Session` — `localStorage['studyos_sessions_v1']`, `dashboards/studyos_sessions`

```js
{
  id: 'ss_…',
  kind: 'focus'|'review'|'task',
  classId, taskId,
  startedAt: 1789…,
  durationMs: 1500000,
  day: '2026-09-11',        // LOCAL date; the day boundary is her midnight
  completed: true,          // false = a paused block, still counted
  cards: 23 | 0,            // review sessions only
  accuracy: 82 | null,
  note: 'Finished HW3 problem 1',
}
```

Sessions under 60 s are **never written** — a timer started and abandoned is
not study, and logging it would inflate every streak and total built on top.
Retained ~400 days, which bounds the log while covering the heatmap and any
weekly review.

---

## 3c. Topic breakdown (topics → lessons → flashcards)

Built 2026-09-29 (replacing the reverted Sept 28 study kits). One click on a
PDF lists its topics, then writes each topic a lesson and a flashcard set.
Code: `js/modules/breakdown.js` (engine), `ai.js` (providers),
`breakdown-ui.js` (the row + topic list), `lesson-ui.js` (reader), `md.js`.

### `TopicDoc` — Firestore `studyos_topics/{fileId}`, IndexedDB `sos_topics`

One document per SOURCE FILE, NOT inside `dashboards/studyos`: a lesson is
~20 KB and the main doc is one whole-document write capped at 1 MB. Written
through the generic `_fbSaveDoc` / `_fbLoadDoc`; `save()` refuses to sync a doc
over ~900 KB and says so (`syncError`) instead of letting Firestore reject it.
The local copy is IndexedDB, never localStorage (that quota is full on Veda's
Brave).

```
{ fileId, classId, moduleId, sourceName,
  status: 'running'|'ready'|'partial'|'failed'|'removed', error,
  provider, model, rev, listedAt, updatedAt, runningOn?, topicsJobId?, topicsJobId2?, syncError?,
  instructions?: { text, promptId, moduleId, name } | null,
  checks?: { pages, content, asked, dropped: [title], added, gaps, figuresSkipped, pdfMissed,
            pdfSent: { topics } } | { skipped },
  topics: [{ id, title, summary, style: 'concept'|'procedure'|'applied'|'definitions',
             key_points: [], pages, added?, status: 'pending'|'writing'|'ready'|'failed', error,
             rev, updatedAt, jobId?, gapJobId?, cardCount,
             gapChecked, gaps: [{ page, text }], figures?: [page], figuresSkipped?: [page], pdfSent?,
             lesson: { blocks: [{ kind: 'read'|'example'|'steps'|'check'|'recap', title,
                                  markdown?, steps?: [{title, body}],
                                  questions?: [{q, choices, answer, explanation}], points? }] },
             progress?: { block, done } }] }
```

- **Merge is newest-wins PER TOPIC** (`mergeDocs`), so two devices can each
  finish a different topic. A re-listed breakdown (`listedAt` newer) drops the
  old run's topics rather than resurrecting them.
- **`check.answer` is always one of `choices`, verbatim** — `validateQuestions`
  matches the model's answer loosely and stores the choice's exact text, so
  grading is `===`.
- **`instructions`** is Veda's own prompt for this document (added 2026-10-02),
  picked from a class `prompts` module in the Break down sheet and optionally
  edited for this document; `{{variables}}` are filled before it is stored. It
  is ADDED to every topics / lesson / gap-fill ask just before the reply format
  (`instructionsBlock`), never in place of the built-in prompt — the coverage
  rules and the checks against the PDF stay on. Retry, "Write the rest" and
  `resume()` reuse it; "Redo with another prompt" removes the breakdown and
  re-runs. Its hash is in the bridge cache key. `null`, not deleted, when
  cleared, so a merged remote write clears it too. The last module/prompt
  picked per class is remembered in localStorage `studyos_bd_prefs_v1`.
- **`runningOn`** is this device's `studyos_device_id`. `resume()` only
  continues breakdowns this device started: two runners on one document would
  pay for every lesson twice.
- **Bridge jobs resume by id** (`topicsJobId`, `topic.jobId`), never by
  resubmitting: the bridge cache only answers FINISHED jobs.
- **Everything is checked against the PDF's own text** (pdf.js, `ai.pdfPages`).
  Added 2026-09-29 after an ORCA run turned a computer-architecture chapter
  into an invented economics course: its browser backend had delivered only
  the system prompt, and nothing compared the answer with the document.
  - Topics whose wording is mostly absent from the document are *invented*:
    the list is asked for once more with the reasons; invented topics are
    dropped; a mostly-invented list fails the run and saves nothing.
  - Every *content page* (not near-empty, not a repeated agenda slide) must be
    in some topic's `pages`; uncovered runs of pages become topics of their own
    (`added: true`) holding those pages' lines as the checklist.
  - A lesson that uses under 15% of its pages' vocabulary is not saved.
  - After the lessons, every source line is checked against ALL lessons + cards
    (each number verbatim, ≥60% of its words); a topic owing lines gets ONE
    follow-up ask whose blocks go before its recap. Lines still untaught stay
    in `gaps` and the reader shows them verbatim ("Also in the document").
  - No text (a scan): text-only providers (ORCA) refuse; others run unchecked
    and `checks.skipped` says why.
  - Figures: a page painting a raster image of >=40k px is a *figure* page
    (and counts as content even with little text). For ORCA (text-only) each
    lesson ask attaches up to 6 of its span's figure pages as JPEG `image_url`
    parts; ORCA routes those only to image-capable models. If none is free
    (404 no_eligible_backend) the lesson is written from the text and
    `figuresSkipped` records it. Topic lists and gap asks never send images.
  - ORCA also gets the PDF itself (OpenAI `file` part, <=20 MB) on the topic
    list and every lesson, next to the page text: its browser models upload
    it. Any failure but a rejected key retries that ask once as text alone
    (`pdfSent` false; `checks.pdfMissed` counts such lessons). Gap asks stay
    text: their missing lines are verbatim in the prompt.

### v2 lessons — `topic.lesson.version === 2` (added 2026-11-08)

New lessons are written as typed steps with diagrams as DATA, drawn by
StudyOS (`diagram.js`), never SVG from the model. A lesson with no `version`
is v1 (`{blocks}`) and renders exactly as before. Code: `lesson-v2.js`
(schema, prompt, validator, lint), `lesson-v2-ui.js` (steps, checks,
walkthrough, cheat sheet), `diagram.js`, `highlight.js`.

```
lesson: { version: 2, title, summary, whyItMatters, prerequisites: [], estMinutes,
  runningExample?: Diagram,
  steps: [{ type: 'hook'|'concept'|'diagram'|'code'|'walkthrough'|'compare'|'check'|'trap'|'practice'|'recap'|'figure',
            heading, body?, diagram?, code?: {language, source, annotations?: [{line, note, highlight?}]},
            callouts?: [{kind: 'key'|'trap'|'analogy'|'exam'|'tip', text}],
            check?: {format: 'mcq'|'short'|'predict-output'|'order'|'fill-blank', prompt, options?, answer, explanation, diagram?},
            compare?: {left: Panel, right: Panel}, takeaways?: [], page? }],
  cheatSheet: { diagram?, bullets: [], code?, complexities?: [{op, best, avg, worst}] } }
Diagram: { id, kind: tree|linkedlist|array|nodebox|stack|queue|table|flow|timeline, caption?,
           highlight?, dim?, labels?, frames?: [{highlight, labels, note, patch?}], ...kind fields }
topic: + needsReview?, lint?: [note], upgradeError?
progress: + checks: { [stepIndex]: true|false }, wrong: [{ b: stepIndex, q: 0 }]
```

- **Wire vs stored.** The model gets a flat, strict-mode JSON schema
  (`LESSON_V2_SCHEMA`: every field present, unused ones empty, diagram kind
  `"none"`). `validateLessonV2` drops empty fields, ids that point nowhere,
  non-binary trees, MCQ answers that are not an option, and fills an empty
  diagram from `runningExample`.
- **Lint + repair (§6).** `lintLessonV2` checks the rules: hook first, recap
  last, body over 80 words (flagged), over 120 (re-ask), no two text-only
  steps in a row, one check per 3 steps. Up to 2 fix asks without the source.
  The best version is kept; if one still breaks a rule it is `needsReview`.
- **The checks against the PDF still run** on `asBlocks(lesson)`: sanity,
  15% recall, and the gap pass (which adds v2 steps before the recap).
- **Previous versions** (last 2 per topic) live in `studyos_lessons_prev/{fileId}`
  (IndexedDB key `prev:<fileId>`), not in the topics doc.
- **Cards.** A v2 lesson's flashcards go through `filterCards` as before.
  An upgrade from v1 appends with `deck.addCards`, skipping fronts the topic
  already has, so v1 cards are kept. A wrong check answer (or Reveal) adds a
  card. "Add all" on the recap adds a cloze card per takeaway.
- `bd.setLessonFormat('v1')` brings back the v1 writer (the tests pin both).

### Cheat sheets — a revision sheet per topic (2026-12-01)

`lesson.cheatSheet` (above) is a by-product of the lesson ask and stays as
the fallback. The full sheet is written by its OWN ask from the finished
lesson (`lessonForPrompt`: every step + `topic.gaps`) and checked against the
topic's checklist (`topic.key_points`). Code: `cheat-sheet.js` (schema,
prompt, validator, lint), `lesson-v2-ui.js` (`fullSheetHtml`, print),
`breakdown.js` (`sheetOf`, `writeSheet`).

```
Firestore studyos_sheets/{fileId}   (IndexedDB key 'sheet:<fileId>'; breakdown.js sideDoc)
  { topics: { [topicId]: { sheet, lessonHash, provider, model, savedAt, lint: [note] } }, updatedAt }
sheet: { tldr, sections: [{ title, kind: 'terms'|'points'|'steps', items: [{ term, text }] }],
         diagram?: Diagram, table?: { title, headers, rows }, code?: {language, source},
         traps: [], examTips: [] }
doc: + sheets?: { done, total }   (the row label while a run writes them)
```

- **When.** A run, rewrite or upgrade writes the sheets of its v2 lessons at
  the end (after the gap pass, so the sheet sees the final lesson). Any other
  topic gets its sheet the first time it is opened or printed. `lessonHash`
  (= `lessonHashOf`, the explainer's hash) marks a sheet stale once its lesson
  changes; a stale one shows until the new one is written. A failed sheet
  never fails its lesson.
- **Lint + repair.** `lintSheet`: tldr present, 3-6 sections of 2-6 items,
  items <= 25 words, balanced sections, a word budget that grows with the
  checklist, and coverage: a checklist point with a missing number or under
  half its words on the sheet is named in ONE fix ask; the better version is kept.
- **Print** writes any missing sheets first (one ask each), then prints one
  topic per page in two columns.

### Watch: the lesson as an explainer video (2026-12-01)

**Watch** (the reader's top bar, a topic row, or the W key) plays a teacher-style
explainer of the same lesson. It has a natural voice, captions, and visuals that move
with the narration. The visuals are drawn from the lesson's own diagrams, code,
figures and checks.

```
made automatically (explainer-queue.js), for every ready lesson, one at a time:
          1 AI request writes the script (lesson-video.js, checked against the lesson)
                -> bridge POST /api/tts (edge-tts: Microsoft neural voices, free) -> one MP3 + word timings
                -> MP3 in SosFileStore (this device) + studyos-files KV (other devices)
```

```
Firestore studyos_explainers/{fileId}   (IndexedDB key 'exp:<fileId>'; breakdown.js loadExplainers)
{ topics: { [topicId]: {
    script: { v, title, scenes: [{ kind: title|keyterms|diagram|code|compare|figure|question|bullets,
                                   step /* -1 = none */, terms, items,
                                   lines: [{ say, frame?, highlight?, line?, reveal? }] }] },
    lessonHash,                // ai.hash([lesson, gaps]): a rewritten lesson makes it stale
    voice, lines: [{ s, d, w: [[t, d, text]] }],   // packLines: per line start/duration, word timings (ms)
    audioKey, cloudKey,        // SosFileStore id / studyos-files key of the MP3
    provider, model, savedAt } } }
```

- **The script teaches the same content.** `validateExplainer` requires every
  lesson step to have a scene; at most 20% can be missing, or a repair ask is
  sent. Every cue (a frame, a diagram id, a code line) must exist in the
  lesson, and bad cues are dropped. The narration must be 350-1500 words.
  The model only chooses visuals; StudyOS draws them (`explainer-stage.js`).
- **Timing comes from the voice.** The bridge's MP3 is CBR 48 kbps (6 bytes per ms),
  so the line starts add up with no drift. A question's answer line is
  preceded by a 3.5 s think gap, during which the audio is paused.
  `lesson-video-ui.js` runs on the audio's own clock. If the audio stalls for 4 s
  or errors, it falls back to the wall clock with captions.
- **Made automatically** (`explainer-queue.js`, started by `boot.js`). The
  maker runs only on a device whose bridge can record, in one tab there (a Web Lock),
  so a phone never spends a request and two devices never make the same video. It
  makes one lesson at a time, with a 15 s pause between lessons. It waits while any
  topic breakdown runs. If the provider is busy or rate-limited, it waits
  10 minutes. If there is a setup problem, it waits until the problem is fixed. A
  lesson that fails twice (`failures`, `failedHash`, `error` on its entry) is left
  alone until the lesson changes. A rewritten lesson (stale hash) is remade
  automatically. Watch plays a video as soon as it exists. Until then it says the
  video is on the way, with **Make it now** (`prioritize`), and it opens the video
  the moment it is done. Window events `sos-explainers` report each video's
  progress (`started`, `script`, `done`, `failed`), and a BroadcastChannel sends
  them to her other tabs.
- **Costs:** one AI request per lesson, plus one if a repair is needed. The voice
  is free. Each lesson writes one KV value of about 2-3 MB. Watching again costs
  nothing. "Remake this video" on the end card writes a new script.
- **Without the bridge** (for example on a phone), a video made on the PC plays
  from the cloud. If a lesson has no video yet, Watch says the PC makes it.
- Progress follows the video. The reader's place moves to the step being
  taught, the end marks the topic done, and the video counts as a lesson
  session. The per-device prefs are `localStorage.studyos_video_v1`
  `{rate, cc, voice}`, saved on a best-effort basis.

### `FileEntry.study` — `{ status, done, total, updatedAt }`

The row's summary ("Topics · 12"), so a file list never loads lessons. Plain
key — `_study` would be stripped on save. Written only when it changes; every
write is a save of the main doc. `null` (removed) deletes it.

### Flashcards

Ordinary `Card`s (§3b) via `deck.addExternal`, `sourceNoteId =
'topic_<fileId>_<topicId>'`, `moduleId` = the source file's module. Review a
topic with `{classId, noteId}`, a whole document with `{classId, notePrefix:
'topic_<fileId>_'}`. Regenerating a topic keeps cards with review history and
drops unreviewed ones it no longer produces. Removing a breakdown removes only
never-reviewed cards.

### AI settings — `localStorage['studyos_ai_v1']` (this device only)

`{ provider: 'bridge'|'anthropic'|'openai'|'gemini', keys, models, baseUrl }`.
**Never synced** — not in `dashboards/studyos`, not in Firestore, not sent to
the bridge. Keys are per device on purpose.

---

## 4. Persistence entry points

| Function | Writes | Line |
|---|---|---|
| `persist()` | `studyos_classes` + Firestore | 4415 |
| `persistEvents()` | `studyos_events` + Firestore | 4425 |
| `persistTasks()` | `studyos_tasks` + Firestore | 3838 |
| `persistTasks_()` | `studyos_tasks` + Firestore | 4426 |
| `persistNotes()` | `studyos_notes_v2` + Firestore | 3155 |
| `persistKsu()` | `studyos_ksu` + Firestore | 257 |
| `_sosFirebaseSave()` | the whole `dashboards/studyos` doc | 4401 |

Note `persistTasks` and `persistTasks_` are duplicates with identical bodies —
a cleanup candidate, but both are live call targets today.

---

## 5. Known correctness issues (F-3 and related)

### 5.1 Class-name rendering — it is an **escaping** bug, not a double-escape

The spec (F-3) states `Computer Organization & Architecture` renders as
`Computer Organization & amp` because names are "escaped twice between save and
render", and prescribes a migration to repair stored `&amp;`.

**Source says otherwise.** Class names are stored raw — `inp-class-name`'s value
is `.trim()`ed straight into `cls.name` (`studyos.js:826`) with no escaping on
the write path. The defect is on the **render** path: names are injected into
HTML *without* escaping, so the browser interprets `&` + following text as an
entity.

Confirmed unescaped sinks:

- `studyos.js:1214` — `item.innerHTML = cls.name` (sidebar)
- `studyos.js:3828` — `${ev.name}` in `.sos-pq-name` and `${cls.name}` in the
  meta line (priority queue)

Most other surfaces are already safe because they use `textContent`
(lines 1224, 1225, 3260, 3879, 3908, …), which is exactly why the bug shows in
the two places it does and not everywhere.

Consequences for the fix:

- The repair is to **escape at the sink**, not to un-escape stored data.
- A migration that rewrites stored `&amp;` → `&` would be **wrong and lossy**: a
  class legitimately named `R&amp;D` would be silently corrupted, and no stored
  name is double-escaped in the first place.
- An `escHtml()` already exists at `studyos.js:3148` (4 call sites). Reuse it.
- `js/d2l-sync.js:427` has a more complete `esc()` covering `& < > " '`.
  `escHtml()` covers only `& < >` — adequate for text nodes, **not** for
  attribute interpolation.

This is a correction to the spec, recorded here so F-3 is implemented against
what the code actually does.

### 5.2 Cold-load merge needs an explicit contract

`studyos.js:4605–4610` merges the remote Firestore doc with
`if (Array.isArray(remote.classes)) { classes = remote.classes; … }`. A remote
field that is absent or non-array leaves the local value untouched, so a genuine
"everything deleted" state may fail to replicate. Any Phase 0 store work (F-2)
must define this behavior explicitly rather than inherit it by accident.

### 5.3 Spec claims not borne out by source

- "Priority Queue rows are not clickable and have no completion affordance" —
  rows **are** clickable today: `item.onclick` at `studyos.js:3823` opens the
  task/event editor. The missing part is only the inline ▶ / ✓ / ⏭ affordances
  (S-2), not clickability.

---

## 6. Schema versioning plan

No `schemaVersion` field exists in any store today. The plan:

1. Introduce `studyos_schema_version` in localStorage; absent ⇒ treat as `1`.
2. `js/modules/migrate.js` holds an ordered array of
   `{ version, name, up(state) }`, each **idempotent**.
3. Run at boot, before the first render, after the defensive parse of §2.1.
4. Log one line: `schema v1 → vN, K migrations applied`.
5. Bump the target version in the same commit as the shape change, never after.

Acceptance for F-1 (per spec): loading with existing data logs the version line
and changes nothing visually. Because no migration exists yet, the first run
logs `schema v1 → v1, 0 migrations applied`.

---

## 7. Sync conflict policy

Decided per entity, by write frequency. The rule: **anything written many times
per session gets its own document.**

| Entity | Document | Conflict policy |
|---|---|---|
| classes, events, tasks, notes, ksu, d2l | `dashboards/studyos` (one doc) | Whole-document last-write-wins, on a 400 ms debounce |
| Notes (V's Notebook) | `dashboards/studyos_notebook` (was `studyos_notes/{moduleId}`) | Notebook's per-page sync ([notebook.md](notebook.md)) |
| **Flashcards + review state** | `studyos_cards/{classId}` | **Union by card fingerprint; newest `lastReview` wins** |
| **Study sessions** | `dashboards/studyos_sessions` | **Union by id** (append-only, so nothing is ever lost) |

### Why cards and sessions are not in the main document

They are the most write-heavy data in the app — one write per card graded,
dozens per session — and the most likely to change on two devices at once
(phone between classes, laptop at night). A whole-document `setDoc` from the
laptop would silently erase a phone session's entire review history, and
**nothing on screen would look wrong**. Losing a week of scheduling is worse
than losing a note precisely because it is invisible.

Union-by-fingerprint reduces the worst case to losing a single grade — only if
the same card is reviewed on two devices inside one sync window. Sessions are
append-only, so their union loses nothing at all.

### The stale-overwrite guard

Every per-document writer (`_fbSaveCards`, `_fbSaveSessions`, and the existing
`_fbSaveJournal`) refuses to write until this session has confirmed **real
server state** for that document at least once — `_cardsWhenServerSeen` and the
`_ssServerSeen` flag in `js/firebase-sync.js`. Without it, a cold start on a
second device would push an empty local deck over a full remote one before the
first snapshot arrived.

An empty result from the server counts as "seen": a class with no cards yet is
a legitimate state, and treating it as unconfirmed would block the first write
forever.

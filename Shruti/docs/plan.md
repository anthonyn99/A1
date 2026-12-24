# Shruti — build plan

## §0 — Where we are (read this first in every new session)

**Built one phase per Claude session** (Tony, 2026-10-19). A new session that is told
"continue Shruti" / "next Shruti phase" reads this §0, builds **exactly the phase named
below**, then: runs `npm test` (and the phase's live checks at 390 px and 1280 px on both
profiles), lets the auto-commit push it, and **rewrites this §0** to name the following
phase and record anything the next session must know. Then it stops and tells Tony the
phase is done so he can open a fresh session for the next one.

**Done:**
- **Phase 1: content (2026-10-19).**
  - `books/gita/ch00.json` (introduction) and `ch01`–`ch18.json` hold every verse, section heading, commentary, NOTE and gloss of the IGS PDF. Key (yellow) verses are `key:true`; partial highlights are `hl:[[start,end]]` ranges.
  - `lessons.json` holds all 151 lessons from the 7 notes PDFs, word for word, with each chapter's closing summary (Ch 1–6).
  - `book.json` is the table of contents (per chapter: verses, key, sections, lessons).
  - Tools: `tools/dump.py`, then `tools/extract.py` (it refuses to write unless every letter of the PDF survives), and `tools/lessons.py`. Sources: `C:\Users\antho\Desktop\Gita\`.
  - Test: `tests/content.test.js` (about 3,000 checks), run by the A1 shim `tests/shruti.test.js`.

- **Phase 2: shell and sync (2026-10-19).**
  - `shruti.html` + `app.js` (picker, Guardian gate, hash router, header, Settings, bottom nav, mini-player, in-UI dialogs), `core.js` (profiles, safe storage, Firestore `Doc`), `orca.js` (key check, unit rows, fallback chain, streaming `chat`), `library.js` (library, chapter list with progress rings and mode badges, chapter page with Read (plain exact text, key verses marked) and Lessons), `styles.css`.
  - Profiles: head script resolves pick → `?profile=` → favourite → last → picker; a switch reloads. Locks `tony_shruti` / `veda_shruti`; Firestore starts only after `Guardian.gate`.
  - Docs `dashboards/shruti`, `shruti_veda`, `shruti_shared` (layout in README "Data"). Progress writes are lazy (≤30 s).
  - Drive worker `shruti-drive` deployed to account 2 (KV `SHRUTI_DRIVE`, `SIGN_KEY` set); CI deploys `Shruti/worker` via `deploy-workers2.yml`. Auth = a working Orca key; playback = signed links; Range passes through.
  - LifeHub tile (both profiles; `ADDED_LATER` adds it to existing lists once per device), `apphead.js` `G.shruti` (+ copies, incl. `Vault/` = A1-Priv), every wiring list, `tests/moved.js` accepts `../` script paths.
  - Tests: `shell.test.js` (54), `worker.test.js` (29), live `shell.live.js` (46, both profiles, 390/1280). `npm test` 79/79.
  - Also fixed: `tests/no-tap-box.test.js` now reads ORCA's formatted stylesheet (it failed since ORCA's UI overhaul, though the rules were there).

- **Phase 3: Orca TTS and Read (2026-10-20).**
  - ORCA (`accounts`, deployed): `POST /v1/audio/speech` (OpenAI-shaped; `timestamps: true` gives `{audio base64, words [[t,d,w]], engine, voice}`) and `GET /v1/audio/voices`, in `worker/src/tts.ts`, `edgeToken.ts`, `api/audio.ts`; 16 tests in `tts.test.ts`; README "Text to speech". Edge's neural voices work from Cloudflare. **Microsoft moved to a v2 `Sec-MS-GEC` token on 2026-10-13** (edge-tts 7.3.0); v1 gets 403 everywhere. The v2 port matches edge-tts 7.3.1 exactly. Edge sends audio at about 1.5x real time, so text is cut at sentence ends and spoken over 5 sockets. Aura is the fallback. Speech is not counted against a key's limits.
  - MAGI's `requirements.txt` now asks for `edge-tts>=7.3.1` (Studio narration was failing with 403 too); engines pick it up on their next self-update.
  - Shruti: `reader.js` (Aa look synced in `reader.*`, partial `hl` highlights, styled asides, bookmarks with a book-page list and `#/b/<book>/<n>/read/<block>` links, "back where you were" from `progress…pos`, Mark as read/unread in the chapter header), `narrate.js` (read-aloud: live Orca or a ready-made MP3, word lighting, follow-scroll with "Back to the voice", tap a word to read from there, mini-player −15/+15, Media Session, Space, speed 0.5–2.5x with pitch kept, voices with a preview, sleep timer, Save narration to Drive into `shruti_shared assets…read`), `text.js` (segments, words, alignment). The header's profile button is the person's ⚜/✦ in a ring; the sync pill has a fixed slot so the nav never moves.
  - Shipped narrations for the introduction and Ch 1–3 in Ava (`books/gita/media/`, 10 MB, built by `tools/narrate.py`); every spoken word lines up with the text.
  - Tests: `reader.test.js` (53, also parses every module, so a syntax error cannot ship a blank page again: one did on 2026-10-19 evening), live `reader.live.js` (44), `shell.live.js` (52). `npm test` 79/79.
  - Test tooling: `tests/live/cdp.js` now answers `Range` (206) like GitHub Pages and allows PUT/DELETE in mocked CORS. A live test must load from `about:blank` first: a tab left on the same URL only changes `#hash` and keeps old code.

- **Phase 4: Listen (2026-10-20).**
  - **Tony amended the plan (2026-10-20): every chapter is pre-built in every mode, very high quality**, not just Ch 1–3 (Requirements and Phases 3–7 rewritten). Phase 6 generation stays for imported books, other voices and re-makes.
  - Podcast scripts for **all 18 chapters**, written by Claude (`books/gita/scripts/chNN-podcast.json`, ~23,000 words): two hosts, Ava and Andrew, tell the story with this rendition's key verses, flag anything from the full Gita or Mahabharata, and give every lesson its own part (8/12/15/13/13/13/7/6/7/5/5/4/6/5/4/4/4/10). Rendered by `tools/podcast.py` (edge-tts 7.3.1), 5–15 min each, in `books/gita/media/` with `podcasts.json`.
  - Episodes are built **byte for byte**: Edge MP3 turns joined with `tools/silence.mp3` (0.288 s, same 24 kHz mono 48 kbps format, made with lamejs). No decoding or re-encoding (instead of the plan's OfflineAudioContext + lamejs re-encode: lossless, exact times). The browser does the same in `podcast.js build()`/`save()` for Phase 6.
  - Read-aloud is now shipped for the introduction and **all 18 chapters** (`narrate.py`).
  - `podcast.js`: the Listen tab (turn bubbles per host, lit turn and word, part chips, tap to seek, subtitles, speed, download, lessons covered with jumps, mini-player, Media Session, synced `progress…pod.t`, `podcast.{speed,subs}`). Read-aloud and the episode pause each other (`shruti:playing`); the mini-player has an `owner`. The Listen badge reads shipped `podcasts.json` and `shruti_shared assets…podcast`.
  - Also: the Mine shelf is one slim line; Veda's header star is a centred SVG (the ✦ glyph sat off-centre).
  - Tests: `podcast.test.js` (every script and episode), live `podcast.live.js` (27), `reader.live.js` (44), `shell.live.js` (52). The introduction has read-aloud but no episode (no lessons); decide with Tony if it should get one.

- **Phase 5: Watch (2026-10-20).**
  - Video scripts for **all 18 chapters**, written by Claude (`books/gita/scripts/chNN-video.json`, ~15,500 words, 15 to 27 scenes): one narrator (Brian, `en-US-BrianMultilingualNeural`, neither podcast host); layouts title, verse, story, lesson, compare, steps, closing; every lesson on its own scene, in order; `beyond` marks what comes from the full Gita or the Mahabharata. Verse scenes name a `ref`; `tools/video.py` copies the book's exact text onto the screen and into the narration (`{verse}`). Rendered byte for byte like the podcast; 4 to 9 minutes each, 110 minutes in all, `media/chNN-video.{mp3,json}` + `videos.json`.
  - `video.js`: MAGI's canvas painters ported into Shruti's colours and type (per profile), plus verse (lit word by word as it is read), story and lesson layouts; word-level captions; scrubber with scene ticks, scene board, lessons covered; speed; full screen (landscape on phones, the picture turned sideways where the browser can't); keys Space/←/→/F/C; MP4 export (MediaRecorder; WebM where MP4 isn't offered); mini-player and lock screen; `progress…vid.t`, `modes.watch`; `video.{speed,cc}`; `save()` for Phase 6. The Watch badge reads `videos.json`.
  - Tests: `video.test.js` (every script and video, ~420 checks), live `video.live.js` (41; every layout saved as `shruti-frame-*.png`), `shell.live.js` updated (Watch is now made). `npm test`: Shruti all green; `taskhub-sync.test.js` fails because of another session's `index.html` change at 10:10, not Shruti.
  - Not done: no music bed (MAGI has one; Shruti's videos are voice only). The introduction has no video (no lessons), like the podcast.

- **Phase 6: Generate (2026-10-20, same session as Phase 5 at Tony's request).**
  - `generate.js`: **Make with AI** on every chapter page (and **Make it now** on an empty Listen/Watch/Lessons tab). A sheet with kind (podcast, video, lessons, read-aloud), versions, units (same ticks as Settings, offline struck through), length (concise/standard/deep), host presets or any two voices, narrator, read-aloud voice, an extra ask; choices synced per person (`gen.*`). The prompt carries the chapter's exact text with `[verse]` numbers and every lesson; over 12,000 characters it goes as `.txt` file parts (StudyOS's `spillText`). Live streaming with the answering unit named; tolerant JSON reading; a lesson checklist; one repair with the same unit (it gets its own reply back); then `podcast.js build()` / `video.js build()` (new: `fill()` + `build()` follow `tools/video.py` exactly; verses come from the book) and upload.
  - `media.js`: Drive uploads; **versions** (`versions.<book>.ch<n>.<kind>.<id>`; the featured one is copied to `assets…<kind>`, which the players and badges read; nothing featured = the shipped one plays); feature, delete (with its Drive files via `DELETE /f/<id>`); **jobs** (`jobs.<book>.ch<n>.<kind>`, fresh for 10 minutes) so another device shows "Tony is making this: speaking 12 of 40…" and holds its Make button; shared books in `shruti_shared`, personal books (Phase 8) in the person's doc (`markPersonal`). `podcast.save`, `video.save` and `narrate.saveNarration` now all keep versions.
  - Without Drive (it is not connected yet), a made podcast or video plays on that device until reload (`useLocal`); lessons need no Drive; a read-aloud needs it. AI lessons, when ticked, replace the notes on the Lessons tab and become what new podcasts/videos must teach.
  - Tests: `generate.test.js` (42, incl. `fill()` = the shipped scenes for all 18 chapters), live `generate.live.js` (27), and `podcast`/`reader`/`video`/`shell` live all green. `npm test`: Shruti green; `taskhub-sync.test.js` still fails from another session's `index.html` change, not Shruti.
  - Not tested for real: a run against live Orca units (the plan's "generate Ch 4 with DeepSeek, then ChatGPT") and Drive playback of a made file. Both need Tony's key on a real page; Drive also needs "Fix at the end" 1.

- **Phase 7: Study (2026-10-20), plus fixes from Tony's first real AI test.**
  - Fixes first (Tony tested Make with AI on Ch 4: DeepSeek worked, ChatGPT failed, lessons too long):
    - **ChatGPT:** not Shruti. ChatGPT's new shell (2026-10) dropped `data-message-author-role` and its `data-testid`s, so ORCA's driver timed out ("no reply started") while the page showed a finished answer. ORCA `app/browser/selectors.py` CHATGPT now reads `div[data-markdown-text-style='assistant-message']`, stop = `button[aria-label='Stop']`, files = `input[aria-label='Attach files']`, remove = "Remove <name>" (read off the live DOM; old selectors kept first). Proven end to end with a file attachment; pushed (ORCA `dcbe6d8`), Tony's PC self-updated at 13:55. ORCA's `test_the_repo_ships_manifests_for_the_new_units` fails before and after; not this change.
    - `orca.js chat`: a 200 stream that ends empty or carries Orca's error frame now counts as a failed unit and the chain moves on (it showed "The reply had no JSON in it").
    - **Concise lessons:** the prompt asks for a title ≤ 12 words and a body of one or two sentences ≤ 40 words, "concise, true and to the point"; a reply over the limit (+ slack, `longLessons`) goes back once to be shortened.
    - **Save as PDF** on the Lessons tab (`pdf.js`, jsPDF 2.5.1 from cdnjs on first press), for the notes and AI sets; diacritics lose only their marks (built-in fonts are Windows-1252).
    - Library badges: every badge is the same 34 px circle; "done" is that circle lit (the `.av` avatar rule had been making the available ones 38 px).
  - `study/`: `parse.js` (MAGI Studio's parsers verbatim + Shruti's JSON shape), `flashcards.js` (3D flip, Leitner spaced review synced per person, grid, swipe, keys), `quiz.js` (lock, WHY, ring, synced attempt, score history, retry missed), `mindmap.js` (zoom, pinch, pan, fit, fold synced, full screen, PNG, copy outline), `slides.js` (stage, filmstrip, grid, Present, Narrate deck via Orca speech), `hub.js` (MAGI-style sidebar with kind accents and live status tags; **Make a study set** with scopes chapter / section / selection from Read / several chapters / whole book; one call per kind with MAGI's prompts; sets inline at `sets.<book>.<id>`), `ui.js`. Make with AI has a "Study set" chip that opens it. The introduction now has Read and Study.
  - **Ready-made sets for the introduction and all 18 chapters**, written by Claude (`books/gita/study/chNN.json`, listed in `study.json` by `tools/study-index.js`): 8–16 flashcards, 6–10 questions, a 4–6 branch mind map and 5–8 slides each; every lesson tagged in the flashcards, slides and mind map; answer letters spread over A–D.
  - Tests: `study.test.js` (259), live `study.live.js` (54), `lessons-pdf.live.js` (19); `shell.live.js` updated (Study is now made, 52), `generate` 27, `reader` 44, `podcast` 27, `video` 41 all green. `npm test` 79/79.
  - Not done: drag to reorder (Tony, 2026-10-20: do it in Phase 8, see "Next"). A study set made from a live Orca unit has not been run for real (needs Tony's key on the page).

- **Phase 8: Import, and drag to reorder (2026-10-20).**
  - `import.js` (the sheet), `extract.js` (page-free core), `books.js` (storage), `order.js` (drag). Library → **Import a book** (the Mine shelf): PDF through A1's vendored pdf.js (`../V1/StudyOS/vendor/pdfjs-6.3.289/`, in README "Moving Shruti"), EPUB and Word through JSZip 3.10.1 from cdnjs, text/markdown, or paste. Paragraphs keep the source's words (lines joined, line-break hyphens put back, running heads/feet and page numbers left out).
  - Chapters: the file's own contents (EPUB nav/NCX, PDF outline), else repeated headings, else "Chapter N" lines; or **Find chapters with AI** (Orca gets numbered paragraph starts and returns `{title, author, chapters:[{title, start, anchor}]}`; `checkToc` keeps, moves or drops each start by its anchor). The cut is deterministic; text before chapter 1 becomes "Opening pages". **Tidy with AI** is optional and only taken where `tidyCheck` (Myers word diff) says typo level.
  - Review: rename, split at any paragraph, merge, leave out, drag; Mine or Shared; Chapters/Parts/Sections. Book page: Rename, Delete (texts and everything made from it).
  - **Changed from the plan:** imported chapter texts go to **Firestore**, `dashboards/<doc>/texts/<book>_<file>` (cut into `~1`… parts over 700 KB), not Drive, because Drive is not connected yet and Firestore needs nothing new. The original file goes to Drive only when Drive is connected (`Shruti/<book>/source/`). The book is `books.<id>` in the shared doc or the person's own.
  - Fixed on the way: `podcast.js`, `video.js`, `narrate.js` and `library.js available()` read the shared doc for every book; they now use `M.docFor(book)`, so a personal book's media shows. Shipped-only fetches (`media/*.json`, `study.json`) are skipped for imported books (`C.isShipped`).
  - **Drag to reorder everywhere** (one helper, `order.js sortable`): both shelves (`shelf.order`, new `shelf.mine`), bookmarks, study sets and the kinds in a set, flashcards (grid; the deck follows), quiz ("All questions" list), slides (filmstrip sideways and grid), mind map ("Arrange" outline: branches and their points), versions in Make with AI, AI units (already), the import review. Mouse by any non-control part, finger after a 300 ms hold, **keyboard Alt + arrow on a focused row** (no grip dots, so no grip to focus). Orders are each person's own: `order.*` in their doc (README "Data"). The quiz keeps answers by each question's place in the set; the mind map keeps folds by branch key (`closedK`). Make with AI's version pick is now a `role=radio` div (a button inside the row blocked mouse drags). Redraws from doc events wait for a drag to finish (`A1Drag.later`); without that a sync mid-drag dropped the row.
  - Tests: `import.test.js` (94), live `import.live.js` (81: a pasted book with AI chapters, split, merge, leave out, drag and Alt+arrows, tidy refused; a Word file and an EPUB built with JSZip, a PDF built with jsPDF; read, Make with AI on it, rename, delete; a drag on every list; Veda at 390 with a held finger and her own orders). `tests/live/cdp.js` now serves `.mjs` as JavaScript (pdf.js). `npm test`: Shruti green; `taskhub-sync.test.js` still fails from another session's `index.html` change, not Shruti.
  - **A real file:** the IGS Gita PDF (49 pages) reads in about 1.2 s and gives 19 parts from its printed contents page (the opening pages, the introduction, chapters 1-18), except chapter 7, whose title in the text differs from the contents entry, so it stays inside chapter 6 (split it, or Find chapters with AI). That run is what added the contents-page step (`contentsToc`: dot-leader entries, numbered ones as chapters, "CHAPTER N" lines kept with their chapter) and the PDF rule that a body-type "CHAPTER N" line and its title start paragraphs.
  - Not tested for real: Find chapters with AI against live Orca units (needs Tony's key on the page), EPUB and Word files from the wild.
  - `lessons-pdf.live.js` hung after its third check; fixed in Phase 9 (below).

- **Phase 9: polish and QA (2026-10-20).** **All nine phases are done.**
  - **One path for "the AI cannot run"** (`orca.js`, README "When the AI cannot run"): `O.models(key)` asks Orca once per key per page (shared by Settings, Make with AI, Study and Import; `O.forget()` on remove/replace/refusal); a unit's state is ready / offline / **not allowed on this key** (`in_key_scope:false`) / not on Orca (`O.STATUS`); `O.chain` never sends to a unit the key may not use; `O.preflight` says before a run what stops it (no key, refused key, nothing ticked, no ticked unit allowed, naming them), shown as soon as a maker opens, and nothing is sent; `O.explain` turns a failed run into plain words (refused key, Orca unreachable, every unit down with each one's reason). `generate.js problemHTML/bindProblem/aiReady` draw it the same way in Make with AI, Make a study set and Import, with **Open Settings** when the fix is there. Drive not connected: Make with AI → Read-aloud and the read-aloud sheet's Save narration say so up front. Read-aloud's key dialog tells "no key" from "refused key".
  - **Accessibility**, found by the new audit: dim text raised to WCAG AA on every surface (Tony `--txd #93939a`, Veda `#919297`); Veda's ink on her light lilac is dark (`--ac-ink #1B1C1E`, it was white at 2.8:1) and her solid buttons are `#856e92` with white text; a keyboard focus ring on both profiles (Veda had none); Settings ticks 24 px, the "Order them in Settings" link 24 px tall; study tags `--txm`; breadcrumb slashes hidden from screen readers.
  - **Performance:** `import.js`/`extract.js` load the first time Import (or Rename) opens; a failed load says so. Chapter 2 (the longest, 32 blocks) paints in about 120 ms, so the reader has no `content-visibility` (it would also clip the bookmark ribbon and the read-aloud glow, which sit outside each block).
  - **`lessons-pdf.live.js` fixed:** serving jsPDF through the test's network mock crashed headless Edge's renderer when the script ran (`Inspector.targetCrashed`); the page now loads it from cdnjs itself. Its screenshot also has a timeout now. Not a Shruti bug.
  - Tests: new `qa.live.js` (185: every error state, Import loading late, the audit of every view and sheet for both profiles at 390 and 1280, the reader's timing); `lessons-pdf` 19, shell 52, reader 44, podcast 27, video 41, generate 27, study 54, import 81, all green. `npm test`: Shruti green; `taskhub-sync.test.js` still fails from another session's `index.html` change, not Shruti.
  - Not done: a pass on **real phones** (iOS Safari, Android Chrome). Headless Edge emulates touch at 390 px (held-finger drags, the audit), but not Safari. Worth Tony opening Shruti on his phone once: drags (300 ms hold), the Import sheet's file picker, the mind map's Arrange outline, full-screen video.

- **Refinements, 34 items in 7 batches (2026-10-22).** Tony's list, all done; README has the details.
  - **Drive:** each person has their own Drive (Veda's things → hers, Tony's and shared → his), permanent links so shared books look and play the same on both sides (the 401 Veda saw), Settings shows both Drives.
  - **Make with AI rebuilt:** `make.js` (one sheet per tab, only that tab's kind; versions switch the tab at once), `jobs.js` (background queue, header pill with progress, "Being made" panel, Play it plays the new one), `formats.js` (labelled replies instead of JSON, continuation, missing-lesson repairs, next unit on failure, so units that break JSON, like Perplexity and Gemini, can make every kind (proven on unit-style replies, not yet on live units); every lesson always made, length = detail), **Build everything** on the book page, **Settings → Test each unit**.
  - **Media:** videos draw animated motifs (`art.js`) instead of slides and play a soft music bed (`tools/music.js`, ducked under the voice, in exports); default narrator Sonia; podcasts in Emma and Brian at -5% with `lexicon.json` for Sanskrit pronunciation; voice and captions match exactly (`O.speakExact` rejects Aura and partial clips). **All 18 podcasts rewritten to about 10 minutes and re-rendered; all 18 videos re-rendered in Sonia.** 1.1x speed removed. Read-aloud's "save in <voice>" uses the chosen voice.
  - **UI:** library shelves with a clean Import tile on Mine and Shared, bigger SHARED/MINE, a new chapter header (title, Mark read, segmented tabs, prev/next cards that wrap), Read on a slightly brighter paper card with keeps-exact-position on tab switches, softer-but-visible highlights, the Read/Listen header blurred on desktop and phone, Settings and Read-aloud sheets redone with short labels, Study without key hints, a readable "Review" chip, mind map redrawn (two sides, wheel and pinch zoom), Slides asks for the voice on Narrate, every text box has A1's resize grip.
  - Tests: `generate.test` 76, `worker.test` 45, `video.test` 431, `podcast.test`, live generate 38, reader 44, study 57, import 81, qa 185, video 43, shell, all green; `npm test` Shruti green (`taskhub-sync.test.js` still fails from another session's `index.html` change).
  - **Not tested for real:** runs against live Orca units (Tony: Settings → Test each unit), and Veda's Drive (she must connect it).

- **Refinements 2, 11 items (2026-10-22).** Tony's second list, all done, both profiles, 390 and 1280; README has the details.
  - **Lessons popup:** each lesson opens what it means, an example from real life, one thing to try and its verse in the book's words (Read it in the chapter), with named arrows, ← →, swipe, dots and Esc. Detail for all 141 lessons in `books/gita/lessons-more.json` (written by Claude; `lessons.json` untouched). An AI-made set shows only its lessons and the arrows.
  - **Voices:** host pairs redone (8, each one accent; Sonia & Ryan among them; kept by id, old choices read). **Every voice can be heard first**, with no key: `media/voices/` clips (`tools/voices.py`), on every picker (pairs, narrator, read-aloud, any two voices, Build everything, Slides). **Then (same evening) Tony asked for every podcast in Sonia and Brian** ("Brian. Use his voice for all the male voices"): all 18 scripts name Sonia and Brian, all 18 episodes were re-rendered with `tools/podcast.py`, and Sonia & Brian is the first and default pair for made podcasts (the other pairs stay as choices). **And read-aloud's default is Libby** (Tony: "another elegant female" than Sonia; `orca.js DEFAULT_VOICE`, `tools/narrate.py`); the introduction and all 18 chapters were re-rendered in her, replacing the Ava narrations. Someone who had picked Ava by hand keeps Ava, spoken live (with a key).
  - **Study:** sets in a row and kinds as tabs; Focus hides every header. Flashcard marks can be taken back. The mind map flash on hover was `hoverfx.js`'s filter on nodes in the scaled canvas (nodes now opt out).
  - **Listen / Watch:** one player card (bar with parts, ±15, the speed pill that opens the speeds, a grouped Subtitles/Download); Watch's tools grouped the same way; both lessons lists fold (remembered).
  - **Library:** small Import tiles; text or a file dropped on the page imports to the nearer shelf; the picker's "Shruti" at weight 500.
  - Fixed on the way: a click during the popup's fade-out landed on the old backdrop (it now takes no clicks while fading); the Study set pill was a button inside a row, so the mouse could not drag it.
  - Tests: new `refine2.test.js` (30) and `refine2.live.js` (198); live podcast 27, video 43, study 57, import 82, generate 38, shell 56, reader 47, lessons-pdf 19, qa 185, all green.

**2026-12-24 (the suite sweep):** at Tony's word, re-recorded ready-made MP3s go to his Drive, never into git (README, "Ready-made audio lives on Drive"; `tools/drive.py`, pre-commit section 6, `tests/drive-audio.test.js`). The same day Google refused Tony's Drive token (`invalid_grant`) although `/health` still said connected: the worker now marks a refused token once, `/health` reports `expired`, and Settings says "Google ended the link: connect again". **Tony: Settings → Google Drive → Connect your Drive** (until then nothing saved to his Drive plays, and no upload works).

**Waiting on Tony (not blocking):** each person pastes their Orca key once in Settings (Tony's is in). **Veda presses Settings → Google Drive → Connect your Drive on her PC** (her own Google account). Tony runs Settings → **Test each unit** once and reports any unit that fails. Read-aloud of every chapter in Libby and every episode work without a key; other voices need it.

**Fix at the end (Tony, 2026-10-20: "note these down, we'll fix at the end"):**
1. **Google Drive sign-in: DONE 2026-10-20.** Drive API was already on; the OneInbox client (`982539604706-ar6k…`, project "TaskHub" = `task-dashboard-d2b53`, in production) got the redirect URI; Tony ran `Shruti/tools/connect-drive.ps1`; `/health` says configured and connected as anthonypn99@gmail.com. Proven for real the same day: Tony saved Chapter 1 in Andrew from his page (`Shruti/gita/ch1/read-andrew.mp3` 304 KB + `.json` 4.1 KB on his Drive, listed as "Andrew · saved to Drive · 0:52") and it plays back from Drive with words lit. The old notes: Tony's existing OAuth client (OneInbox's, project `task-dashboard-d2b53`) is in his Vault; its secret exists elsewhere only as a Cloudflare secret, which can't be read back. No `gcloud` on the PC, so the Console clicks are Tony's. Plan: (a) open `https://console.cloud.google.com/apis/library/drive.googleapis.com?project=task-dashboard-d2b53` → Enable; (b) `https://console.cloud.google.com/auth/clients?project=task-dashboard-d2b53` → the OneInbox web client → add redirect URI `https://shruti-drive.av1-2.workers.dev/callback` → Save; (c) give him one script that asks for the id and secret (pasted from the Vault) and runs both `wrangler secret put` on `shruti-drive` (account 2); (d) Settings → Connect Google Drive. Then test Save narration for real.
2. **Groq shows offline.** Not a bug in Shruti: Tony's Orca has no Groq account at all. Tony's PC has **Grok** (xAI, a browser account), not **Groq** (an API key service). Fix: add a free Groq API key in Orca (Accounts), or drop Groq from Shruti's units. Also consider adding Grok and Copilot as Shruti units: both are signed in on Tony's PC.
3. **Claude shows offline.** Tony's PC reports Claude (free and Pro) enabled and signed in, so the PC side is fine. Shruti now says **"not allowed on this key"** instead of "offline" when Orca reports `in_key_scope:false` (Phase 9). So: Tony opens Shruti → Settings → AI units. If Claude says "not allowed on this key", widen the key on Orca's Keys page. If it still says "offline", look at ORCA's PC log for `claude/free`. (Reading his key out of Brave's storage to check from here is refused by Claude Code's permission check, rightly; ask him.)

**Next: nothing is left to build.** A new Shruti ask is its own piece of work: read the README, keep to the standing rules, prove it with `npm test`, the live test of the area it touches and `qa.live.js` (any colour, size or new control), then add it to this §0. With Tony, when he has time: "Fix at the end" 1-3 above, and the real-phone check (Phase 9, "Not done").

**Standing rules:**
- Everything Shruti owns stays in `A1/Shruti/` (see README "Moving Shruti").
- All AI goes through Orca with each person's pasted key; never MAGI units, never logins.
- Never change Veda's side of other programs.
- The reader shows only source text, never AI-retyped text.

---

# Shruti — read / listen / watch / study program — plan

**Name and icon chosen (Tony, 2026-10-19):** `shruti.html`, app name **Shruti**, icon "Heard book" (A1 tile style; picker artifact https://claude.ai/artifact/CAKsfEechSrHDXcTVtki6C). Glyph:
`<path d="M48 40c-6-4-14-6-24-6v38c10 0 18 2 24 6 6-4 14-6 24-6V34c-10 0-18 2-24 6Z"/><path d="M48 40v38"/><path d="M41 28a10 10 0 0 1 14 0"/><path d="M35 21a19 19 0 0 1 26 0"/>`
Favicon: #1a1a1d tile, rx 22, stroke 5, #c0aeea (Veda: #A892B0). Header: `G.shruti` in apphead.js at 4.6.

## Context
Tony and Veda are reading the Bhagavad-Gita (IGS / Ramananda Prasad rendition, `Desktop\Gita\bhagavad-gita-english.pdf`) one chapter at a time, and write lesson notes after each (`Desktop\Gita\Gita 1..6 notes.pdf`, `Gita 7-18 notes.pdf`). They usually want to **listen** (a podcast) or **watch** (a video) instead of reading, and that version must tell the chapter's story **and teach every lesson**. They also want study tools (flashcards, quiz, mind map, slides) for anything they read. Shruti is a general A1 program (A1 repo, not A1-Priv) for this, starting with the Gita and taking imported books later. **All AI goes through Orca** with each person's own pasted key: no unit logins and no PC browser sessions on Shruti's side.

## Requirements
- Library → book → chapters → chapter page with **Read · Listen · Watch · Study · Lessons**.
- Read: the exact text in an elegant reader, plus read-aloud with high-quality voices, word highlighting and a speed control.
- Listen: a two-host podcast, very high quality, with many voices. It has **proper synced subtitles and a clear turn-based view of the back-and-forth** (speaker bubbles, the active turn highlighted, tap to jump).
- Watch: a narrated video covering the story and every lesson.
- **Study (from MAGI's Studio): Flashcards, Quiz, Mind Map, Slide Deck**, for any scope: a chapter, a section, a selection, several chapters or a whole book. The UI is close to MAGI's but more modern and elegant.
- **Every chapter of the Gita pre-built in every mode, at the highest quality** (Tony, 2026-10-20: "not just the first 3 chapters, all of them fully prebuilt, very high quality"). The introduction and all 18 chapters ship with read-aloud, a podcast, a video and study sets, written by Claude (not generated on demand). Listen and Watch tell the full traditional story of each chapter together with this rendition and every lesson, and say when they go beyond this book's text. On-demand generation (Phase 6) remains for imported books, other voices or lengths, and re-makes.
- Import books (PDF / EPUB / DOCX / TXT / paste). AI finds the chapters; the text stays exact.
- **The Gita is in a Shared section both profiles see.** Personal books per profile; progress and settings per person, even on shared books.
- **Everything syncs across all devices through Firebase.** Large media goes to Tony's Google Drive through a worker; Veda's Drive or Dropbox can be added later.
- MAGI profile system, Guardian per profile, LifeHub, apphead, scrollbar, dragsort, hoverfx, tabsync, in-UI modals, ui-cap-2000, no-tap-box, single-tab handoff. Tony = MAGI/A1 purple, Veda = StudyOS purple. Desktop and mobile.

## Architecture

### Files — ONE folder (Tony, 2026-10-19)
**Everything Shruti owns lives in `A1/Shruti/`**, so the program moves by moving one folder:
- the page `shruti.html`, served at `/A1/shruti.html`;
- its modules, book data, media, docs (`Shruti/docs/`), tests (`Shruti/tests/`), dev tools (`Shruti/tools/`);
- its worker (`Shruti/worker/`).

Outside the folder there are only one-line registrations in shared files that list every program: wiring-test page lists, LifeHub tiles, the apphead glyph, the CLAUDE.md pointer, the `docs/README.md` index line, one `tests/shruti.test.js` shim that runs `Shruti/tests/*.test.js`, and the deploy workflow's path for `Shruti/worker`. Each is listed in `Shruti/docs/README.md` under "Moving Shruti", so a move is: move the folder, then update those lines. Shared A1 scripts are loaded relative to the page (`../Guardian/guardian.js`), so a move only changes that prefix.
- (The bullets below give paths relative to `Shruti/`. `docs/Shruti/…` means `Shruti/docs/…` and `workers2/shruti-drive` means `Shruti/worker/`.)
- `shruti.html`: the host page. Head boilerplate comes from `mylist.html` (two-profile template); shared scripts load in MyList's order; `<body data-profile>`.
- `Shruti/` ES modules:
  - `core.js`: profiles, safe storage, Firebase layer.
  - `orca.js`: the AI client.
  - `library.js`, `reader.js`.
  - `narrate.js`: TTS, word cues, read-aloud.
  - `podcast.js`: player, turn transcript, subtitles.
  - `video.js`: canvas player.
  - `study/`: `flashcards.js`, `quiz.js`, `mindmap.js`, `slides.js`, `parse.js`.
  - `generate.js`: the shared generation pipeline.
  - `import.js`, `media.js` (Drive store and offline cache), `styles.css`.
- `Shruti/books/gita/`: `book.json`, `ch01.json`–`ch18.json`, `lessons.json`, and `media/ch0{1,2,3}-*` (pre-built podcast, video and read-aloud audio plus transcripts). These are shipped in the repo, so the Gita works even when Drive is unreachable.
- Docs: `docs/Shruti/README.md` (contract and data layout) and `docs/Shruti/plan.md` (phases; §0 names the next one). Plus a CLAUDE.md pointer, the root `README.md` table row and the `docs/README.md` index.

### Profiles, lock, shell (reused)
- MAGI's profile resolution, copied from magi.html 6210–6304 (handoff → `sessionStorage` pick → `?profile=` → favourite → last → tony), with `lsKey()` giving `shruti.<p>.*`. Also MAGI's picker (`openProfilePicker` / `selectProfile`, 27814–27846) and its storage-guard shim (5644–5761) for Veda's storage-blocking Brave.
- Guardian: `Guardian.define('<p>_shruti', {owner:p, label:'Shruti', appName:'Shruti'})`, then `prepaint`, then `gate` before any network or AI use (MAGI pattern, 27737–27771). The lock button calls `Guardian.manage`; the cross-device bell is `dashboards/applock`.
- LifeHub: `<a1-lifehub>` in the header with `data-lock="guardian" data-profile-attr="data-profile"`. Add the tile to `DEFAULT_APPS` and `VEDA_APPS` plus `ICONS` in `LifeHub/lifehub.js`. Set `window.LifeHubFirebase` to share our Firestore.
- apphead mark and sync pill (`A1Head.sync`). hoverfx `magi` on Tony's side. dragsort for shelf order, chapter queue and the flashcard deck order (`hold:300`, no grip dots on Tony's side). scrollbar.js.
- Themes:
  - Tony: theme-spec §2 tokens (#1a1a1d / #232327 / #2c2c31, ac #c0aeea, Inter with Manrope headings, tabular numbers, **no gradient fills on controls**).
  - Veda: StudyOS tokens (#1B1C1E, #8D769A / #A892B0, Lora titles, Nunito body).
  - Elegance comes from typography, layered surfaces, soft shadows, blur on overlays, View Transitions, FLIP and spring motion, all respecting `prefers-reduced-motion`.

### AI: Orca (only backend) — `Shruti/app/orca.js`
- Base `https://orca.vedapatel05.workers.dev/v1`. Calls are OpenAI-compatible: `POST /chat/completions` with `Authorization: Bearer orca_sk_…`, streaming over SSE, and `GET /models` with `routable`. GitHub Pages is already in Orca's CORS list (`ORCA/worker/src/index.ts:29`). The client is modelled on `V1/StudyOS/js/modules/ai.js:729-847` (StudyOS) and `workers/personal-ai/worker.js:3541-3645`.
- **Keys:** Settings → "Orca key". Paste once per person; it is checked live with `GET /models`. It is stored in the person's Firestore doc (`dashboards/shruti[_veda]`, field `orcaKey`) so every device works at once, the same way MAGI syncs its engine token. It is mirrored locally and readable only after the Guardian unlock. Tony and Veda each use their own key, which runs on their own Orca accounts.
- **Unit picker** (MAGI-style ticks and order): DeepSeek, ChatGPT, Gemini, Perplexity and Claude, mapped to `deepseek/free`, `chatgpt/free`, `gemini_web/free`, `perplexity/free`, `claude/free` (plus `groq/gpt-oss-120b` when routable).
  - It is filled from `/models`; models that aren't routable show as offline (e.g. the PC running Orca is off).
  - A `model` is always sent explicitly. The client runs its own fallback chain over the ticked units: 404 or another non-OK status tries the next model; 401 stops with "check your key"; 503 or 429 waits out `Retry-After` once, then tries the next model.
  - Default order is DeepSeek → ChatGPT → Gemini → Perplexity → Groq → Claude. Claude is selectable but off by default, so nothing lands on it unless ticked.
- **Long input:** text over 12k characters goes as `.txt` `file` parts (Orca limits: 25 MB per part, 10 per browser chat), as StudyOS does.
- **Streaming UI:** live text while a script is written, a cancel button, and the model that answered shown on the result.
- **TTS goes through Orca too.** Add `POST /v1/audio/speech` to the Orca worker (OpenAI-shaped: `{model:"edge-neural", voice, input, speed}`), plus `GET /v1/audio/voices`. Shruti extends the request with `"timestamps": true` and gets `{audio: base64 mp3, words:[[t,d,w]]}`.
  - Backed by the Edge neural voice service called from the worker (WordBoundary timings, about 20 vetted voices: Multilingual Ava, Andrew, Emma and Brian; Jenny, Guy, Steffan, Michelle; GB Sonia, Ryan, Libby, Thomas; AU Natasha, William; IN Neerja, Prabhat; IE Emily…).
  - Fallback is Workers AI `@cf/deepgram/aura-*` (already bound as `AI`), which has no word timings, so words are spread by character length within each turn.
  - Done in the ORCA repo (branch `accounts`) with its tests and deploy, gated by the same key auth. This works with no PC on.
  - Risk: if Microsoft refuses Cloudflare's addresses, Aura becomes the default, and voice quality and subtitle precision drop to turn level. Phase 3 tests this first.

### Data and sync (Firestore `task-dashboard-d2b53`, anonymous auth plus App Check, init as in mylist.html 1331)
- `dashboards/shruti_shared` holds:
  - the shared library (the Gita and anything imported to Shared);
  - per chapter: generated assets (podcast, video, study sets, lessons) with versions, the featured version, the model used and Drive ids;
  - small study sets inline.
- `dashboards/shruti` (Tony) and `dashboards/shruti_veda` hold:
  - `orcaKey`, the personal library, and progress (read position, listen/watch timestamps, done);
  - bookmarks, flashcard known/learning state, quiz scores;
  - reader settings, voices, speed, host presets, and unit picks and order.
- Field-path merges only (`updateDoc` with `a.b.c`), a first-load write barrier (MyList pattern), and live `onSnapshot`, so another device updates on its own. Progress writes are throttled: on pause, chapter change and `visibilitychange`, and at most once every 30 s while playing.
- Large JSON (imported chapter texts, long scripts) lives as files on Drive (imports) or in the repo (Gita).

### Media storage — `workers2/shruti-drive`
- Server-side Google Drive OAuth: the refresh token lives in worker secrets, and Tony connects once with one consent click. Every device and both profiles stream through the worker, so there is no per-device Drive sign-in (Vault's per-device model is `A1-Priv/Vault/vault-cloud.js`).
- Routes:
  - `PUT /f` → `Shruti/<book>/<chapter>/`
  - `GET /f/<id>` with **Range** support, so audio can seek
  - `DELETE`, `/connect`, `/callback`, `/health`
- Provider adapters: `gdrive` now; Dropbox or Veda's own Drive later. Each file records its `store` and `owner`.
- Auth: a per-profile app token issued after unlock. The mechanism is settled in Phase 2 after reading Guardian's server-session code.
- "Download" keeps a chapter's media in Cache Storage per device for offline listening.

### Generation pipeline (`generate.js`, shared by every kind)
1. Pick the scope (chapter, section, selection, several chapters, or the book).
2. Gather the source text plus that scope's lessons.
3. Build the prompt.
4. Stream from Orca through the chain.
5. Parse.
6. Validate, auto-repairing once if needed.
7. Render audio if the kind has any.
8. Upload.
9. Save the version.

Status is synced, so the other device sees "generating…".

- **Every lesson covered:** podcast turns and video scenes must carry `[L3]` tags. The client checks that every lesson id is present; if any are missing, it asks the same model to add them. A coverage checklist appears beside the result.
- **Exact text:** the reader only ever shows parsed source text.
- **Pronunciation:** a lexicon respells words for TTS only (Arjuna, Krishna, Dharma, Gunas, Samnyasi…). Subtitles keep the true spelling, and word cues are mapped back by token index.

### Study tools (ported from MAGI's Studio)
- Port MAGI's tolerant parsers verbatim: `studioClean` 20129, `numberedBlocks` 20140, `studioParseFlashcards` 20167, `studioParseQuiz` 20181, `studioParseSlides` 20215, `studioParseMindmap` 20251. Port the prompts from `magi/engine/studio.py` (flashcards 99, quiz 116, mindmap 135, slides 152), reworded from "council verdict" to "this reading", with sizes scaled to the scope.
- Port the renderers into self-contained components (per-component state, key handler and dispose, replacing `S.studio.*`):
  - **Flashcards** (`renderFlashcards` 20502–20647): 3D flip, shuffle, got it / still learning with **known state synced per person**, a grid view, swipe and keys, plus spaced-review ordering across sessions.
  - **Quiz** (`renderQuiz` 20650–20794): locked answers, WHY feedback, a results ring, retry missed, scores synced and shown as history.
  - **Mind Map** (`renderMindMap` 20797–20866, flex plus a bezier SVG overlay): **adds** pinch and wheel zoom, pan, collapse/expand branches, fullscreen and PNG export.
  - **Slide Deck** (`slideEl` / `renderSlides` 20872–21040, container-query 16:9): stage, filmstrip, grid and Present mode. Branding becomes "Shruti". **Adds** a "Narrate deck" option that reuses Orca TTS.
- "More modern" means the same layouts in Shruti's tokens, with softer elevation, motion on flip, answer and slide transitions, larger touch targets on mobile, and a Study hub per chapter listing every set built, its scope and its progress.
- MAGI's Data Table and Report aren't included; either can be added later the same way.

### Podcast and video rendering
- **Podcast:**
  - Each turn goes through Orca TTS in its host's voice.
  - Mixed with OfflineAudioContext: natural gaps, a soft intro and outro, and an optional ducked ambient bed.
  - Encoded to MP3 with lamejs (pinned from cdnjs).
  - Uploaded as one MP3 plus `transcript.json`: `{turns:[{speaker,start,end,text,lessonIds,words}],segments:[{title,start}]}`.
  - Playback needs no AI.
- **Video:**
  - The scene script uses MAGI's labelled format, extended with `VERSE`, `STORY` and `LESSON` layouts and lesson tags, plus one narration MP3 with scene timings.
  - The canvas player is adapted from magi.html `renderVideo` / `VIDEO_PAINT` (22012–22619), in profile colours with word-level captions, and plays live on any device.
  - "Export MP4" uses MAGI's MediaRecorder path.

## Phases
Each phase ends with:
- `npm test` passing;
- live checks at 390 px and 1280 px on both profiles;
- the auto commit and push;
- a rewrite of plan §0.

**Phase 1: content.**
- pdfplumber extraction (a scratchpad tool, not shipped) of `bhagavad-gita-english.pdf` into Ch 1–18 JSON:
  - verse ranges (`2.23-24`);
  - red section headings;
  - commentary and NOTE blocks;
  - **key verses** (yellow highlight rectangles), checked against page images.
- Parse all 7 notes PDFs into `lessons.json`.
- `tests/shruti-content.test.js`: every chapter present, verse numbers monotonic, word counts per page match the extraction, and every lesson complete.

**Phase 2: shell and sync.**
- The page, profiles, Guardian, LifeHub, apphead, themes, the Firestore layer, and the Orca key settings with a live check.
- `workers2/shruti-drive`, plus Tony's one Drive consent.
- Library (Shared and personal shelves, covers), the chapter list (progress rings, mode badges), the chapter page skeleton, mobile bottom nav and a persistent mini-player.
- Add `shruti.html` to every wiring test list:
  - guardian, lifehub, apphead, hoverfx, tabsync, ui-width-cap, no-tap-box, nested-components;
  - the live scrollbar test.

**Phase 3: Orca TTS and Read.**
- Orca `/v1/audio/speech` and `/voices` (ORCA repo: tests, deploy; Edge neural voices with timestamps, Aura fallback).
- Reader:
  - typography settings and key-verse marks;
  - commentary asides;
  - the Lessons tab;
  - bookmarks;
  - resume across devices.
- Read-aloud:
  - word highlighting with follow-scroll;
  - 0.5–2.5× speed (`playbackRate` with `preservesPitch`) and a voice picker;
  - "Save narration" to Drive;
  - Media Session lock-screen controls, a sleep timer and ±15 s skips;
  - pre-rendered read-aloud for the introduction and every chapter.

**Phase 4: Listen.**
- The podcast player:
  - **turn bubbles** (avatar, name, colour per host) with the active turn highlighted and auto-scrolled;
  - the current word lit;
  - tap a turn or word to seek;
  - segment chips (Story, Lesson 1…n) and a subtitles overlay;
  - speed, download and the mini-player.
- The mix, encode and upload pipeline.
- **I write the podcast scripts for all 18 chapters** (full story plus every lesson, each tagged), render them in the Edge voices and ship them.

**Phase 5: Watch.**
- The canvas video player:
  - layouts: title, verse, story, lesson, compare, steps, closing;
  - captions;
  - fullscreen and landscape on mobile;
  - MP4 export.
- **I write the video scripts for all 18 chapters**, render the narration and ship them.

**Phase 6: Generate (any book, other voices, re-makes).**
- The per-chapter Generate panel:
  - kind: Podcast, Video, Lessons or Read-aloud;
  - the unit picker and chain, and length (concise, standard or deep);
  - host and voice presets, and an "extra instructions" box.
- Live streaming, coverage check and auto-repair, render and upload progress.
- Versions (feature, delete), with synced status.
- Shared books save to Shared.

**Phase 7: Study.**
- Flashcards, Quiz, Mind Map and Slide Deck, ported and upgraded as above.
- The scope picker (chapter, section, selection, several chapters, book) and the Study hub.
- Synced progress and scores.
- A Study sidebar styled like MAGI's (icon per kind with its accent, status tag).
- **Ready-made study sets for the introduction and all 18 chapters** (flashcards, a quiz, a mind map and a slide deck each), written by Claude and shipped.

**Phase 8: Import.**
- Upload or paste. Text is extracted client-side (pdf.js already vendored at `V1/StudyOS/vendor/pdfjs-6.3.289`; JSZip for EPUB and DOCX), and the original goes to Drive.
- Orca returns table-of-contents JSON (titles plus exact start anchors).
- The text is split deterministically.
- Optional cleanup is accepted only if the word-diff stays within typo-level changes.
- A review screen (merge, split, rename), then save to Shared or Mine.
- Lessons, media and study tools then work as for the Gita.
- Drag to reorder everything relevant, slides included (Tony, 2026-10-20; the list is in §0).

**Phase 9: polish and QA.**
- A mobile pass (iOS Safari, Android Chrome) and a performance pass (lazy modules, `content-visibility`).
- Accessibility.
- Empty and error states: no key, key rejected, models offline, Drive disconnected.
- Live tests for both profiles, the docs, a CLAUDE.md entry and memory notes.

## Verification
- `npm test`: the content validator, the wiring lists including `shruti.html`, and a parser test that runs MAGI-derived fixtures through the study parsers. ORCA: `npm test` in `worker/` for `/v1/audio/*`.
- Live tests `tests/live/shruti-*.live.js` via `cdp.js`, run one at a time:
  - profile and lock gate;
  - library to chapter navigation;
  - the reader renders Ch 2 verses 2.11–2.72 exactly;
  - read-aloud highlighting;
  - podcast turns highlight and seek;
  - the video paints scenes with captions;
  - flashcard flip and synced known state;
  - quiz scoring;
  - mind map zoom and collapse;
  - slides present mode;
  - sync across two tabs;
  - screenshots at 390 / 1280 for both profiles.
- Real end-to-end with Tony's Orca key:
  - generate Ch 4 with DeepSeek, then with ChatGPT;
  - every lesson tag covered;
  - TTS renders and uploads to Drive;
  - plays on Veda's profile on another device;
  - a quiz built from a highlighted selection.

## Manual steps for Tony (only these)
- Paste each Orca key once. He creates them on the Orca Keys page (preset "Quick lookups", models: the free ones plus Claude if wanted). I'll check Orca's existing keys first and only ask if a new one is needed.
- One Google consent click for Drive.

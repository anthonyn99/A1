# StudyOS AI and the local bridge — how to run them

StudyOS's AI does two jobs:

| | Where | What it does |
|---|---|---|
| **Generate notes** | A Documents module → **Generate notes** | Ticked PDFs plus your saved prompt go to Claude in a browser session through ORCA. One combined note comes back into a Notes module. Nothing is downloaded. |

Which model answers is set in **AI** (sidebar). The local bridge
(`V1/tools/sos-browser`) is one of those providers, and it also serves the PC-side
helpers: Office → PDF conversion, D2L course sync, and TaskHub's app launcher.

Slides (NotebookLM decks, Claude slide rewrites) and Breakdown (topics, lessons,
Watch videos, cheat sheets) were removed on 2026-12-10.

---

## Generate notes

1. Open a class → a Documents module (View mode).
2. Press **Generate notes**, tick the PDFs (or **Select all**), press
   **Generate notes** again.
3. The popup asks:
   - **Prompt**: one of the class's prompts, or **New prompt…**. An edited or new
     prompt can be saved into the class's prompts (the toggle).
   - **Save to**: a Notes module, or **New notes module…** with a name.
   - **Title**: defaults to "Notes: <first file> (+N)".
4. It writes the note and opens it. The status line says which model wrote it.

The prompt and destination are remembered per Documents module (synced, on
`mod.notesGen`) and on this device.

**Which model** is the **Notes model** row in AI → ORCA. The default is Claude in
the browser (`claude-web`), whatever the main AI pick is. It needs an ORCA key
(`orca_sk_`) and Claude signed in on ORCA → Accounts.

What `ai.generateText` (`js/modules/ai.js`) does so the note survives ORCA:

- **One message, every PDF.** Each ticked PDF goes as its own file part, in one
  request. Slide decks and Word files go as the PDF the bridge exports (below).
  Limits: 24 MB per PDF, 50 MB together.
- **Markdown kept.** ORCA reads replies back as displayed text, which would
  strip `#` and `**`. So the prompt asks for the notes inside ONE ````markdown
  fenced block, inline (no artifact, no web search), and StudyOS takes the
  fence's content.
- **Cut-off replies** get up to 2 continuation asks, joined together.
- **Busy model** (503/429): waits as long as `Retry-After` says, up to 10 minutes
  per step, or uses any free model if AI → "If it's busy" says so. The note
  records which model wrote it (`servedBy`).
- **No model reads files** (ORCA 404 `no_backend`): asked once more with the PDFs'
  text instead.
- **Re-running** the same PDFs with the same prompt replaces that note
  (`meta.sourceFileId` is a hash of the sorted file ids and the prompt text). A
  different set or prompt makes a new note.
- **Closing the tab** mid-run loses that run; the module then shows "stopped when
  the page reloaded" with **Retry**. It never resends by itself, because each
  send spends a message.

The bridge provider can generate notes from **one** PDF only (one claude.ai chat
per ask).

## The AI view

| Provider | Needs | Notes |
|---|---|---|
| ORCA | an `orca_sk_` key | Any model ORCA drives: Claude, ChatGPT, DeepSeek, Gemini, Perplexity. |
| Claude Paid (local bridge) | the bridge running | Mode `ask`: one fresh claude.ai chat per request, file attached each time. Spends Pro messages. |
| Anthropic API | an API key | Official SDK, vendored at `vendor/anthropic-sdk-0.129.0/`. |
| OpenAI-compatible | key + model (+ base URL) | The model must read PDFs. |
| Google Gemini | key + model | The model must read PDFs. |

Keys are stored **in that browser only** (`studyos_ai_v1`); add them on each
device. **Test connection** sends one tiny request.

**ORCA models.** **Detect models** (also run on its own when the list is missing
or a day old) asks ORCA's `GET /v1/models` with the same key and lists every
usable model, browser chat sites first, then the rest greyed out with the reason.
A picked model goes as the request's `model` (`claude/free`). Long text (over
12,000 characters) goes as `.txt` file parts and only the instructions are typed.

---

## The local bridge

### One time

```bash
cd V1/tools/sos-browser
pip install -r requirements.txt
playwright install chromium
python driver.py login --site claude
```

`login` opens a real Chrome window. Sign in by hand, then press Enter in the
terminal. The profile lives in `tools/sos-browser/profiles/claude/`, stays signed
in for weeks, and is gitignored. Close that window when you're done: a browser
still holding the profile makes the next run fail with `Opening in existing
browser session`.

### Start it at logon

```bash
cd V1/tools/sos-browser
python server.py autostart          # install + start now
python server.py autostart status   # installed? running?
python server.py autostart off      # stop starting at logon
```

A per-user Startup shortcut ("StudyOS Bridge.lnk") that runs `pythonw.exe`, so
there is no console window. A second copy cannot start: the bridge checks
`/health` first and exits if one is already up. Not a Scheduled Task, because
`Register-ScheduledTask` needs elevation.

Or run it in the foreground: `python server.py`. StudyOS talks to
`http://127.0.0.1:8781`.

**Restart the bridge after updating it.** Find its pid by its port
(`netstat -ano | findstr 127.0.0.1:8781`, LISTENING; `tasklist` shows
`pythonw3.11`), check `jobs.json` has nothing running and there is no
`.d2l-run.lock`, stop that one process, then open "StudyOS Bridge.lnk".

### Check it works

```bash
curl http://127.0.0.1:8781/health
# {"ok": true, ..., "modes": ["ask"], "convert": true}

python driver.py doctor --site claude
# want: "signed_in": true, "challenge": false
```

### What it serves

| Route | For |
|---|---|
| `POST /api/ai/jobs`, `GET /api/ai/jobs/<id>` | The Claude Paid provider: one `ask` job each. Jobs run one at a time on a background thread and are journaled to `jobs.json`. Jobs of the removed modes (`rewrite`, `notebooklm`, `kit`) fail instead of running. |
| `POST /api/convert/pdf` | A slide deck or Word file → its PDF |
| `POST /api/d2l/*`, `GET /api/d2l/staged/...` | D2L course sync (`d2l.py`), and `/api/d2l/detail`: assignment prep's read of items due within a week (`d2l_detail.py`) |
| `POST /api/assign/workspace`, `/api/assign/open`, `/api/assign/draft` | Assignment prep: make or refresh an item's folder, open it in VS Code or Explorer, read her draft for the check (`workspace.py`, origin-gated) |
| `GET /api/apps`, `POST /api/launch`, `POST /api/close`, `GET /api/running` | TaskHub's AI prep and Neo (`launcher.py`, origin-gated) |

**The `ask` mode** (`server.py _run_ask_job`) is deliberately dumb: it sends the
prompt, attaches the source when the job has one, and returns the raw answer
text. Parsing and validation happen in the browser (`ai.js`), the same code for
every provider. Uploads are stored by content hash.

**Slide decks (.pptx / .ppt)** are exported to PDF by **PowerPoint**, and **Word
documents (.docx / .doc / .docm / .rtf / .odt)** by **Word** (`server.py
convert_to_pdf`). Each file converts once (stored by content hash in
`uploads/converted/`). It needs the bridge running and that Office app installed;
without it the run stops before sending anything. COM always starts Word as its
own hidden `/Automation` instance, and `_word_export` quits that instance once it
holds no documents; her own Word windows are never touched.

**Assignment prep folders** live in `Documents\StudyOS\<Class>\<Item>\` on
this PC (rulebook 21: her own work, so it stays local and is never synced).
On a new PC nothing needs restoring by hand: open an item's Prep popup and
press **Open folder** (or **Rebuild**), and the helper makes the folder again
with the instructor's files, BRIEF.md and CLAUDE.md. Her own files are only
where she saved them; copy the `Documents\StudyOS` folder across to keep them.

## When something breaks

| Symptom | Cause | Fix |
|---|---|---|
| `needs_login` | Session expired | `python driver.py login --site claude` |
| `Opening in existing browser session` | A browser still holds the profile | Close it, or kill Chrome processes whose command line contains `sos-browser\profiles` |
| `bot_challenge` | Cloudflare wants a human | `login`, clear it by hand once |
| `rate_limited` | Subscription limit hit | Wait for the reset the message names |
| `unknown mode` on Test | An old bridge is running | Restart the bridge |
| It did not come back after a reboot | Startup shortcut missing | `python server.py autostart status` |
| `no_input` / `doctor` shows missing selectors | The site changed its markup | Add the new selector at the **top** of that list in `selectors.yaml`; never replace the old one |
| Generate notes: "no model can read files" | No free ORCA model takes PDFs | It retries with text only by itself; sign Claude in on ORCA → Accounts for the real PDFs |

Failure dumps (HTML + screenshot) land in `tools/sos-browser/artifacts/`. The
bridge refuses to retry `needs_login`, `bot_challenge` and `rate_limited`, which
is pinned by a test.

---

## Testing

```bash
cd V1
npm run test:studyos          # unit: store, pipeline, prompts, ai, notes-gen, d2l
npm run verify                # real browser: boot, notes-gen, sessions

cd tools/sos-browser
py -3.11 test_driver.py       # driver: config, markdown walker, launch, reels
py -3.11 test_server.py       # bridge: modes, retry table, ask cache, conversion
py -3.11 test_d2l.py
py -3.11 test_launcher.py
```

The `verify-*` scripts drive the built page in headless Edge and skip cleanly
(exit 0) when no browser is installed.

---

## A note on what this is

The bridge automates a UI you are already logged into, the same as clicking
through it yourself. It does **not** solve CAPTCHAs, automate signing in, or work
around a rate limit; any of those stops the run and asks for a human. Automating
these UIs may be against the site's terms of service. That is the operator's call
for their own account.

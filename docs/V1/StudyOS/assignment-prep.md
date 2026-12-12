# StudyOS: Assignment prep

Every graded D2L item due within a week is set up before Veda starts it: a
brief, a folder with the instructor's files, a check of her draft when she
asks, a tick when D2L shows it submitted, and a push when it changes. How it
works and why: [ARCHITECTURE.md §8, "Assignment prep"](../Suite/ARCHITECTURE.md).
Shapes: [DATA_MODEL.md](../Suite/DATA_MODEL.md) ("Prep").

## §0 Where it stands (2026-12-12)

**Built: P0-P5, live 2026-12-12.** The D2L read was checked live through the
restarted bridge on a past item (CS3410 Lab 3: specs and starters found,
slides left out, submitted; both "Final Exam" announcements linked to the
exam). The first AI brief is written by itself the next time a graded item
is within a week. What is left, and for whom:

- **Veda:** nothing to set up. It starts by itself the next time StudyOS is
  open on the PC with the helper running. The first prep comes when a graded
  item is within a week of its due date (spring term). Open the task to see it.
- **A new ask:** read §8 of ARCHITECTURE.md first. Her line is fixed: prep
  and a draft check, **the AI never writes the deliverable** (brief prompt,
  check prompt, CLAUDE.md, and `stripCode` on every check reply).
- **Not wanted (her call, 2026-12-12):** grade-feedback watch-outs, syllabus
  weights. Do not build them unless she asks.

Follow-ups worth offering (not built):

- TaskHub's play button on a D2L task could open its prep folder (through
  `taskmirror.js` and the bridge launcher).
- A Prep column on the dashboard's "This week" card.
- When spring courses appear: re-check `d2l_detail.classify` against their
  module names (`py -3.11 d2l_detail.py --host <h> --ou <id>` prints the read,
  no AI, read only).

## What she gets

```
daily D2L read (when StudyOS is open on the PC)
  └─ graded item due ≤ 7 days → Prep (1 Claude message, rebuilt only on change)
       what is asked · hand in · checklist · read first · plan + estimate · questions
       quiz/exam → covered modules → Generate notes on PDFs not yet in notes
  └─ Open folder → Documents\StudyOS\<Class>\<Item>\ in VS Code
       from-d2l\ (instructor files, zips unpacked) · BRIEF.md · CLAUDE.md (tutor mode)
  └─ Check my draft (on click, 1 message) → Met / Partly / Missing per item, no code
  └─ submitted on D2L → task ticks itself · due in 24 h, nothing submitted → push
  └─ due date, instructions or files changed, or an announcement names it → push + rebuild
```

## Phases

| Phase | What | Where |
|---|---|---|
| P0 | Field check on her fall courses, read only: specs live in Content, not in the assignment fields; quick-link rCode = item id tail; `mysubmissions` 403 after close; quiz attempts 403 | `d2l_detail.py` CLI |
| P1 | The detail read + submission state, `/api/d2l/detail`; the Firestore document; auto-done | `d2l_detail.py`, `server.py`, `firebase-sync.js`, `assignment-prep.js` |
| P2 | The brief (one ask, Notes model), the Prep line and popup in the task editor | `assignment-prep.js`, `assignment-prep-ui.js`, `studyos.js` hook, `boot.js` |
| P3 | The folder: instructor files, safe unzip, BRIEF.md, CLAUDE.md; opens in VS Code | `workspace.py`, `/api/assign/workspace`, `/api/assign/open` |
| P4 | Check my draft: her files, one ask, long code removed | `/api/assign/draft`, `check()` |
| P5 | Change watch, announcements, the 24-hour reminder | `merge()`, `applyDone()`, `push.js` reminders |

## Usage

About one Claude message per graded item per week, plus one per change and
one per draft check she asks for. One D2L read a day. No KV writes; the
Firestore document is written only when it changed.

## Tests

- `node V1/scripts/test-assignment-prep.mjs` (part of `npm run test:studyos`)
- `py -3.11 V1/tools/sos-browser/test_assign.py`
- `node V1/scripts/verify-assignment-prep.mjs` after `npm run build` (stubbed
  bridge, Firestore and ORCA; the CDP bridge guard blocks port 8781)

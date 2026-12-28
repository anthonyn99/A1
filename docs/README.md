# A1 docs

Every doc, plan and README in A1 lives here, one subfolder per project. Plans
are kept after they are finished: they are the record of why things are the
way they are. Docs for the private programs (TradeHub, Insight, Vault, RiftIQ,
Everwell) are in A1-Priv's own `docs/`.

## Across the suite

| Doc | What it is |
| --- | --- |
| [layout.md](layout.md) | **Where every file goes** in A1 (and, by the same rules, A1-Priv): one folder per program, `Shared/`, `Rules/`, `tests/`, `tools/`, `V1/`. `tests/layout.test.js` enforces it (2026-11-03) |
| [A1-Priv/a1-priv-move-plan.md](A1-Priv/a1-priv-move-plan.md) | Moving programs to the private repo. Done 2026-10-10; its last section is the recipe for moving another one |
| [Shared/apphead.md](Shared/apphead.md) | The app mark beside every title and Everwell's sync pill, shared through `apphead.js` (2026-10-13) |
| [Shared/controls.md](Shared/controls.md) | A1's own form controls in every program, both sides, shared through `controls.js`: selects, date/time pickers, checkboxes, colour picker, tooltips (2026-11-02) |
| [Shared/popups.md](Shared/popups.md) | Every popup's backdrop (TaskHub's dim + blur), click-outside-to-close and the drag guard, in every program, through `popups.js` (2026-11-03) |
| [Shared/profilepick.md](Shared/profilepick.md) | The one profile picker (Shruti's title screen) in Index, MyList, Shield, MAGI, Shruti and ORCA, through `profilepick.js` (2026-10-27) |
| [Shared/resizegrip.md](Shared/resizegrip.md) | Resizing in every program through `resizegrip.js`: the corner grip for text boxes, and `edges` (every edge and corner, 2026-11-18) for TradeHub's cards |
| [Theme/theme-overhaul-plan.md](Theme/theme-overhaul-plan.md) | MAGI's look and drag on Tony's side. Done 2026-10-03; §0 says what to do with a new theme ask, §2 is the spec |
| [Theme/veda-console.md](Theme/veda-console.md) | Console, the look of Veda's TaskHub since 2026-12-27: values, where it lives, how Tony's side stays out of it |
| [Theme/studyos-console.md](Theme/studyos-console.md) | Console, the look of StudyOS since 2026-12-27: tokens, type, tiles, what did not change |

## By project

| Folder | Contents |
| --- | --- |
| [Beacon/](Beacon/) | The device manager: `README.md` (the contract) |
| [Guardian/](Guardian/) | The one lock: `README.md` (the contract), `lockdown.md` (Claude Lockdown), `plan.md` (the build record) |
| [LifeHub/](LifeHub/) | The app switcher |
| [MAGI/](MAGI/) | `magi.md` (the runbook), `magi-plan.md` (the living plan; §0 is the session hand-off), `magi-accounts.md`, `magi-setup.md`, `magi-cloud-setup.md` (Track M: the always-on cloud engine, so phones work with the PC off) and the three runbooks for Veda's PC |
| [Notebook/](Notebook/) | The journals: `README.md` (the contract), `plan.md` (done 2026-10-09), `myjournal-strip-plan.md` (done 2026-09-29) |
| [TaskHub/](TaskHub/) | `notifications.md` (how a reminder reaches a phone; live vs dead series; worker timing), `taskhub-archive-handoff.md` (read before touching the day-archiver), `plans-section-design.md` (the Plans section's spec), `catalyst-debrief.md` (the Catalysts ▶ that debriefs an event in MAGI), `ai-prep.md` (AI prep on both TaskHubs: who owns which doc, the generated TH-PREP block), `backup-restore.md` (Settings → Restore: where backups come from, what a restore writes, undo), `versioned-save.md` (how a save checks the version it was built on and merges instead of overwriting; the 2026-10-19 reset), `drag-and-drop.md` (both TaskHubs drag with A1Drag: what goes where, thDragRef, testing) |
| [../Shruti/docs/](../Shruti/docs/) | **Shruti** (read / listen / watch / study; the Gita first). Its docs stay inside `Shruti/` so the program moves as one folder: `README.md` (the contract), `plan.md` (§0 is the session hand-off) |
| [Shield/](Shield/) | The Shield desktop agent |
| [tools/](tools/) | `README.md`: what each script in `tools/` does. `README-appcheck.md`: App Check maintenance |
| [workers2/](workers2/) | The Cloudflare account-2 deploy lane |
| [V1/](V1/) | Veda's suite (StudyOS, Wellness, Finance, TradeBoard, Launcher): `README.md` and `README_FOR_CLAUDE.md` at the top; `Suite/` (architecture, data model, pipeline, setup, security, testing); `StudyOS/notebook.md` (StudyOS's notes and TradeBoard's Strats are V's Notebook, 2026-10-29) and `StudyOS/studyos-ui-overhaul.md` (StudyOS's redesign, its rules and its Guardian lock, 2026-10-29); `TradeBoard/tradeboard-ui-redesign.md` (TradeBoard in TradeHub's layout, 2026-10-29); `Wellness/` (the tracker's design) |

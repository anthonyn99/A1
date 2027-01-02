# A1

**The rulebook comes first:** [Rules/rulebook.md](Rules/rulebook.md), Tony's
plain-language rules for A1 and A1-Priv. He edits it by hand; it is loaded
here in full and wins over any older doc:

@Rules/rulebook.md

- **Skills** ("reinstall all skills", a new skill, a new PC): every Claude
  skill, plugin and plugin fix lives in A1-Priv `Skills/`
  (`C:\Users\antho\Desktop\A1-Priv\Skills\README.txt`). "Reinstall all
  skills" = run `node C:\Users\antho\Desktop\A1-Priv\Skills\install.mjs`
  and report what it did. A user-level SessionStart hook runs its
  `collect.mjs` every session, so a newly installed skill reaches GitHub by
  itself; a new project skill goes in that repo's `.claude/skills/`.
- **Where every file goes** (any new program, file or folder, here or in
  A1-Priv): follow [docs/layout.md](docs/layout.md). Every program's page sits
  at the top (A1's root, A1-Priv's root, V1's top for Veda's programs);
  everything else goes in a folder: a program's own files in a folder named
  after it, files every program loads in `Shared/`, machine-read rules in
  `Rules/`, tests in `tests/`, docs in `docs/`, scripts in `tools/`. A new page
  or folder is listed in `Rules/layout.json`; `tests/layout.test.js` fails
  otherwise. Moving a page: add its old address to `404.html`, LifeHub's
  `MOVED_PAGES` and TaskHub's `_MOVED_LINKS`.
- **Setting up MAGI on a PC** ("set up MAGI", Veda's PC, a new engine):
  follow [docs/MAGI/magi-setup.md](docs/MAGI/magi-setup.md). It's one command, then the
  sign-ins.
- **MAGI in the cloud** ("the Oracle account is ready", "next cloud phase",
  "MAGI on the phone without the PC"): Track M in
  [docs/MAGI/magi-plan.md](docs/MAGI/magi-plan.md) §8; §0 names the next
  phase and [docs/MAGI/magi-cloud-setup.md](docs/MAGI/magi-cloud-setup.md) is
  the runbook. One phase per session; the PC engine and tunnel must keep working.
- **Coding accounts' usage, limits, reset reminders and the daily kickstart** (Claude Code, Codex; "the
  kickstart", "reset times on TaskHub", MAGI's Units panels): ORCA owns them since 2026-12-23 (ORCA
  `app/usage/`); MAGI only asks ORCA (`magi/code/agents/orca_usage.py`) and shows its panels. The record is
  §0 of `C:\Users\antho\Desktop\ORCA\docs\usage-move.md` (COMPLETE); never give MAGI a reader or loop again.
- **Checking Veda's MAGI is separate from Tony's** ("do the isolation check",
  "run the Veda check", "check MAGI is separate"), on Veda's PC: follow
  [docs/MAGI/magi-veda-isolation-check.md](docs/MAGI/magi-veda-isolation-check.md)
  start to finish.
- **Retiring the old "tony" engine on Veda's PC** ("read the retire plan",
  "retire the old engine", "do the Veda engine cleanup"), on Veda's PC:
  follow [docs/MAGI/magi-veda-retire-old-engine.md](docs/MAGI/magi-veda-retire-old-engine.md)
  start to finish.
- **Codex's protected sandbox on Veda's PC** ("set up Codex's sandbox",
  "do the Codex sandbox fix", "Veda Codex fix"), on Veda's PC: follow
  [docs/MAGI/magi-veda-codex-sandbox.md](docs/MAGI/magi-veda-codex-sandbox.md)
  start to finish.
- **Orca refinement** ("continue Orca", "next Orca phase", "go"): Orca lives
  at `C:\Users\antho\Desktop\ORCA` (Veda's repo, branch `accounts`), not in
  A1. Read §0 of `C:\Users\antho\Desktop\ORCA\docs\refine-plan.md`, build
  exactly the phase it names, then test, commit, push, deploy and rewrite §0.
- **Everwell** (any Everwell ask): Tony's Mind, Health, Faith program that
  replaced Solace. It lives in A1-Priv (`everwell.html` at its root). **All 9 phases are
  done (2026-10-11).** Read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\Everwell\plan.md`
  (standing rules, what to do with a new ask), then run the tests (A1-Priv
  `npm test` and A1 `node tests/live/everwell.live.js`).
  Never write into TaskHub's documents from Everwell (plan §1).
- **Notebook** (MyJournal, Brainstorm Journal, OurJournal, the DOCX editor):
  one program in `Notebook/`, embedded like LifeHub. index.html mounts both
  journals; TradeHub's Playbook is an instance. **All 7 phases are done
  (2026-10-09).** The contract is [docs/Notebook/README.md](docs/Notebook/README.md)
  (adding it to a program, data layout, why MyJournal names stay `tj`-prefixed);
  [docs/Notebook/plan.md](docs/Notebook/plan.md) is the record. Prove journal
  changes with `node tests/live/notebook-baseline.live.js`. The two sides are
  **T's Notebook** (`profile: 'tony'`) and **V's Notebook** (`profile: 'veda'`):
  the same program, differing only in header and colours/fonts (README, top). Since
  2026-11-17 one template, Page, everywhere (Tony's Journal Entries stays until he
  retires it); Veda's tags are gone; old entries become pages (README "Page only").
  A feature reaches both sides; never change Veda's
  look unless asked. **Every Notebook feature reaches every program
  that mounts it:** build it in `Notebook/`, never in a host; a program leaves
  one out only through its mount config (`features`, `templates`). A program
  talks to Notebook only through its API (mount options, `Notebook.open`,
  `attach`/`detach`), never its elements or functions;
  `tests/notebook-hosts.test.js` enforces that for every host in A1 and A1-Priv.
  See the README's "What reaches which program" and "Host rules".
- **Guardian — the one lock** ("add a lock to X", "change the lock screen",
  anything about passwords, biometrics, hints or reset codes): every A1 program,
  A1-Priv and ORCA's gate lock through [Guardian/guardian.js](Guardian/guardian.js).
  Never build a lock in a program; declare one. The contract is
  [docs/Guardian/README.md](docs/Guardian/README.md) (hosts must load the file
  unpinned; legacy adoption is retired after 2026-11-10 by its checklist).
  **The Guardian pass** (2026-12-07, README "The pass"): Firestore,
  personal-ai and file-store uploads admit only a device that proved a
  profile password. A page signs in with `Guardian.pass.signIn(auth)`, never
  `signInAnonymously`; a worker call goes through `Guardian.pass.fetch`; a
  worker checks it with the shared `workers/_shared/a1pass.js`
  (`tools/sync-a1pass.js`); PC scripts use A1-Priv `tools/pc-pass.mjs`.
- **Claude Lockdown** ("lock down my pc", the Lockdown page, its passcode, plugin
  or connector): blocks new Claude Code input on Tony's devices while running work
  continues. Page `lockdown.html`, plugin `Guardian/claude/`, worker
  `workers/taskhub-reminders/lockdown.js`. Contract:
  [docs/Guardian/lockdown.md](docs/Guardian/lockdown.md). Tony's side only.
- **Beacon — the device manager** ("devices", "remove a device", "which
  devices get notifications", a new program with profiles or notifications):
  [Beacon/beacon.js](Beacon/beacon.js) + its panel `beacon-ui.js`. A program
  only declares itself (`Beacon.mount`) and opens the panel (`Beacon.open`);
  never build a device list in a program. Contract:
  [docs/Beacon/README.md](docs/Beacon/README.md) (owner = TaskHub's main;
  a panel never reads the other person's document; Lock/Remove go through
  `Guardian.lockDevice`).
- **Popups** (any popup, dialog, modal or overlay, in any program, both sides):
  [popups.js](Shared/popups.js) gives every backdrop TaskHub's look (`rgba(0,0,0,.6)` +
  `blur(7px) saturate(.9)`), closes it on a click outside, and never on a
  drag that ends outside. Don't style or wire a backdrop per program; a new
  program loads the tag in `<head>`. Contract: [docs/Shared/popups.md](docs/Shared/popups.md).
- **Shruti** ("continue Shruti", "next Shruti phase", the Gita reader/podcast/video
  program): its page is `shruti.html` at the root; everything else lives in `Shruti/`
  (modules in `app/`, data, tools, tests, docs, worker); its docs are the exception to
  "docs go in docs/". **All 9 phases
  are done (2026-10-20).** Read §0 of [Shruti/docs/plan.md](Shruti/docs/plan.md) (what is
  left with Tony, what to do with a new ask), then test and update §0. All AI goes
  through Orca with each person's own key. **Re-recorded ready-made audio goes to Tony's Drive,
  never into git** (Tony, 2026-12-24): the tools upload through `Shruti/tools/drive.py`, and the
  pre-commit hook leaves a new or changed MP3 under `Shruti/books/*/media/` out of a commit.
- **Theme overhaul** ("continue theme", "next theme phase"): MAGI's look on
  Tony's side of every program, plus MAGI's drag and drop everywhere except
  Tony's TaskHub. **All 11 phases are done (2026-10-03).** §0 of
  [docs/Theme/theme-overhaul-plan.md](docs/Theme/theme-overhaul-plan.md) says what to do
  with a new theme ask; §2 is the spec. Never change Veda's side.
- **TradeHub, Insight, Vault, RiftIQ, Everwell, OneInbox and the Vault Launcher
  are NOT in A1** (moved 2026-10-10; OneInbox 2026-10-28). They live in the private repo `C:\Users\antho\Desktop\A1-Priv`
  (anthonyn99/A1-Priv), each page at its root (`tradehub.html`, ...) and its code in a folder named
  after it (`TradeHub/`, ...), served at `https://a1-priv.av1.workers.dev/<page>.html`.
  Edit them there; its own CLAUDE.md applies. A1 has no copy of them (its old
  redirect stubs were removed 2026-10-22); `Vault/` is a junction into A1-Priv. Shared files (`Shared/`, LifeHub, Notebook, ...) and
  workers stay here. **Moving another program to A1-Priv** ("move X to the
  private repo"): follow
  [docs/A1-Priv/a1-priv-move-plan.md](docs/A1-Priv/a1-priv-move-plan.md), section "Moving
  another program later".
- **RiftLab** (the League of Legends simulator) has its own private repository since 2026-12-28: `C:\Users\antho\Desktop\RiftLab`
  (anthonyn99/RiftLab), live at https://riftlab.av1.workers.dev/, with its own rulebook and CLAUDE.md. Work on it there; A1 only holds its
  LifeHub tile and the forwards from its old addresses.
- **"continue TradeHub Quant" (Claude, Codex or Antigravity; the three hand off to each other):** read
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-trading.md` §0 (Part 2, Helios N0-N10: the NEXT
  phase, the Part 2 hand-off block and log; TR1-TR8 are complete) and build from there, updating §0 after every step. Codex reads [AGENTS.md](AGENTS.md), Antigravity
  [GEMINI.md](GEMINI.md). Claude also publishes `A1-Priv\docs\TradeHub\quant-plan-page.html` to the plan artifact when the log says
  Codex or Antigravity updated it.
- **TradeHub Quant / Iris** ("continue Quant", "next Quant phase", the
  AI quant, Market / Charts / Scanner / Iris tabs): TradeHub is in
  A1-Priv, and so is the plan. **All phases built; Phase 15 (the final test)
  run 2026-11-17; its on/off switch was removed 2027-01-01, always on.** **Refinements Batch 1
  (2026-11-18, phases R0-R10 plus R7B, R8 removed by Tony 2026-11-19):** **COMPLETE
  2026-11-19** (§0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-refine-1.md`
  and `quant/r1-10.md` list what is left with Tony). Refinements Batch 2
  (2026-11-20/21, B0-B11): **COMPLETE 2026-11-21** (quant-refine-2.md). **Batch 3
  (2026-11-21): "Iris Go" or "continue Quant" = read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-refine-3.md` and build its
  phases C1-C4 in order** (the work stays on Tony's account; the one plan artifact
  is named in quant-refine-2.md §0). Batch 3 COMPLETE 2026-11-21. **Batch 4, Trading
  app + Helios (was "Iris Autopilot"; 2026-11-21, phases T0-T9 then N0-N10, Part 2 refined with Tony 2026-11-24; Part 1 T0-T9 COMPLETE 2026-11-22): "continue Quant" /
  "next Trading phase" = read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-trading.md`, build the phase it
  names, and update the plan artifact's `#trading` section at each phase's start and
  end.** **Batch 5 "The Desk" (2026-12-06, D0-D10: Helios as a team of agents,
  sub-tabs, scalping, trailing stops, every timeframe, 23-hour market): "continue Desk" /
  "continue Quant" = read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-desk.md`;
  after EVERY sub-step tick its Progress list, log it, and publish the artifact's `#desk`
  section + the repo copy, so Codex/Antigravity/another account can pick up. COMPLETE 2026-12-07 (one watch item, see its §0).** **Batch 6
  "Mobile & Tablet" (2026-12-07, M0-M9: TradeHub redesigned for phone and tablet, Helios excluded): "continue
  mobile" = read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\mobile-overhaul.md`, build the phase it names;
  after every sub-step tick it, log it, and publish the artifact's `#mobile` section + the repo copy. COMPLETE
  2026-12-07 (optional follow-ups in its §0).** **Batch 7 "The Four Desks" (2026-12-08, F0-F11: Day / Swing / Invest /
  Scalp Scouts and Traders, Helios on an Oracle Always Free VM + a Live Desk for Day and Scalp, the Desk's "where it
  runs", the Helios redesign): "continue Desks" / "continue Quant" = read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-roles.md`; after every sub-step tick its §3, log it, and publish
  the artifact's `#roles` section + the repo copy. Tony 2026-12-08: build phase to phase in one go, testing each.** The plan stays
  in private A1-Priv (A1 is public). Otherwise read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\quant-plan.md` (what is left
  with Tony, what to do with a new ask) and `quant-README.md` beside it (the
  contract). A1 holds its worker
  (`workers2/quant-api`, account 2, D1 only, no KV), the worker's test
  (`tests/quant-api.test.js`) and the live tests (`tests/live/tradehub-quant-*`,
  `tradehub-playbook-switch`).
- **Helios redesign** ("continue Cortex redesign", any Helios UI ask; Batch 10, 2026-12-10, NC0-NC13): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\cortex-redesign.md`; one sub-tab at a time, artifact section `#cortex`
  and the repo copy updated after each phase. **COMPLETE 2026-12-10** (Claude built the Desk as a three.js office, ND; NC13 wired it to Iris); §0 says what to do with a new ask.
  **Refinements 3** ("continue Cortex refine 3"; 2026-12-10, CR0-CR10: standard colours, exit words, the idea popup,
  the HQ rebuilt with robots): read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\cortex-refine-3.md`; artifact
  chapter `#cxrefine` and the repo copy updated after each phase. **COMPLETE 2026-12-10**; the HQ's code is all in
  A1-Priv `TradeHub/ui/office/`, mapped in `docs/TradeHub/cortex-office.md`.
  **Refine 4** ("Helios refine 4"; 2026-12-11: Neo Cortex renamed Helios everywhere, the logo, 17 HQ refinements):
  **COMPLETE 2026-12-11**; §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\helios-refine-4.md` (what kept the
  `neo-cortex` name and why, where the logo is drawn). Rulebook 25: Helios, never Neo Cortex.
  **Refine 5** (2026-12-11: glass cards like Portfolio's, every sub-tab switches at once to a loading screen, the
  rename reaching the hand-deployed `workers3/` and stored D1 text): **COMPLETE**; A1-Priv
  `docs/TradeHub/helios-refine-5.md` has the card rules.
- **Helios evolves** ("continue Evolve", "next Evolve phase"; Batch 11, 2026-12-10, E0-E10: issues history, data
  usage, architecture audit, internet strategies, chart reading, integrity, learning): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\cortex-evolve.md`; after every sub-step tick it, log it, and update the
  artifact's `#evolve` section (chapter 29) + the repo copy. **COMPLETE 2026-12-11** (E0-E10); its §0 lists Tony's open decisions and the first-session before and after.
- **Helios learns from Alle-Quant** ("continue Alle-Quant", "continue AQ"; Batch 12, 2026-12-12, AQ0-AQ12: forecast
  ledger, calibration, pre-order check, partial exits, daily-loss action, indicator agreement, lesson hygiene): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\helios-alle-quant.md`; after every sub-step tick it, log it, and update
  the artifact's `#alleq` section (chapter 33) + the repo copy. **COMPLETE 2026-12-12**; its §6 has the results and the
  Monday, December 14 check (the first paper entry stores its forecast).
- **Ticket settings + Helios Live (mock)** ("continue Live", "continue Helios Live"; Batch 13, 2026-12-14, P0, TK1-TK3,
  L0-L7: the order ticket's gear, defaults and hotkeys; Helios's path to live money rehearsed on a second Alpaca paper
  account, $5,000, every desk, called "Live" on every screen since 2026-12-30 (was "Live (mock)"; still a paper account); the pattern day trader rule is gone, never re-add it):
  read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\helios-live.md`; artifact chapter `#live` (chapter 34) + the
  repo copy. **COMPLETE 2026-12-14**; its paper account is connected (2026-12-14); never reset it (its §0).
- **Orca Deliberation + Analysis on Orca** ("continue Deliberation", "continue Analysis on Orca"; Batch 14, 2026-12-15,
  DL0-DL8: MAGI's council built into Orca for Tony and Veda, then TradeHub's Analysis moved onto it, in the background):
  read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\analysis-orca.md`. **COMPLETE 2026-12-19** (live 2026-12-15): every Analysis
  run is Orca's (never a MAGI tab; Tony's catalyst debriefs joined it in Batch 17). Artifact section `#deliberate` (chapter 35) + the repo copy.
- **News on Orca** ("continue News on Orca"; Batch 15, 2026-12-17, NO0-NO6: Orca on Tony's PC reads Google News before
  each build and asks its chat units four times a day, sent to newshub's `/orca-news`): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\news-orca.md`. **Built 2026-12-17**; §0 says what is still watched.
  Never raise its chats per account. Artifact section `#newsorca` (chapter 36) + the repo copy.
- **Helios refine 6** ("continue Helios refine 6"; Batch 16, 2026-12-17, HR0-HR11: today's session in every entry, full audit, Your Idea,
  one refresh broker, graded forecasts, a smarter Scanner, Journals, the ath-quant-desk study): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\helios-refine-6.md`; after every sub-step tick it, log it, and update the
  artifact's `#refine6` section (chapter 37) + the repo copy. **COMPLETE 2026-12-17**; its §0 and §12 hold Tony's decisions and the
  checks still due (Friday's first outlook and graded forecasts, the last two test ideas).
- **Analysis refine** ("continue Analysis refine"; Batch 17, 2026-12-18, AR0-AR8: each report sub-tab linked to a prompt, catalyst
  debriefs in Orca instead of MAGI on Tony's side, automatic debriefs 30 minutes after a release): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\analysis-refine.md`; artifact section `#anarefine` (chapter 38) + the repo copy.
  **COMPLETE 2026-12-18**; §0 says what is still watched. Debriefs on both TaskHubs: [docs/TaskHub/catalyst-debrief.md](docs/TaskHub/catalyst-debrief.md).
- **Orca and Helios without the PC** ("continue Orca cloud"; Batch 18, 2026-12-18, OC0-OC8, with one gate for all Claude use): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\orca-cloud.md`. **LIVE 2026-12-18** (OC7 waits for Oracle capacity; two trading days with the PC off still to be watched).
  Artifact section `#orcacloud` (chapter 39) + the repo copy.
- **Iris on Claude** ("continue Iris Claude"; Batch 20, 2026-12-22, IC0-IC8: Iris rebuilt as a Claude Code tool-calling
  loop on Tony's PC through Orca, the registry's actions as its tools, the old regex/DO-line pipeline removed): read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\iris-claude.md`; artifact chapter `#irisclaude` (chapter 40) + the repo copy. **COMPLETE 2026-12-22** (eval 54/59 vs the old 28/45; the old pipeline is gone; a feature joins Iris through its registry entry and is a Claude tool by itself, contract A1-Priv `docs/TradeHub/iris/README.md`).
- **Iris improvements** ("continue Iris", any change to Iris or TradeHub): Batch 9 (planned 2026-12-09, I0-I12 + MEM):
  **COMPLETE 2026-12-10**. Read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\iris.md`. Rulebook 23
  (every TradeHub change keeps Iris current) and 24 (Iris deletes only safely: asks first, undoable, never permanent) apply to every TradeHub edit.
- **TradeHub Widgets** ("widgets", "the watchlist widget", "home screen widget", a new widget; Batch 21, 2026-12-22):
  read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\widgets.md`. Only the Claude app home-screen widgets
  (Android + iPhone artifacts, source in A1-Priv `TradeHub/widgets/phone/`); the Widgets tab and `tradehub-widgets.html`
  were removed 2026-12-22 at Tony's word, never re-add them. Lists come from newshub `/watchlist?lists=1`, rows and lines from `/watchlist/rows`. Rulebook 28: a Watchlist change reaches the widget in the same change. Artifact chapter `#widgets` (chapter 41) + the repo copy.
- **The Scanner, linked to Helios** ("the Scanner's setups", "what did the Scanner learn", the Scorecard; 2026-12-25): the Scanner takes its new
  strategies from Helios after every session, tests them on Saturdays and reviews its own calls. Read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\scanner-helios.md`; artifact chapter `#scanhelios` (chapter 43) + the repo copy.
- **Helios sees everything** ("continue Helios evidence"; Batch 22, 2026-12-28, HE0-HE8: earnings rules, Orca's debriefs and every ledger for the
  Scouts, look-alike positions, insider buying, a fairer luck check): read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\helios-evidence.md`;
  tick it, log it and update the artifact's `#evidence` section (chapter 44) + the repo copy after every sub-step. **COMPLETE 2026-12-28.**
- **Morning scalps** ("continue Morning scalps"; Batch 23, 2026-12-28, CL then MS0-MS7: claim a free Oracle VM first, then Helios scalps the
  open): read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\open-scalp.md`; artifact chapter `#openscalp` (chapter 45) + the repo copy.
  **Studied 2026-12-29: nothing beat the opening costs (0 of 126), so no opening scalp trades;** a daily shadow record and a weekly review run on the PC. The big VM is still being asked for.
- **Bank and re-enter, the Scanner's Debrief, better charts** (Batches 25-27, 2026-12-29, all **COMPLETE**): any change to the shared chart
  (`ui/chart.js`: replay, drawing tools, indicators, linked crosshairs) = read `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\better-charts.md` and run its §1 checklist. No Vela code and
  no credit or watermark on charts (Tony). Scanner ▸ Debrief: `scanner-debrief.md` beside it. Selling at a checkpoint and re-entering was tested
  and lost to simply holding: `recycle.md`, not used.
- **Lock in profit** ("lock in profit", selling and buying back an open Helios position; Batch 28, 2026-12-29): the button in an open
  position's window; one trade, same stop, target and expiry; Tony's alone, Iris only reads it. Read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\lock-profit.md`; artifact chapter `#lockprofit` (chapter 50) + the repo copy.
- **TradingLab Strats study** (Batch 29, 2027-01-01, TL0-TL7): 690 tests of the playlist's and the Instagram posts' rules, **none proven**; do not
  re-propose them. Read §0 of `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\tradinglab-study.md` (what is in shadow, the rules for a new study);
  artifact chapter `#tradinglab` + the repo copy. **COMPLETE 2027-01-01.** On/off settings in TradeHub are the `tb-sw` toggle, never a plain checkbox
  (`tests/tradehub-toggles.test.js`).
- **Catalysts from the reports** ("events from my briefs", CES, a keynote on the calendar; Batch 30, 2027-01-01): each new Daily
  Report and Next Week is read once for dated events, checked on the official pages it links, else Est.; Helios never sees them. Read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\report-catalysts.md`; artifact chapter `#reportcats` (chapter 55) + the repo copy. **COMPLETE 2027-01-01.**
- **Halts, market data and taxes** ("halted", Fed odds, "my taxes", wash sales; Batch 31, 2027-01-01, TH0-TH13): halt alerts and labels, two
  background cards on Market, Treasury auctions on Catalysts, Journal ▸ Taxes and wash sale warnings. Read §0 of
  `C:\Users\antho\Desktop\A1-Priv\docs\TradeHub\tax-halts.md`; artifact chapter `#taxhalts` (chapter 56) + the repo copy. Each January the new
  year's IRS table joins `core/tax-estimate.js`. His tax answers never go in a repo.
- **A new PC** ("I switched PCs", "set up TradeHub here"; rulebook 21): clone A1 and A1-Priv side by side, then run
  `C:\Users\antho\Desktop\A1-Priv\tools\pc-setup.ps1`; what stays local and why is A1-Priv
  `docs/TradeHub/new-pc.md` (keep it true: anything new that lives only on a PC joins it in the same change).
- **Tony's Claude plan is called "Paid"** ("Claude Paid", "Claude (Paid)"), never Pro or Max, on every screen, message
  and current doc, both sides: the plan can change (2026-12-18). Claude Free keeps its name; internal ids (`claude_pro`) stay.
  `claude-paid-name` tests in A1, A1-Priv and ORCA enforce it.
- **Every doc, plan and README goes in [docs/](docs/)**, whatever project it
  is for (a project's own subfolder there if it has several). Only this file,
  `.claude/skills/` and the root `README.md` stay outside it.

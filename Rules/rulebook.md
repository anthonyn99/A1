# The A1 Rulebook

Tony's rules for everything built in A1 and A1-Priv. Edit this file any time,
by hand: Claude reads it at the start of every session in either repo (both
CLAUDE.md files load it; Codex and Antigravity are told to read it), and a
saved edit is committed and pushed automatically. When this file and an older
doc disagree, this file wins.

## Working

1. Pull before starting. Every saved file ships on its own (committed, pushed,
   deployed), so never leave half-finished or broken code on disk, and never
   break a file on purpose to test something.
2. ALWAYS do everything yourself (tests, live checks, setup, deploys, fixes).
   Ask Tony ONLY for what absolutely requires him, and even then, not
   mid-session: finish everything you can do on your own first, then hand
   him all of it together at the end, each as one clear action. Overnight
   sessions run ALL NIGHT on their own: Tony is asleep and will not answer,
   so never stop to wait for him. Keep working through every remaining step.
3. Never change how Veda's side looks or works unless she or Tony asks.
4. A1 is public. Secrets, private programs and private plans go in A1-Priv.
5. Run the tests before finishing (`npm test` in A1 and in A1-Priv). A worker
   edit goes to production on push: syntax-check it and check it live.
6. Free services and free accounts only. No spikes in usage.

## Where files go

7. Every program has one folder named after it, holding all of its code
   (subfolders are fine). Its page sits at the top of the repo, because that
   is its web address.
8. Only these live outside a program's folder: its docs (`docs/<Program>/`),
   tests (`tests/`), scripts (`tools/`), workers (`workers*/`, the folder picks
   the Cloudflare account), files two or more programs load (A1 `Shared/`),
   machine-read rules (A1 `Rules/`), and anything that must sit elsewhere to
   work (written down in `docs/layout.md`).
9. A new program, page or folder goes in the layout lists in the same change
   (the layout tests fail otherwise). Moving a page: forward its old address.
10. Every Claude skill lives in A1-Priv `Skills/`, copied there automatically
    and pushed to GitHub. "Reinstall all skills" means running
    `node A1-Priv/Skills/install.mjs`. Claude Desktop takes the zips in
    `Skills/desktop/` by drag and drop.
11. Removing a feature removes its comments and its leftovers too (stale keys
    go in `Rules/cleanup-rules.json`).

## Look and feel

12. The interface stops growing at 2000px wide; only the background goes
    further. Fixed bars must repeat the cap.
13. No emojis anywhere. Icons are clean outline SVGs. Each item in a list or
    grid gets its own outlined card.
14. Every button has an outline. Every delete asks first, in the page itself.
    A tab's settings sit behind an outlined Settings button that opens a popup.
15. Nothing drawn by the browser: no native alert/confirm/prompt (use the
    in-page dialogs), and A1's own dropdowns, date pickers, checkboxes and
    scrollbar (`Shared/controls.js`, `Shared/scrollbar.js`).
16. Popups: dimmed, blurred backdrop from `Shared/popups.js`; a click outside
    closes them, a drag that ends outside never does.
17. Hover effects come from `Shared/hoverfx.js` only. Drag and resize use
    `Shared/dragsort.js` and `Shared/resizegrip.js` (hold to drag, no grip
    dots); a resize grip never covers content.
18. Dates and times read like `Thursday, November 12, 1:48 PM`, with
    "4h ago" beside them. 12-hour clock, never 24-hour.
19. One shared piece for each job, never a copy inside a program: locks are
    Guardian, devices are Beacon, journals are Notebook, the app switcher is
    LifeHub.
23. Colours on Tony's side: gray, purple and the new pinks (#F0B3CB and
    #F7D3E1) are the palette. The pinks are tertiary colours, sprinkled through
    every tab (TradeHub's included): a highlight, a ring, a label, never the
    main fill.
26. US spelling everywhere, never British: color, center, favor, realized,
    canceled, labeled. That covers the UI, docs, comments, commit messages
    and anything else written in A1 or A1-Priv.

## Usage

20. Whenever a new program or feature is built, optimize ALL usage of metered
    services (Cloudflare requests, KV and D1 reads/writes, Firebase, API
    calls, and the like) so rate limits are not hit fast and nothing leaks:
    cache, batch, debounce, skip unchanged writes, no polling loops, no retry
    storms. Always, with no exceptions.

## Devices

21. Everything lives on GitHub, so any PC or device can pick up the work.
    Only what must not be there (secrets, machine settings, rebuildable
    caches) stays local, and each such item has an easy way back on a new
    device: a setup script plus a list of what is local and why (TradeHub:
    A1-Priv `docs/TradeHub/new-pc.md` and `tools/pc-setup.ps1`). Anything new
    that lives only on a PC joins that list in the same change.

## Memory

22. No UI change may leak memory in the browser tab. A tab left open for
    days must use no more memory than it did after its first minute.
    Anything a screen starts, it stops when it closes or unmounts:
    animation frames, timers and intervals, event listeners, observers
    (Resize, Intersection, Mutation), media queries, sockets and
    subscriptions, canvases and their contexts, object URLs, and nodes it
    added outside its own tree. Caches and lists held in memory have a cap.
    Nothing keeps a closed screen's elements alive. Animations pause when
    the tab is hidden. Applies to every edit, in every program, both sides.
27. Close every test when you're done. In any program, whatever any session
    opened for testing gets closed once testing is done, and always before
    the session ends: every test browser (headless ones too), every command
    console and terminal, and anything else used to test. Nothing left
    running may keep eating the PC's memory or slowing it down.

## TradeHub and Iris

23. **TradeHub — Iris always keeps up.** Any change to TradeHub (a feature
    added, removed, edited, renamed, moved or restyled, or a change to how
    it works or is built) reviews, updates and tests Iris's side of it in
    the same change: its readers, its actions, its `data-iris` controls and
    its tests. Iris must always know and be able to use the current
    TradeHub, within its restrictions. No TradeHub update may leave Iris
    outdated, incomplete, broken or disconnected. Contract: A1-Priv
    `docs/TradeHub/iris/README.md` (until it exists: `docs/TradeHub/iris.md`).
24. **Iris — deletes only safely.** Iris may delete what TradeHub lets
    Tony delete, but every delete, by voice or text, single or bulk, in a
    plan or a redo: asks Yes in the page first and names exactly what goes;
    can be undone (back from Trash or a saved snapshot); and is never
    permanent: Iris never empties a Trash, deletes from a Trash, or deletes
    without a way back. This is enforced where actions run, not only in
    prompts. Undoing something Iris created counts as a delete under this
    rule. This rule wins over every other Iris rule or capability.
25. **Helios, never Neo Cortex.** TradeHub's trading bot (its tab, the HQ,
    the desks and agents, the VM runner, its alerts, docs and plans) is
    called Helios, inside the code and out, since 2026-12-11. Never write
    "Neo Cortex" in anything new. Only the Oracle VM's own names
    (`/etc/neo-cortex`, `~/.neo-cortex`, the VM's display name and deploy
    key) keep the old name, because renaming them would break the running
    machine; internal file names like `cortex.js` stay as they are.
28. **The Watchlist and its phone widget move together.** Any update to
    TradeHub's Watchlist (its prices, its line, its columns, its look or how
    often it reads) also reaches the watchlist phone widget in the same
    change, so both always show the same thing the same way. Contract:
    A1-Priv `docs/TradeHub/widgets.md`; `tests/widget-lines.test.js` there
    fails when their lines differ.
30. **Every TradeHub batch lives on the Roadmap.** Each batch of TradeHub
    work gets its own chapter in the TradeHub Roadmap artifact
    (https://claude.ai/artifact/PhrgRdR8vw32JutAsgNgRR) before any building
    starts, listing its phases and what each one does. The chapter is
    updated as the work happens, not at the end: when a phase starts,
    finishes, changes, is put on hold or is dropped, it says so in the same
    session, in plain words, with the date. It never shows something as done
    before it is live and checked. The repo copy, A1-Priv
    `docs/TradeHub/quant-plan-page.html`, gets the same edit every time.

## RiftLab

29. **RiftLab is identical to League of Legends.** It is an exact copy in
    every aspect: gameplay, numbers, controls, camera, graphics, lighting,
    animations, effects, sounds, interface and settings. The only
    differences are the ones Tony asks for. Take everything from the game's
    own files first. When those are not enough, use reliable online sources,
    such as https://modelviewer.lol/league, and as many as the job needs. Use
    the real thing, never a remake or a guess. If no source gives an answer,
    mark that detail "inferred" in A1-Priv `docs/RiftLab/accuracy.md`. Audit
    every change against the real game, and leave no bugs, before calling it
    done.

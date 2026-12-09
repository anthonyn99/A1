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
2. Do every step you can yourself (tests, live checks, setup, deploys). Hand
   Tony only what truly needs him, as one clear action.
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
13. Tony's side wears MAGI's look: dark surfaces, purple accent `#c0aeea`,
    gold only where it means something (stars, warnings, money in, progress),
    no gradients, Inter with even-width numbers.
14. No emojis anywhere. Icons are clean outline SVGs. Each item in a list or
    grid gets its own outlined card.
15. Every button has an outline. Every delete asks first, in the page itself.
    A tab's settings sit behind an outlined Settings button that opens a popup.
16. Nothing drawn by the browser: no native alert/confirm/prompt (use the
    in-page dialogs), and A1's own dropdowns, date pickers, checkboxes and
    scrollbar (`Shared/controls.js`, `Shared/scrollbar.js`).
17. Popups: dimmed, blurred backdrop from `Shared/popups.js`; a click outside
    closes them, a drag that ends outside never does.
18. Motion: a new tab or screen appears instantly and dead still (no fades,
    no slide-in, no stagger). Clicking the tab already open does nothing.
    Nothing shifts by even a pixel when you drag or switch modes.
19. Hover effects come from `Shared/hoverfx.js` only. Drag and resize use
    `Shared/dragsort.js` and `Shared/resizegrip.js` (hold to drag, no grip
    dots); a resize grip never covers content.
20. Dates and times read like `Thursday, November 12, 1:48 PM`, with
    "4h ago" beside them. 12-hour clock, never 24-hour.
21. One shared piece for each job, never a copy inside a program: locks are
    Guardian, devices are Beacon, journals are Notebook, the app switcher is
    LifeHub.

## Usage

22. Whenever a new program or feature is built, optimize ALL usage of metered
    services (Cloudflare requests, KV and D1 reads/writes, Firebase, API
    calls, and the like) so rate limits are not hit fast and nothing leaks:
    cache, batch, debounce, skip unchanged writes, no polling loops, no retry
    storms. Always, with no exceptions.

## Devices

23. Everything lives on GitHub, so any PC or device can pick up the work.
    Only what must not be there (secrets, machine settings, rebuildable
    caches) stays local, and each such item has an easy way back on a new
    device: a setup script plus a list of what is local and why (TradeHub:
    A1-Priv `docs/TradeHub/new-pc.md` and `tools/pc-setup.ps1`). Anything new
    that lives only on a PC joins that list in the same change.

## Memory

24. No UI change may leak memory in the browser tab. A tab left open for
    days must use no more memory than it did after its first minute.
    Anything a screen starts, it stops when it closes or unmounts:
    animation frames, timers and intervals, event listeners, observers
    (Resize, Intersection, Mutation), media queries, sockets and
    subscriptions, canvases and their contexts, object URLs, and nodes it
    added outside its own tree. Caches and lists held in memory have a cap.
    Nothing keeps a closed screen's elements alive. Animations pause when
    the tab is hidden. Applies to every edit, in every program, both sides.

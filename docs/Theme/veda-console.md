# Console: the look of Veda's TaskHub

Since 2026-12-27 (Veda's ask) Veda's TaskHub, with the Gita pages inside it,
wears Console: an ink ground, square flat panels, one blue. Dark only. Tony's
side and Veda's Notebook, MyList and lock screens did not change.

## Values

| Use | Value |
| --- | --- |
| Ground / fields / panel / slot | `#111015` / `#17161b` / `#1f1f21` / `#28282b` |
| Hairline / control outline | `#363638` / `#77777d` |
| Text / dim / faint | `#f3f0e5` / `#b1b1a7` / `#97979a` |
| Accent (links, focus, hover) | `#93a8cd` |
| Tile: today, selected, current tab | `#506384`, text `#f7f5ec` |
| Sage tile: the Gita quote | `#b1b1a7`, text `#1f1f21` |
| Primary button | `#f3f0e5`, text `#111015` |
| Progress and ticks | `#7189b5` |
| Danger / done / warning | `#f08a80` / `#a3cda9` / `#d9b872` |

- Geist Mono for numbers, titles, labels and buttons; Geist for anything read
  as a sentence. Nothing under 12px, no letter-spacing, weight 400 or 500.
- No radius (only dots and the timer ring are round), no glow, gradient or
  colored side bar. Shadows only on dialogs.

## Where it lives (index.html)

- Veda's React block: the constants `A`, `BG`, `S1`, ... and `VD_*`; `VD_T` is
  the same palette for shared components.
- `PLAN_PAL_VEDA`: the Plans panel.
- `#veda-gita-css`: the quote banner, lesson pages and lesson popup.
- `#veda-console-css`: what shared code draws inside `#veda-root` (weather,
  reels, dialogs, Neo's docked bar) and the overlays opened from it. Every
  selector is scoped.
- `window._vdConsoleUp()` is true while Veda's TaskHub is on screen. Overlays
  shared with the Notebook (in-page dialogs, voice, the header menu) ask it.

## Keeping Tony's side out of it

Both TaskHubs share one script scope, so Veda's `Chk`, `DatePicker`,
`ConfirmDeleteModal` and `Pomodoro` also draw Tony's. Tony's calls pass `T` (or
`col`, or `look:"magi"`), which selects the values they always had:
`TH_DLG_TONY`, and the `magi` side of each choice in the timer.
`tests/veda-console.test.js` pins this.

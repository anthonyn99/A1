# Console: the look of StudyOS

Since 2026-12-27 (Veda's ask) StudyOS wears Console, the family look of
[Veda's TaskHub](veda-console.md) with its own typefaces: an ink ground, square
flat tiles, one blue. Dark only. The lock screen, the Notebook inside Quick
notes, class colors and exported PDFs did not change.

- **Tokens** are in `:root` at the top of `V1/StudyOS/css/studyos.css`
  (`--ground`, `--panel`, `--tile`, `--stone`, `--ink`, `--link`, ...). Use
  them, never a raw color. The older names (`--bg2`, `--accent`, ...) are aliases.
- **Type:** Chakra Petch for words, Kode Mono for numbers, times and codes.
  Nothing under 12px; labels in sentence case.
- **Tiles:** blue (`--tile`) marks what is current: the open view, today, the
  next exam. Stone (`--stone`) is only for Start session. Cream is the one
  primary button per group.
- No radius (only dots, timer controls and the timer ring are round), no glow,
  gradient or colored side bar. Shadows only on dialogs and toasts.
- A class's color shows as a small square, never as a fill.
- On a phone a calendar day shows marks only; a tap opens the day.

`tests/studyos-console.test.js` pins the palette and fonts.

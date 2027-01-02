# Tony's TaskHub look

Since 2027-01-01. Tony's side only; Veda's is untouched and must stay so.

## Where it lives

| Piece | Where |
|---|---|
| Every color, size and animation | `TaskHub/tony-look.css`, loaded after index.html's own styles. Bump its `?v=` in index.html when it changes. |
| The page itself | the **first** `App()` in `index.html` (`tk` helpers just above it: `tkE`, `tkBtn`, `tkTick`, `tkChip`, `tkIc`) |
| The add and edit popup | `ItemModal` in the same script: one sheet for Task, Event and Plan |
| The mountains | `TkScene`, fixed behind the page |

Selectors start with `.tk-` or sit under `#root` / `#tony-app-nav`, so none can reach
Veda's side. Functions both sides call (`CR_rows`, `QA_rows`, `thDayAddBtn`, the weather
bar) keep their old output unless Tony's side passes an option (`flat`).

## The layout

1. Title and the program bar; then the date, what is left today, and the tools.
2. Weather, quote and Tesla: three cards with space between them.
3. The week: one card per day, all the same width. Today is lavender and full strength;
   every other day is slightly faded, and finished tasks there further still (`.far`). One day at a time on a phone.
4. Daily habits, calendar, goals.

## The program bar when it is tight

At 900px and under the buttons are hidden and the page's own name (Tony's TaskHub, T's
Notebook) opens LifeHub; there is no separate launcher button (Tony, 2027-01-01). On a
wider screen every program stays laid out: a long row first tightens (`tn-tight`, then
`tn-tighter`), and only when that can't fit does `tn-force-lh` show LifeHub's launcher. Only the programs inside this page (`.tn-core`: TaskHub and Notebook)
keep a button. The old apps dropdown is gone.

The bar is the same in TaskHub and in Notebook: same title style and place, same button
sizes and positions (Tony, 2027-01-01). `tonyLeftZoneRight()` therefore measures against
the longer title, Tony's TaskHub, in both.

## The background

`TkScene` draws the Front Range with the sun by day and the moon by night. Where it stands
on the arc comes from `THWX.sun()` (today's sunrise and sunset from the weather already
loaded, so it makes no request of its own). It is placed again whenever the page's
one-minute refresh runs, with no timer of its own, and nothing in it animates forever. Below 900px wide the sun and arc are left out.

## Settings

`tonySettingsHtml()` in index.html draws four pages: General, Neo, Backup, Programs
(`openSettings('tony', page)` opens on one; otherwise the last one used). Names at the
left, or a row of four on a phone. A setting is a row (`setRow`) in a card (`setCard`);
on/off is the `.tk-tgl` switch. Styles: `.set` rules in `tony-look.css`. Veda's Settings
are `vedaSettingsHtml()`, unchanged.

## Changing a repeat

A new end date or a new "how often" on a repeating task changes its days from the edited
one on (`thSeriesRuleEdit`): days it still falls on keep their row, days it no longer falls
on lose theirs unless done, new days are added. A later end adds days only after the last
one, so a day deleted on purpose stays deleted. The editor shows the day the series really
ends (`thSeriesEnd`). Test: `tests/tony-repeat-edit.test.js`. Veda's editor still saves a
new end date on the one row only.

## Rules to keep

- Switching between View and Edit never moves a row: edit controls sit in space that is
  always reserved (`tests/live/taskhub-edit-toggle.live.js`).
- Motion is short (about .15 to .25 s), on `transform` and `opacity` where possible, and off
  with reduced motion.
- Every button has an outline. Pink marks today and what is urgent, never a main fill.

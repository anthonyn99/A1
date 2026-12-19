# Catalyst debriefs ▶ (both TaskHubs and TradeHub)

Every earnings report and macro release TradeHub Catalysts publishes
(`dashboards/market_calendar`) shows on Tony's and Veda's TaskHubs. Once it is
out, its card grows a ▶ that debriefs it. Where that runs is each profile's
`engine`:

- **Tony: `orca`** (since 2026-12-18). Several units answer in Orca in the
  background. ▶ turns into a purple and pink ring, then **Show debrief** stands
  beside ▶ (on TaskHub a report icon, no row of its own). On TaskHub it opens
  TradeHub ▸ Catalysts on that debrief (`tradehub.html#debrief=<tag>`): with the
  Vault extension (1.6.3 or later, `LifeHub.showTab`) in the TradeHub tab already
  open, however it was opened; without it a page finds only a tab it opened itself.
  In TradeHub it opens in place. Every Med or
  High macro card and every earnings card is also debriefed by itself 30
  minutes after it is out. The design, the usage budget and the log are in
  A1-Priv `docs/TradeHub/analysis-refine.md`.
- **Veda: `magi`**. ▶ opens MAGI, or brings the open tab forward, and convenes
  the debrief in her profile with her units.

## Pieces

| Where | What |
|---|---|
| `Shared/catdebrief.js` | The one source: timing, grouping, templates, tags, which run is which card's (`cardRuns`, `current`), the automatic plan (`plan`), the `#tb=` link and the one-MAGI-tab opener. Loaded unpinned by index.html and A1-Priv `tradehub.html`. |
| `Shared/debriefruns.js` | TaskHub's small Orca client: one list read on open, polls only while a debrief runs. TradeHub uses `TradeHub/data/deliberations.js` instead. |
| `index.html` | Tony: `mcPlay`, `mcDebriefBtn`, `window._mcShowDebrief(tag)`. Veda: `vdDebriefBtn`, `window._mcDebrief`. |
| A1-Priv `tradehub.html` | `TBCatDebrief` (the popup, and inline in Analysis ▸ Catalysts), `TBDebriefSettings` (the gear in Catalysts and in Analysis ▸ Catalysts; the only writer of the settings doc), `_tbAnaFeed.planSoon` (sends the plan). |
| `workers2/quant-api` `/debrief/plan` | The automatic plan, behind the Orca key. Written only when it changed. |
| ORCA `app/deliberation/debriefs.py` | Runs the plan on Tony's PC. |

## Settings doc: `dashboards/catalyst_debrief`

```
{ tony: { units, engine, auto }, veda: { units, engine, auto },
  templates: { earnings, macro, group }, defaults: { ... }, groupMin, savedAt }
```

It is a separate doc because TradeHub rewrites `market_calendar` whole on
every publish. A template equal to the default is stored as `""`, so a better
default reaches everyone who never customized it.

## When ▶ appears (ET)

- Macro: ten minutes after the release, by the calendar's own clock, else the
  usual time for that kind (8:30, 10:00, 14:00 FOMC). One with no clock (a Fed
  speaker) counts as out at 16:30. Holidays never get one.
- Earnings: when the session's reports are out: `bmo` 8:00, `amc` 16:05, `dmh`
  12:00, untagged 16:05.
- Releases within `groupMin` minutes (15) of the first share one card and one
  debrief; earnings share one card per session.

## A debrief's tag

The day, then a short key per event made from its ticker or name
(`2026-12-18_1ab2cd.9zz0x1`), so a rebuilt calendar, TaskHub, TradeHub and Orca
agree. A debrief is hidden once every event in its tag has a newer finished
one: debriefing again replaces, never duplicates. Kept 7 days.

## Moving Veda to Orca

Set `veda.engine` to `orca` in the settings doc, give her cards Tony's buttons
(`mcPlay` with her key), and a place to read them. The plan and Orca's schedule
carry only Tony's profile today.

## Tests

- `node tests/catdebrief.test.js`, `node tests/debriefruns.test.js`,
  `node tests/quant-api.test.js` (the plan), ORCA `tests/unit/test_debriefs.py`.
- `node tests/live/catdebrief.live.js` (both TaskHubs, MAGI, the settings) and
  `node tests/live/tradehub-debrief.live.js` (ring, popup, replacing, the link,
  usage).

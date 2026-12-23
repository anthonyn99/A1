# A1

Single-file web apps with no build step, served as-is from GitHub Pages
(`anthonyn99.github.io/A1/<page>.html`) — open one and it runs. State lives in
Firebase (one document per program under `dashboards/`) with localStorage as
the offline cache. Every program's page sits at the root and everything else
in folders; where everything goes is [docs/layout.md](docs/layout.md)
(`tests/layout.test.js` enforces it).

## Programs

| Page | Program |
| --- | --- |
| `index.html` | **TaskHub** — the suite shell and profile gate (Tony / Veda): weekly grid, daily habits, goals, MyJournal, ProView, Plans, Veda's Links and Rules |
| `mylist.html` | **MyList** — shopping lists, recipes and events |
| `shield.html` | **Shield** — front end for the desktop agent (`Shield/desktop/`) |
| `magi.html` | **MAGI** — multi-model council: one question to ChatGPT/Claude/Gemini/DeepSeek, one synthesized verdict. The engine beside it (`magi/`, `docs/MAGI/magi.md`) runs on each PC |
| `shruti.html` | **Shruti** — read, listen, watch and study a book a chapter at a time (`Shruti/docs/README.md`) |
| `lockdown.html` | **Claude Lockdown** — lock and unlock Tony's devices for Claude Code (`docs/Guardian/lockdown.md`) |
| `backup-restore.html`, `backup-export.html` | **Backup** — restore or export TaskHub from A1Backup (`Backup/`) |
| `V1/studyos.html`, `V1/wellness.html`, `V1/finance.html`, `V1/tradeboard.html` | **Veda's programs** (their files in `V1/`'s folders) |

An address a page used to have still works: `404.html` forwards it, keeping
the query and hash.

### Private programs (A1-Priv)

**TradeHub**, **Insight**, **Vault**, **RiftIQ**, **Everwell** and **OneInbox**, plus
the Vault Launcher extension, live in the private repo `anthonyn99/A1-Priv`
(`Desktop\A1-Priv`), each page at its root. They are served from
`https://a1-priv.av1.workers.dev/<page>.html` and load this repo's shared files
(`Shared/`, LifeHub, Notebook, Guardian) by URL. `Vault/` here is a git-ignored
junction to `A1-Priv\Vault`, so Brave's unpacked extension keeps its path. See
`docs/A1-Priv/a1-priv-move-plan.md`, which also covers moving another program there.

## Folders

| Path | What it is |
| --- | --- |
| `Shared/` | Files every program loads: scrollbar, popups, controls, dragsort, resizegrip, hoverfx, apphead, profilepick, tabsync, sweep, tni, catdebrief |
| `Guardian/`, `Beacon/`, `LifeHub/`, `Notebook/` | The one lock, the device manager, the app switcher and the journals (`docs/Guardian/`, `docs/Beacon/`, `docs/LifeHub/`, `docs/Notebook/`) |
| `Backup/`, `Shield/`, `Shruti/`, `magi/` | A1Backup and its repo copies, Shield's desktop agent, Shruti (docs included), and MAGI's engine |
| `V1/` | Veda's programs, their workers and tools |
| `Rules/` | Machine-read rules: `cleanup-rules.json` (the trash registry), `firestore.rules`, `layout.json` |
| `TaskHub/` | TaskHub's own scripts |
| `workers/`, `workers2/`, `workers3/` | Cloudflare Workers on accounts 1, 2 and 3 (the folder picks the account), deployed on push by `.github/workflows/` |
| `tests/` | Node test suites — `npm test` |
| `tools/` | Scripts run by hand or by a scheduled task (App Check, backups, `trading-auto-launch/`) |
| `docs/` | **Every** doc, plan and README in A1, one subfolder per project, indexed by `docs/README.md`. Only `CLAUDE.md`, `.claude/skills/` and this README stay outside it, because Claude Code and GitHub look for them where they are |

## Tests

```
npm test          # syntax check across the single-file apps + guard suites
                  # (suites guarding TradeHub/Insight/Vault read ../A1-Priv)
```

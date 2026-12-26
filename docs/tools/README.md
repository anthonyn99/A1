# A1's tools

Scripts run by hand or by a scheduled task (`tools/`). Each one's header says how to run it.

| Script | What it does |
|---|---|
| `sync-appcheck.js` | Copies `workers/_shared/appcheck.js` into each worker that checks App Check (`--check` reports a stale copy). See [README-appcheck.md](README-appcheck.md) |
| `sync-a1pass.js` | The same for `workers/_shared/a1pass.js`, the Guardian pass check (docs/Guardian/README.md, "The pass"). Both refuse a generated block nested inside another |
| `build-magibrief.js` | Builds `Shared/magibrief.js` from `magi.html` (never edit the built file) |
| `notebook-stamp.js` | Rewrites every host page's `Notebook/notebook.js?v=` stamp to a hash of `Notebook/`, so GitHub Pages' cache never serves a mismatched journal |
| `tracked.js` | The files git tracks in a checkout. `notebook-stamp.js` and tests that walk the disk use it so a file only one PC has (a local copy, an old build) is never treated as shipped code |
| `pull-backups.mjs` | Folds every device's encrypted A1Backup snapshot into `Backup/Index Backups/` (ciphertext only) |
| `pull-backups-task.ps1` | Registers the "A1 Backup Pull" task that runs `pull-backups.mjs` daily and at logon, never waking the PC |
| `bj-recover.js`, `bj-restore-from-backup.js` | Bring back Brainstorm Journal entries that vanished from the sidebar, or that are gone from Firestore (from the A1Backup vault) |
| `cf-usage.mjs` | Cloudflare Workers requests per worker, per day and hour, and D1 rows written per database, hour and statement, for one account |
| `kv-usage.mjs` | KV reads, writes, deletes and lists per namespace, per day and hour, for one account |
| `rule-lint.mjs` | Counts native dialogs, emojis, 24-hour times, British spellings and "Neo Cortex" per file; each repo's rule-lint test keeps the counts from rising |
| `trading-auto-launch/launch.py` | Tony's market-morning launcher (Webull, TradeHub, TaskHub on wake after 6 AM) and, as `--analysis`, the morning Analysis tabs |

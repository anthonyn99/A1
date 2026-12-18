# Claude Lockdown

Locks a PC, or every device, so nobody can give Claude Code new input there
without a passcode. Work that is already running carries on. Built 2026-12-18,
for Tony only.

## Using it

Say it in any Claude Code session, as the whole message:

| Say something like | It does | Shortcut |
|---|---|---|
| "lockdown this device", "lock down my pc" | Locks this PC for Claude, and locks the Windows screen | `/lockdown` |
| "lock down my home pc" | Locks that PC, by its name | `/lockdown <name>` |
| "lock down everything" | Locks every PC, plus phone and web | `/lockdownall` |
| "unlock", "unlock my pc" | Opens the passcode card (from the phone: gives the link) | `/unlockdown [name]` |
| "unlock everything" | The same card, for every device | `/unlockall` |
| "what's locked?" | Lists the devices | `/lockdown status` |
| "open lockdown" | Opens the page | `/lockdown open` |

The page, `https://anthonyn99.github.io/A1/lockdown.html`, does all of it from
any browser. Its Settings button holds the passcode (change, hint, emailed
reset, biometrics) and disconnects the connector. The passcode goes on the
page only, never in a chat.

## Who is blocked

| Input | One PC locked | Everything locked |
|---|---|---|
| Typed on that PC (terminal, VS Code, the desktop app's Code tab) | Blocked | Blocked until that PC is unlocked |
| Phone, web or Claude Duet, through Remote Control | Allowed | Blocked until "Phone + web" is unlocked |
| Background tasks, loops, schedules, subagents, messages between sessions | Allowed | Allowed |
| Headless runs (Helios, Orca, MAGI, claude-mem) | Allowed | Allowed |

Unlocking a PC frees that PC. Phone and web share one lock and one unlock.

A locked PC still has to be awake to keep working. Closing a laptop's lid, or
its sleep timer, stops the work as it would on any other day.

## What it cannot block

- Ordinary Claude chat and Duet's own chat. Claude has no hook there.
- Allow and Deny buttons, Stop, claude.ai and the desktop app's chat on a PC.
  The Windows lock covers those.
- Someone signed in to Tony's Windows account. They could edit the saved state,
  start Claude without plugins, or copy the passcode hash and guess at it. A
  short passcode is quick to guess that way. Any length is allowed (Tony,
  2026-12-18); wrong tries on the page and the card are still limited.
- Shell commands typed with `!` in the terminal.
- A PC without the plugin, a session opened before it was installed, or a
  session where the plugin failed to load.

## Parts

| Part | Where |
|---|---|
| State, passcode check, connector | `workers/taskhub-reminders/lockdown.js`; tables in `migrations/0001_lockdown.sql` (D1 `LOCKDOWN_DB`, account 1) |
| Passcode | Guardian lock `tony_claude` |
| Page | `lockdown.html` |
| Claude Code plugin | `Guardian/claude/`: `register.ts` (the guards), `rules.ts` (who is blocked), `phrases.ts` (the plain words), `offline-unlock.mjs` |
| Windows screen, for a lock sent from elsewhere | Shield's agent, `Shield/desktop/src-tauri/src/remote.rs` |

The plugin runs straight from `Guardian/claude/`, so a `git pull` updates it.
Open sessions pick a change up when they restart.

### The worker's rules

- Every route needs the Guardian pass. The owner comes from the pass.
- Locking needs no passcode, but is refused until one is set. Unlocking needs
  the passcode, or the token a biometric holds. A PC's pass can never earn that
  token. Changing the passcode voids every token and connector.
- Each lock has a version that only goes up and is never reused. "Unlocked" is
  always about a version, so an old unlock can't open a newer lock.
- Eight wrong tries, then a 15-minute wait.

### Files on a PC, in `~/.a1/`

| File | What it is |
|---|---|
| `pc-pass` | the PC's Guardian pass (A1-Priv `tools/pc-pass.mjs`) |
| `lockdown-device.json` | this PC's random id |
| `lockdown.json` | the last state heard, with the passcode's salted hash; `screen` is the lock the plugin locked Windows for |
| `lockdown-offline.json` | the last offline unlock |
| `lockdown-guesses.json` | wrong offline tries |

All but `pc-pass` are made again by themselves. Without Tony's pass the plugin
does nothing, so Veda's PCs are unaffected.

### When the worker can't be reached

The last known state holds. On a locked PC, "unlock" starts
`offline-unlock.mjs`, which shows the Guardian card from `127.0.0.1` and checks
the passcode against the saved hash, with the same guess limit. It frees that
PC only, and only from the locks it knew about. Any answer from the worker
wins, so this can't skip a lock the worker confirms. "Lock down my pc" also
works offline and is sent on later. Hints, resets, biometrics, the page and
the connector need the worker.

### The Windows screen

A lock asked for on the PC locks the screen at once. For one sent from
elsewhere, Shield's 45-second poll carries the PC's id (`dev`) and hears the
newest lock's version (`claude`). It locks the screen once per version, and
skips one the plugin already handled. No extra requests.

### The connector (Claude Duet and Claude chat)

Address: `https://taskhub-reminders.av1.workers.dev/lockdown/mcp`. Add it as a
custom connector, then approve it on the Lockdown page with the passcode. It
can lock, show status and give the page's link. It has no unlock tool. It can't
tell which device the person is on, so "this device" makes it ask for a name.

### Cloud sessions

They count as web. Claude's cloud ignores marketplaces named in a repo's
settings, so nothing in `.claude/settings.json` can turn the plugin on there.
It would need a cloud environment with this setup script, the worker's address
allowed, and `A1_PASS` as a variable:

```bash
git clone --depth 1 https://github.com/anthonyn99/A1 /opt/a1
claude plugin marketplace add /opt/a1/Guardian/claude
claude plugin install lockdown@a1-guardian
```

This is untested and off. `A1_PASS` would be readable by every command Claude
runs in that environment, and it opens all of Tony's A1 data.

## Changing it

- Labels measured 2026-12-18 (`origin.kind`): typed in VS Code or a terminal =
  `composer`; phone and Duet = `bridge`; `claude -p` = `sdk` with entry `sdk-cli`.
- The worker, the page and the plugin ship on save. Run the tests first.
- A new way of sending input to Claude Code: find its `origin.kind`, then place
  it in `who()` in `rules.ts` and in the table above.
- Every guard keeps its `.catch`. It refuses only while the last known state is
  locked.

## Tests

- `node tests/lockdown.test.mjs`: the worker, the connector and Shield's poll.
- `node tests/lockdown-phrases.test.mjs`: the words that act, and ordinary work
  messages that must not.
- `node tests/lockdown-offline.test.mjs`: the offline unlock.
- `node tests/lockdown-plugin.test.js`: `claude plugin validate` and `test`.
- `node tests/live/lockdown.live.js`: the page, desktop and phone sizes.
- `cargo test --lib` in `Shield/desktop/src-tauri`.

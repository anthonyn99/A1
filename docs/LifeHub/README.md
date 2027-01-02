# LifeHub

The A1 app switcher: a launcher (three app tiles and an accent diamond) in a program's header that opens a grid of
every A1 app. It is built **once**, in `lifehub.js`, and every program uses that one
file. Don't copy its code into a program, and don't fork it.

- Opening an app that is already open in another tab focuses that tab instead of
  opening a duplicate. It uses the same named-tab scheme and `tabsync.js` handshake
  as TaskHub's header buttons, with the same tab keys, so both open the same tab.
- Names, links, icons, order and visibility are data. You edit them in the popup
  (pencil, then tap an app; drag to reorder). Each profile has its own list in one
  Firestore document: `dashboards/lifehub` for Tony and `dashboards/lifehub_veda` for Veda.
  Lists sync live to every program and device.
- A link can be a web URL **or a program on the PC** (`C:\Apps\app.exe`, a
  `\\server\share` path). See [Local programs](#local-programs).
- **There are two LifeHubs, Tony's and Veda's**, and the panel's title says which
  one is mounted: **LifeHub – Tony** or **LifeHub – Veda**. Every host names whose
  it mounts (see [Whose LifeHub](#whose-lifehub)). Since 2026-10-29.
- It shows only while the host program is **unlocked**. In programs with both
  profiles (MyList, Shield) it follows the active profile and shows that person's
  list in their accent colour.

## Add LifeHub to a program

Two lines. Nothing else in the program changes.

```html
<!-- 1. In the header, where the icon should sit (usually last, after the lock button): -->
<a1-lifehub></a1-lifehub>

<!-- 2. Once, just before </body> (after tabsync.js): -->
<script src="LifeHub/lifehub.js" defer data-lock="#applock-overlay"></script>
```

| Script attribute | Needed when | Value |
|---|---|---|
| `data-lock` | always | CSS selector for the program's **existing** lock screen. While it is on screen the launcher is not rendered at all, so there is no empty slot. |
| `data-profile` | the program is one person's | `tony` or `veda`: always mounts that person's LifeHub. |
| `data-profile-attr` | the program has Tony *and* Veda profiles | the attribute holding the active profile, on `<body>` (or `<html>`, as MAGI keeps it), e.g. `data-profile`. `tony` shows Tony's list and `veda` shows Veda's. Any other value hides the launcher. |
| `data-accent` | the program's accent isn't A1 gold | e.g. `#c0aeea` (RiftIQ, MAGI) |
| `data-accent-veda` | Veda's accent differs from the default | default `#A892B0` |

Optional, on the element: `style="--lh-size:30px"` to match the header's other
icon buttons (default 34px). A program can place several `<a1-lifehub>` elements,
for example one in a desktop header and one in a mobile header. They share one popup.

Every host carries **one** of `data-profile` or `data-profile-attr`. Then add the
program to `HOSTS` in `tests/lifehub-wiring.test.js` with its `mounts`
(`'tony'`, `'veda'` or `'follow'`); the test fails a host that doesn't say.

### Whose LifeHub

| LifeHub | Firestore | Mounted by |
|---|---|---|
| **LifeHub – Tony** | `dashboards/lifehub` | TradeHub, Insight, Vault, Everwell, RiftIQ, OneInbox (`data-profile="tony"`); TaskHub (`data-profile="tony"`: its External Links are the list, and the launcher stands in when they don't fit); Tony's profile in MAGI, MyList, Shield, Shruti, ORCA |
| **LifeHub – Veda** | `dashboards/lifehub_veda` | StudyOS (`data-profile="veda"`); Veda's profile in MAGI, MyList, Shield, Shruti, ORCA |

A Veda profile in any program shows the same list as StudyOS, because it is the
same document. Before 2026-10-29 MAGI named no profile and showed Veda Tony's list.

**Updates arrive on a plain refresh.** GitHub Pages lets browsers cache this file
for 10 minutes, so on load LifeHub checks with the server whether it is current.
That's a conditional request, normally a bodiless `304`. If a newer version is
deployed, it runs that one instead, under a one-off URL with the same `data-*`
attributes. If the check is offline or slower than 1.5s, the cached copy runs.
Code that needs `window.LifeHub` after page load should wait for the
`lifehub:ready` event on `window`.

**A new program doesn't need a code change to appear in the grid.** Add it from the
popup (pencil, then **Add**). If you want it in the initial list for a brand-new
install, add it to `DEFAULT_APPS` in `lifehub.js` with its favicon in `ICONS`.
The defaults only seed a missing list, so to put a new program into the lists
that already exist, also name its id in `ADDED_LATER`: each device adds it once
per profile (a localStorage marker), and a tile removed afterwards stays removed.
Shruti arrived this way (2026-10-19), and Lockdown on Tony's list (2026-12-18;
it isn't in Veda's defaults, so hers is skipped).

### Special cases

- **React headers** (TradeHub): write `<a1-lifehub style={{'--lh-size':'30px'}}></a1-lifehub>`
  in the JSX. It's a custom element, so it upgrades itself whenever React inserts it.
- **No Guardian on the page** (ORCA): LifeHub loads Guardian itself and signs in with the pass:
  silently from a stored pass, or by asking for the profile password when the panel opens (once;
  after Cancel, only from the refresh button). Before 2026-12-24 such a page stayed "Connecting…"
  then "Offline", because Firestore refuses a device without the pass. See Guardian's README, "The pass".
- **Firebase started lazily** (MAGI): set `window.LifeHubFirebase = () => Promise<{ db, fs }>`
  so LifeHub borrows the program's own Firestore. Otherwise LifeHub could create a
  default instance first and make the program's `initializeFirestore` throw.
- **Lock state not visible as an element**: call
  `LifeHub.configure({ locked: () => bool })`, or `profile: () => 'tony' | 'veda'`.
  `LifeHub.refresh()` re-checks immediately. Otherwise it checks every 500ms,
  locally, with no DOM writes unless the answer changes.

### A Veda-only program (StudyOS)

StudyOS (`V1/studyos.html`, since 2026-10-29) always shows Veda's list: its
script passes `data-profile="veda"`. It runs on more than one origin, so it
loads `lifehub.js` by its absolute Pages URL, and it sets `window.LifeHubFirebase`
to its own Firestore (`js/firebase-sync.js` `window._fbNotebook`), because its
Firebase app is named `studyos`, not `[DEFAULT]`. The launcher sits beside the
lock in the sidebar's toggle row (`#sos-sb-tools`, moved into the topbar below 1024px).

Veda's list gained TaskHub, StudyOS (`https://tradeboard.vedapatel05.workers.dev/studyos/`), Wellness and MAGI the same day, and Shruti was shown
again. `READDED.veda` does that once per device (an entry with `show: true`
switches a hidden tile back on), and a tile that already opens the same page under
another id counts as present. Her own Brave blocks storage, so the markers can't
be set there and nothing runs on her devices; the additions were applied to
`dashboards/lifehub_veda` from another browser on 2026-10-29.

### A host that shows the list its own way (TaskHub)

Since 2026-10-12 Tony's External Links in TaskHub (`index.html`) **are** his LifeHub
list. TaskHub loads `lifehub.js` (deferred, `data-lock="guardian"`) but places no
`<a1-lifehub>`: it draws the apps as its header buttons and edits them from its
Settings, through this API. Same store, same operations, same one listener and
batched transaction as the panel, so an edit on either side shows on the other.

| Call | Does |
|---|---|
| `LifeHub.watch(p, cb)` | `cb(apps, { synced })` now and on every change; attaches the listener. Returns an unsubscribe. |
| `LifeHub.list(p)` | the list now (hidden apps included) |
| `LifeHub.launch(p, id)` | opens it exactly as its tile does (call inside the click) |
| `LifeHub.add(p, { name, url, id?, tab? })` | returns the new id, or `null` if the link is refused |
| `LifeHub.update(p, id, { name?, url?, hidden? })` | `false` if refused |
| `LifeHub.remove(p, id)` / `LifeHub.reorder(p, ids)` | as the panel's delete and drag |
| `LifeHub.reconnect()` | the host replaced its Firestore (TaskHub does when backgrounded) |
| `LifeHub.normUrl`, `isLocalPath`, `canLocal` | the panel's own link rules |

When the buttons don't fit, TaskHub hides them: at 900px and under a tap on the page's
name opens LifeHub (`LifeHub.open(title)`), on a crowded desktop row the `<a1-lifehub>`
launcher stands in; TaskHub and Notebook, which live in the
page itself, keep their buttons.

TaskHub's header leaves out an app switched off with "Show in LifeHub", and a program
on the PC where this device can't start one. Those buttons have no App Lock (each
program has its own). Their order is LifeHub's; navorder only keeps which header
slots are links. Tony's old navorder `tonyLinks` list was brought into LifeHub once
(`_lhImport`, flag `tonyLinksInLifeHub`) and is kept unchanged. Veda's links are
still her navorder list.

## Mounted in the page (the Vault Launcher)

`LifeHub.mount(element, { scroller })` draws the panel as part of the page: no
launcher, no backdrop, nothing to dismiss. `scroller` is the page's element that
scrolls it. Once per page. The Vault Launcher extension's **LifeHub** tab
(2026-12-29) is the one host that uses it; its side is A1-Priv
`Vault/vault-lifehub.js`, and it asks for no password.

An extension can't load remote scripts, so it ships its own copy:
**after any change to `lifehub.js`, copy it to A1-Priv `Vault/lifehub.js`**
(A1-Priv `tests/wiring.test.js` fails until you do). It also can't reach
Firestore (App Check), so its `window.LifeHubFirebase` goes through the
`keychain-sync` worker's `/lifehub`, which refuses a write made over a newer
save. What that needed, usable by any host:

| Option | Does |
|---|---|
| `configure({ openTab })` | `fn(url, tabKey, app)`, true if the host opened the app itself |
| `configure({ openGroup })` | `fn(urls)`, true if the host did "Open all" itself |
| `data-additions="off"` | never add `ADDED_LATER` / `READDED` programs from this host |
| `LifeHub.flush()` | send unsaved changes now (the page is closing) |

Test, in the real extension: `node tests/live/vault-lifehub.live.js`.

## Local programs

A browser can't start a program. So a tile whose link is a local path hands off to
the **Shield desktop agent** (TaskHub's header buttons are the same tiles, so they
do the same; Veda's navorder links use `index.html` `_doOpen`).

1. The tile sends `shieldopen:lh:<profile>:<id>`, which is an opaque id, not the path.
2. In the agent, `shield.html` calls `LifeHub.localLinks(cb)`. That reports
   `{ 'lh:<profile>:<id>': path }` for both profiles, from the lists LifeHub already
   listens to. `shield.html` pushes the map into the agent with `sh_set_links`,
   merged with the navorder and StudyOS entries.
3. The agent looks the id up and opens the path. A page that only knows the
   scheme can't make it launch anything that isn't already in a list.

Inside the agent's own window, `shield.html` sets `LifeHub.configure({ openLocal })`.
Executables start directly through `sh_launch`, and the Shield tile is that window
itself. The **Shield** tile is the agent's installed exe
(`%LOCALAPPDATA%\Shield\shield-agent.exe`). Starting it again brings the running
agent's window forward. Lists saved with the old `shieldopen:show` link are moved
to the path automatically, in one write.

The path check is identical in `lifehub.js`, `index.html` and `shield.html`, and
the test enforces it. Pasted paths are cleaned up: quotes from Explorer's "Copy as
path" are removed, `file:///C:/…` is converted, and control or forbidden characters
are refused. On phones and Macs, local tiles are hidden outside edit mode because
they can't work there. If Shield isn't installed or running, a click does nothing,
the same as any unhandled protocol.

## Firebase cost (Spark plan)

| Action | Reads | Writes |
|---|---|---|
| Loading a program | 0 | 0 |
| First hover, focus or tap of the launcher | 1 (attach the one listener) | 0 |
| Another device changes the list | 1 | 0 |
| A failed connection attempt (and each automatic retry) | 0 | 0 |
| The Shield agent (only on PCs that have one) | 1 per profile list at startup, then 1 per change | 0 |
| A save (drag drop, edit, add, delete, reset) | 1 (transaction) | 1 |
| Dragging, typing, toggling before save | 0 | 0 |
| The Vault Launcher's LifeHub tab, first opened in a popup | 1 | 0 |
| A save there | 0 (1 if another device saved since) | 1 |

- Saves are batched for 350ms and committed in a transaction that re-applies the
  local change to whatever the server holds. Two devices editing at once merge
  instead of one erasing the other. A result identical to the server is never written.
- Tabs in the same browser update each other through `localStorage` for free.
- A remote change that arrives mid-drag or mid-edit is held until you finish,
  then merged under your change.
- LifeHub reuses the host's Firebase app and Firestore instance: same module URLs,
  no second connection.
- **Offline.** A failed connection shows *Offline* with a refresh button. It also
  retries on its own after 2s, 5s, 15s, 30s and then every 60s, and immediately
  when the browser comes back online or the tab returns to the front. It only
  retries while someone can use the result: the panel is open, there are unsaved
  changes, or the Shield agent is watching. An idle program never polls. A
  generation counter makes sure a retry can't leave a second listener attached.

## Data

`dashboards/lifehub`:

```js
{ v: 1, rev: <ms>, by: <client id>,
  apps: [ { id, name, url, icon, tab, hidden }, … ] }   // array order = display order
```

- `icon`: `a1:<key>` (a built-in A1 icon), an `https://` or `data:image/…` image,
  or `""` for automatic (the program's own icon, otherwise the site's favicon,
  otherwise a letter).
- `tab`: the named-window key. The built-ins match TaskHub's (`tradehub`,
  `warroom`, `vault`, `everwell`, `magi`, `shield_tony`). A stored Solace
  tile is moved to Everwell (address, name, icon, tab) on sync (`movedPatch`).

## Known limits

These are inherited from the browser, the same as TaskHub's buttons.

- With the Vault extension (desktop, 1.5.6+) a tap goes to the extension, which sees
  every tab: it switches to the app's tab wherever it is (opened by hand, restored,
  either origin) and opens one only if there is none. Without it (phones):
- A tab you opened yourself (bookmark, typed URL) names itself after its program
  (tabsync.js `OWN`, the tiles' tab keys), so it still answers the handshake.
- A1 is on two origins (github.io and a1-priv). A launcher hands a page on the other
  origin its key as `?a1tab=` (Brave wipes window.name across sites), and that page
  runs the handshake on its own origin. If the old tab comes forward, the new one
  closes. Otherwise the old one retires. Either way you end up with one tab.
- A phone freezes background tabs, and a frozen tab can't answer. Then you get a second tab.
- After a browser restart, Chrome only lets a tab focus itself if it had recent
  interaction. Otherwise the old tab retires and yours loads fresh. You still end
  up with exactly one tab.
- A cross-origin link (e.g. Gmail) can't run `tabsync.js`, so it gets name
  pairing only.

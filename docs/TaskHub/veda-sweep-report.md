# Veda sweep report, December 25, 2026

For Tony's Claude. Work done on Veda's PC. **The TaskHub fix is on this branch only
(commit `7f836db1`); please review it before it goes to main.**

## 1. Update

A1 was already level with origin/main (`cda5dc1a`). No pull was needed and no local
change was lost.

## 2. StudyOS reminder retries: shipped

- Commit `3260c881` on main: `V1/StudyOS/js/push.js`, `tests/studyos-push-retry.test.js`.
- The files' 12:03 PM timestamps came from an automatic `git pull --autostash`. The
  autostash commits show the same content since at least December 24, so no session
  was editing them.
- Review: retries were spaced (1 minute doubling to 30) and end with the page, but had
  no limit. Added: 8 tries (about 90 minutes), then it rests until the next page load or
  an edit of the reminder. A canceled reminder leaves no retry record behind.
- Tests: `studyos-push-retry` 17 passed; V1 `npm run test:studyos` passed; A1 `npm test`
  206 of 207 suites passed, `taskhub-sync` included.
- The one failure, `layout.test.js`, is not from this change: a video, `tCR6Hmzx4sU.mp4`, is
  committed at the repo root (`128b6b7e`). It was left there for Tony to move or remove.
- Live: GitHub Pages serves a `push.js` identical to the repo's, and so does the
  StudyOS Worker. Sync guard, Pages and Deploy V1 Workers all succeeded.
- Known gap, not changed: if the page closes after a write is queued and the server
  refuses it later, the entry stays marked saved and is not retried.

## 3. The TaskHub sync failure

### Cause: a real fault in TaskHub, in `_casWrite` (index.html), both sides

An edit made before the first cloud load carries `_baseRev: undefined` ("built on
nothing"), so its save merges as a union. A second edit queued before that merge
finished carries it too, though by then the state is built on the merged copy.

```
Device B                                Cloud              Device A
edit 1 (no base) -> save 1 starts
edit 2 (no base) queued
save 1 merges, includes edits 1 + 2 --> rev 1
                                        rev 2 <----------- ticks t2
save 2: still "no base", union merge
  B's old t2 (not done) wins ---------> rev 3: tick lost
```

The union also brings back a task the other device deleted in between. It needs a slow
start (two edits before the first load settles) and another device saving at that moment.

### Evidence

- The December 24 failing run (below) shows it. Device B logged
  `cloud v0, ours built on vnone`, then `cloud v2, ours built on vnone`: the second save
  forgot the base the first one had set, and it landed on A's version.
- New section 5 of `tests/taskhub-sync.test.js` forces that order. On the unfixed
  index.html, the tick was lost and the deleted task came back, on both Tony's and Veda's
  TaskHub (output below). With the fix it passes.

### Why it shows on this PC

A page takes 30 to 40 seconds to open in the test (about 23 of them with the main thread
busy after the scripts load), and up to about 90 seconds with several copies running. So
the test's edits land before the first load settles.

### A second, separate fault, in the test only

Section 1 waited 9 seconds for B's tasks. Two of 12 instrumented runs failed that way
while the PC was overloaded; the tasks arrived a few seconds later and nothing was lost.

### The fix (this branch)

- `index.html`: `_cas[doc].merged` is set once a merge has been shown. After that, a save
  with no base uses the current state and the current base.
- `tests/taskhub-sync.test.js`: section 5; longer waits (the checks are unchanged); and
  `--disable-extensions`, because Edge installs an ad blocker into every new profile on
  this PC and its script ran inside the test page.
- `docs/TaskHub/versioned-save.md`: the case is described.
- Full `taskhub-sync` with the fix: 3 of 3 runs passed. `sync-guard` (116), `taskhub-merge` and
  `syntax-check` pass.

### Not explained

The December 23 run (below) failed differently: B's two new tasks never reached the cloud.
Its log has the same `vnone` sign after an earlier merge, but this fault alone does not
explain the missing tasks, and it did not happen again. Edits made before sign-in finishes
were ruled out: they are saved on both sides. One lead, not tested: `setDataBg` and
`setDataLocalOnly` write `stateRef` inside a React updater, which runs at the next render
and could overwrite a newer edit in the ref.

### Failing run, December 24 (tick lost), full output

```
index: index.html

1. The 2026-10-19 reset (Tony)
  ok    device A opens Tony’s TaskHub
  ok    A shows the cloud copy
  ok    device B opens Tony’s TaskHub
  ok    B’s new tasks reach the cloud
        today on server: [["n2","Record game",""],["t2","Morning task",""]]
  ok    yesterday’s added task survives A’s save: n1,t1
  ok    today’s added task survives: n2,t2
  ok    nothing is duplicated by the merge
  FAIL  A’s own tick is saved too
  ok    A now shows B’s tasks
  FAIL  B shows A’s tick
  ok    the doc carries a version that matches its head

2. Both devices edit Veda’s TaskHub at once
  ok    both open Veda’s TaskHub
  ok    every edit from both devices is in the cloud: v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4
  ok    and on both devices

3. A save from an old app version
  ok    an up-to-date device saves the real state back over it: v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4
  ok    with a new version

4. A finite repeat through each task dialog
  ok    tony opens for finite repeat
  ok    tony add control is visible at 1280px
  ok    tony offers Next X days
  ok    tony has no alternating sequence option
  ok    tony shows the day count
  ok    tony saves exactly four linked occurrences to the mock cloud
  ok    tony stores the last day as the end date
  ok    tony opens for finite repeat
  ok    tony add control is visible at 390px
  ok    tony offers Next X days
  ok    tony has no alternating sequence option
  ok    tony shows the day count
  ok    tony saves exactly four linked occurrences to the mock cloud
  ok    tony stores the last day as the end date
  ok    veda opens for finite repeat
  ok    veda add control is visible at 1280px
  ok    veda offers Next X days
  ok    veda has no alternating sequence option
  ok    veda shows the day count
  ok    veda saves exactly four linked occurrences to the mock cloud
  ok    veda stores the last day as the end date
  ok    veda opens for finite repeat
  ok    veda add control is visible at 390px
  ok    veda offers Next X days
  ok    veda has no alternating sequence option
  ok    veda shows the day count
  ok    veda saves exactly four linked occurrences to the mock cloud
  ok    veda stores the last day as the end date

--- writes ---
dashboards/main rev=1 today=n2,t2 yest=n1,t1
dashboards/main rev=2 today=n2,t2 yest=n1,t1
dashboards/main rev=3 today=n2,t2 yest=n1,t1
dashboards/vedasdash rev=1 today=v1,va0 yest=
dashboards/vedasdash rev=2 today=v1,va0,va1 yest=
dashboards/vedasdash rev=3 today=v1,va0,va1,va2 yest=
dashboards/vedasdash rev=4 today=v1,va0,va1,va2,va3,va4 yest=
dashboards/vedasdash rev=5 today=v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=
dashboards/vedasdash rev=6 today=v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=
dashboards/vedasdash rev=7 today=v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=
dashboards/main rev=4 today=my22drzyjh140,n2,t2 yest=my22drzygiyt3,n1,t1
dashboards/main rev=5 today=my22drzyjh140,my22f2gxww5hg,n2,t2 yest=my22drzygiyt3,n1,t1
dashboards/vedasdash rev=8 today=my22gk0vfpxm1,v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=my22gk0vabkol
dashboards/vedasdash rev=9 today=my22gk0vfpxm1,my22igkx2ilji,v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=my22gk0vabkol

--- device A log ---
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[TaskHub] another device saved first (cloud v1, ours built on v0) — merged both.
[Veda] the cloud copy was saved by an old app version, outside the version check — saving ours over it
--- device B log ---
[TaskHub] another device saved first (cloud v0, ours built on vnone) — merged both.
[TaskHub] another device saved first (cloud v2, ours built on vnone) — merged both.
[TaskHub (Veda)] another device saved first (cloud v3, ours built on v0) — merged both.
[TaskHub (Veda)] another device saved first (cloud v4, ours built on v3) — merged both.
[Veda] the cloud copy was saved by an old app version, outside the version check — saving ours over it

2 FAILED
```

### Failing run, December 23 (tasks missing), full output

```
index: index.html

1. The 2026-10-19 reset (Tony)
  ok    device A opens Tony’s TaskHub
  ok    A shows the cloud copy
  ok    device B opens Tony’s TaskHub
  FAIL  B’s new tasks reach the cloud
        today on server: [["t2","Morning task",""]]
  FAIL  yesterday’s added task survives A’s save: t1
  FAIL  today’s added task survives: t2
  ok    nothing is duplicated by the merge
  ok    A’s own tick is saved too
  FAIL  A now shows B’s tasks
  ok    B shows A’s tick
  ok    the doc carries a version that matches its head

2. Both devices edit Veda’s TaskHub at once
  ok    both open Veda’s TaskHub
  ok    every edit from both devices is in the cloud: v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4
  ok    and on both devices

3. A save from an old app version
  ok    an up-to-date device saves the real state back over it: v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4
  ok    with a new version

4. A finite repeat through each task dialog
  ok    tony opens for finite repeat
  ok    tony add control is visible at 1280px
  ok    tony offers Next X days
  ok    tony has no alternating sequence option
  ok    tony shows the day count
  ok    tony saves exactly four linked occurrences to the mock cloud
  ok    tony stores the last day as the end date
  ok    tony opens for finite repeat
  ok    tony add control is visible at 390px
  ok    tony offers Next X days
  ok    tony has no alternating sequence option
  ok    tony shows the day count
  ok    tony saves exactly four linked occurrences to the mock cloud
  ok    tony stores the last day as the end date
  ok    veda opens for finite repeat
  ok    veda add control is visible at 1280px
  ok    veda offers Next X days
  ok    veda has no alternating sequence option
  ok    veda shows the day count
  ok    veda saves exactly four linked occurrences to the mock cloud
  ok    veda stores the last day as the end date
  ok    veda opens for finite repeat
  ok    veda add control is visible at 390px
  ok    veda offers Next X days
  ok    veda has no alternating sequence option
  ok    veda shows the day count
  ok    veda saves exactly four linked occurrences to the mock cloud
  ok    veda stores the last day as the end date

--- writes ---
dashboards/main rev=1 today=t2 yest=t1
dashboards/main rev=2 today=t2 yest=t1
dashboards/main rev=3 today=t2 yest=t1
dashboards/vedasdash rev=1 today=v1,va0 yest=
dashboards/vedasdash rev=2 today=v1,va0,va1,va2 yest=
dashboards/vedasdash rev=3 today=v1,va0,va1,va2,va3 yest=
dashboards/vedasdash rev=4 today=v1,va0,va1,va2,va3,va4 yest=
dashboards/vedasdash rev=5 today=v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=
dashboards/vedasdash rev=6 today=v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=
dashboards/main rev=4 today=my133zf4be613,t2 yest=my133zf3hwq5h,t1
dashboards/main rev=5 today=my133zf4be613,my134lydcg4qi,t2 yest=my133zf3hwq5h,t1
dashboards/vedasdash rev=7 today=my1354awq1w5s,v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=my1354awsbu2m
dashboards/vedasdash rev=8 today=my1354awq1w5s,my135og748len,v1,va0,va1,va2,va3,va4,vb0,vb1,vb2,vb3,vb4 yest=my1354awsbu2m

--- device A log ---
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Veda] the cloud copy was saved by an old app version, outside the version check — saving ours over it
--- device B log ---
[TaskHub] another device saved first (cloud v0, ours built on vnone) — merged both.
[TaskHub] another device saved first (cloud v1, ours built on v0) — merged both.
[TaskHub] another device saved first (cloud v2, ours built on vnone) — merged both.
EXC TypeError: Cannot read properties of undefined (reading 'useCache')
    at ge (chrome-extension://ndcileolkflehcjpmjnfbnaibdcgglog/vendor/@eyeo/webext-ad-filtering-solution/content.js:18:99516)
EXC Error: Could not establish connection. Receiving end does not exist.
[TaskHub (Veda)] another device saved first (cloud v4, ours built on vnone) — merged both.

4 FAILED
```

### Section 5 on the unfixed index.html

```
index: index.html


5. Two edits before the first cloud load, another device saving in between
  ok    tony opens before the cloud copy arrives
  ok    the second save lands after the other device’s
  ok    both edits are in the cloud: c1,c2,gone,t2
  FAIL  the other device’s tick survives
  FAIL  and its deletion too
  ok    veda opens before the cloud copy arrives
  ok    the second save lands after the other device’s
  ok    both edits are in the cloud: c1,c2,gone,v1
  FAIL  the other device’s tick survives
  FAIL  and its deletion too

--- writes ---
dashboards/main rev=2 today=c1,c2,gone,t2 yest=t1
dashboards/main rev=4 today=c1,c2,gone,t2 yest=t1
dashboards/vedasdash rev=2 today=c1,c2,gone,v1 yest=
dashboards/vedasdash rev=4 today=c1,c2,gone,v1 yest=

--- device A log ---

--- device B log ---
```

### Instrumented run, section 1 (the 9-second wait), December 25

`*` marks a ticked task. "stop after 1" is the probe ending itself, not a failure.

```
index: index.html

1. The 2026-10-19 reset (Tony)
  ok    device A opens Tony’s TaskHub
  ok    A shows the cloud copy
  ok    device B opens Tony’s TaskHub
  FAIL  B’s new tasks reach the cloud
        today on server: [["t2","Morning task",""]]
  ok    yesterday’s added task survives A’s save: n1,t1
  FAIL  today’s added task survives: t2
  ok    nothing is duplicated by the merge
  ok    A’s own tick is saved too
  ok    A now shows B’s tasks
  ok    B shows A’s tick
  FAIL  the doc carries a version that matches its head
TIMELINE
44.19 A first GET dashboards/main ver=1
45.67 A shown; loaded=true
46.81 A first GET dashboards/main_head ver=0
109.17 B first GET dashboards/main ver=1
117.84 B first GET dashboards/main_head ver=0
126.52 B open; loaded=false state=t1 | t2
144.99 B COMMIT main rev=1 [["t1","n1"],["t2"]]
150.35 B first GET dashboards/main ver=3
152.76 B first GET dashboards/main_head ver=4
156.01 A before tick [["t1"],["t2"]] loaded=true
156.16 A after tick [["t1"],["t2*"]] loaded=true
156.28 A first GET dashboards/main_head ver=4
156.31 A +1 [["t1"],["t2*"]] loaded=true
156.38 A first GET dashboards/main ver=3
156.44 A +2 [["t1","n1"],["t2*"]] loaded=true
156.47 A COMMIT main rev=2 [["t1","n1"],["t2*"]]
156.61 A +3 [["t1","n1"],["t2*"]] loaded=true
156.78 A +4 [["t1","n1"],["t2*"]] loaded=true
156.96 A +5 [["t1","n1"],["t2*"]] loaded=true
157.07 B first GET dashboards/main ver=5
157.08 A +6 [["t1","n1"],["t2*"]] loaded=true
157.26 A +7 [["t1","n1"],["t2*"]] loaded=true
157.40 A +8 [["t1","n1"],["t2*"]] loaded=true
157.75 B first GET dashboards/main_head ver=6
160.05 A pre-release [["t1","n1"],["t2*"]] loaded=true
161.52 A first GET dashboards/main ver=5
164.18 B COMMIT main rev=3 [["t1","n1"],["t2*","n2"]]
164.96 A first GET dashboards/main ver=8
165.01 B first GET dashboards/main ver=8
  FAIL  stop after 1

--- writes ---
dashboards/main rev=1 today=t2 yest=n1,t1
dashboards/main rev=2 today=t2 yest=n1,t1
dashboards/main rev=3 today=n2,t2 yest=n1,t1

--- device A log ---
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[Unarchive] Veda failed — will retry: archive read failed for 2018
[TaskHub] another device saved first (cloud v1, ours built on v0) — merged both.
--- device B log ---
[Firebase] TaskHub save failed: cas-timeout
[TaskHub] another device saved first (cloud v1, ours built on v0) — merged both.
[TaskHub] another device saved first (cloud v2, ours built on v1) — merged both.

4 FAILED
```

## 4. Brave and the Launcher

- `V1/Launcher/launcher-key.local.json` exists and git ignores it. The manifest is 1.2.1.
- The key works: GET `/links` answered 200.
- Brave was **not** restarted: Claude Code's permission check blocked closing it.
- Brave had already started at 11:16 AM on December 25, after the new files arrived. It had
  version 1.2.1 loaded, but the key was not in the Launcher's storage.
- Instead, only the Launcher was reloaded, from Brave's extensions page in a separate window
  that was then closed. No other window or tab was closed.
- Launcher picked up the key: **yes** (checked in its extension storage after the reload).

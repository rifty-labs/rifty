---
area: vfs
status: draft
title: A replica read started before closeAll() behind a pending op, or through a link, rejects EPERM
created: 2027-01-01
why: ADR-0643's `beforeClose` promise (reads started before `closeAll()` in the same turn complete) holds only for a direct path with nothing pending; behind a pending op, and where the store is asked again past a link, the read rejects `EPERM` — loud, S4; in the product a stopped no-COI install meets it, nothing of it leaves the Worker
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0429-preserve-subtree-failure-scope-and-native-reader-lifetimes.md, docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md, docs/backlog/vfs/reference/replica-close-pending-reads.probe.ts, docs/backlog/vfs/reference/replica-close-no-coi-stop.probe.ts, docs/backlog/vfs/reference/replica-clean-link-skip.probe.ts, docs/backlog/vfs/reference/replica-close-stop-browser.probe.ts, docs/backlog/vfs/reference/replica-close-stop-browser-worker.probe.ts]
code: [packages/vfs/src/opfs-replica.ts, packages/vfs/src/opfs-replica-store.ts, packages/vfs/src/opfs-sync.ts, packages/workbench/src/workers/no-coi-owner-stop.ts, packages/workbench/src/glue/install-mirror-vfs.ts]
---

## Context

Embedder directly on the replica pair (`createReplicaPair` / `installOpfsFs({ layout: 'replica' })`):
`/d/f` = `old` flushed; an op pending at the path or above; `readFileText`, `stat`, `exists`, `readdir`
called, then `closeAll()` in the same turn, no `await`. Probe on main `2d2a9d4be3`, node v24.16.0
(`reference/replica-close-pending-reads.probe.ts`, command in its header):

```
replica  | nothing pending: ["old",3,true,["f"]]; reopened /d/f=old
replica  | a write pending at the path: ["REJECT OPFS replica is closed" ×4]; reopened /d/f=new
replica  | a mkdir -p pending above it: ["REJECT OPFS replica is closed" ×4]; reopened /d/f=old
per-file | nothing pending: ["old",3,true,["f"]]; after flush /d/f=old
per-file | a write pending at the path: ["old",3,true,["f"]]; after flush /d/f=new
per-file | a mkdir -p pending above it: ["old",3,true,["f"]]; after flush /d/f=old
```

Loud (`EPERM`), data intact. per-file always answers (it has no §7 barrier: stale `old` with a write
pending). `readdir` waits for an op directly inside the directory too (§7), so it rejects with one
pending there alone; `/d/f` above is that case as well.

Through a link (`installOpfsFs`' async view, a `LinkResolvingVfs` over `ReplicaVfs`) the read rejects
with nothing pending too: the step to the target is a second store call, made after the close. Probe
`reference/replica-close-no-coi-stop.probe.ts`, same turn: `readFile` of a file `ok`; `readFile` by a
link to it and `stat` by a link to a directory `EPERM OPFS replica is closed`, no barrier waited.

Promised: ADR-0643 Proof — "`beforeClose`: reads started before `closeAll()` in the same turn
complete"; ADR-0429 — "closeAll waits for admitted reads". The `beforeClose` row
(`tests/browser-unit/fixtures/replica-async-read-worker.ts`) and `ReplicaVfs.read`'s comment cover only
a direct path with nothing pending. Why: a §7 read awaits `reportingBarrier` before the store registers
it a reader (`opfs-replica-store.ts` `reading`); `closeAll()` sets the store closing at once, the
read's later `entry()` → `assertWritable()` throws. `0f5e4c6eb5` (2026-12-25) made the nothing-pending
read start in the call's turn; the barrier case stayed.

Cost of the nearest local fix, measured (mutant of `ReplicaVfs.read`: with a barrier, the read is a
store reader from its call, barrier included): `writeFileSync('/f')`, `readFileText('/f')`, `flush()`,
first commit = base — `flush` 5 ms → 30 005 ms, `total` 0 → 1 (the base commit awaits its retiring
readers, among them the read waiting on that commit; the 30 s report timeout frees it), and with
`closeAll()` after it the read still rejects `EPERM`. A new mechanism here → §Class-kill sweep first.

## In the product

Since ADR-0697 (2026-12-27) `closeAll()` has one caller, the no-COI owner's stop (`no-coi-owner-stop.ts`
`stopOwner`). One reader of the replica lives in that realm: `createNoCoiInstallContext`'s `native` (a
`LinkResolvingVfs` over `ReplicaVfs`), used by `InstallMirrorVfs` alone, and only after
`isPersistenceClean(path)`.

Cause: `isPersistenceClean(link)` looks at the link, not at its target. Wider than this item: each
caller's "clean" is the link's. The one caller today is `InstallMirrorVfs`; its skip also checks what
it reads (`writeFile` the bytes, `mkdir` the kind), and the read waits at the target. Probe
`reference/replica-clean-link-skip.probe.ts`, native handles supplied: 10 cases through a link, 9 saved,
1 (a failed save) not saved and reported by `flush`.

- Direct path: clean implies no barrier at it; the read starts in the call's turn and the close waits
  for it.
- A link as the last name, an op pending at its target: clean, the read waits at the target, the
  close comes first. `reference/replica-close-no-coi-stop.probe.ts`, real `stopOwner`: the
  installer's `writeFile` and `mkdir -p`, 2 of 2,
  `EPERM OPFS replica is closed`: the read's refusal is caught, the ordinary write after it meets the
  closed store (the program's death is not supplied there). Without the stop both `ok`; any new
  installer write after the stop, no link, gets the same `EPERM`.

No call outside the Worker sees the refusal. Chromium, real OPFS (`reference/replica-close-stop-browser.probe.ts`,
commands in its header): `toolchain.install()` in flight writes `package-lock.json`, a link to a file with
a pending op; the disk held 300 ms past `restart()` / `dispose()`. 46 stops, the read at the barrier in
each:

- 23 where the Worker ends with the flush: no refusal seen before its end;
- 23 where one more op keeps it alive: the read rejects `EPERM`, the installer's write then
  `RIFTY_PROCESS_EXIT` (the program is dead before the store is asked);
- outside, all 46: `install()` rejects `WorkerTerminated`, as it does on a direct path (47 stops); hung
  stops 0, `unflushedWrites: false`; the slowest 2.3 s, direct path 3.2 s. Unhandled rejections 0 in the
  page and in the Worker; the Worker's listener is proved where it outlives the refusal (the control, one
  left on purpose: seen 24 of 24).

The disk differs: the next opening reads the pending op's text through the link (46 of 46), the
installer's on a direct path (47 of 47), whose write is made at the call, before the stop. The install is
rejected in both.

Three series, 120 runs: 3 failed in the probe's setup, before the install (the one that said why: the
Worker from sources missed the default `startupTimeoutMs`, raised since); 1 on a check of the probe that
took the next Worker's message for the stopped one's. The checks of order and of the disk came after the
series; one more pass with them, 10 of 10.

## Question

Should a replica read started before `closeAll()` answer behind a pending op and through a link (the
close waits for it), or is `beforeClose` narrowed to a direct path with nothing pending (ADR-0643/0429
corrected)?

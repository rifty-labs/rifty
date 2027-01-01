---
area: vfs
status: draft
title: A replica read started before closeAll() behind a pending op rejects EPERM
created: 2027-01-01
why: ADR-0643's `beforeClose` promise (reads started before `closeAll()` in the same turn complete) holds only with nothing pending; with a pending op at the path or above, all four async reads reject — data intact, S4; no product path reaches it today
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0429-preserve-subtree-failure-scope-and-native-reader-lifetimes.md, docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md, docs/backlog/vfs/reference/replica-close-pending-reads.probe.ts, docs/backlog/vfs/reference/replica-close-no-coi-stop.probe.ts]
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

Loud (`EPERM`), data intact. The replica's two paths disagree (nothing pending → answers); per-file
always answers (it has no §7 barrier: stale `old` with a write pending).

Promised: ADR-0643 Proof — "`beforeClose`: reads started before `closeAll()` in the same turn
complete"; ADR-0429 — "closeAll waits for admitted reads". The `beforeClose` row
(`tests/browser-unit/fixtures/replica-async-read-worker.ts`) and `ReplicaVfs.read`'s comment cover only
nothing pending. Why: a §7 read awaits `reportingBarrier` before the store registers it a reader
(`opfs-replica-store.ts` `reading`); `closeAll()` sets the store closing at once, the read's later
`entry()` → `assertWritable()` throws. `0f5e4c6eb5` (2026-12-25) made the nothing-pending read start in
the call's turn; the barrier case stayed.

Cost of the nearest local fix, measured (mutant of `ReplicaVfs.read`: with a barrier, the read is a
store reader from its call, barrier included): `writeFileSync('/f')`, `readFileText('/f')`, `flush()`,
first commit = base — `flush` 5 ms → 30 005 ms, `total` 0 → 1 (the base commit awaits its retiring
readers, among them the read waiting on that commit; the 30 s report timeout frees it), and the read
would still get `EPERM` from the closing store. An honest repair needs a new reader state — admitted
before the close, exempt from its seal and from base reclamation, awaited by `closeAfter` — so the
close itself would wait for barrier reads (up to the report timeout). New mechanism → §Class-kill
sweep first.

In the product: since ADR-0697 (2026-12-27) `closeAll()` has a caller, the no-COI owner's stop
(`no-coi-owner-stop.ts` `stopOwner`). Unreachable there: in that realm, once its fs composition is
set, `asyncVfs()` is a `SyncMirrorVfs`; the one `ReplicaVfs` holder is `createNoCoiInstallContext`'s
`native`, read only by `InstallMirrorVfs`, and only after `isPersistenceClean(path)` in the same turn —
false exactly when `readBarrier(path, false)` would wait (`hasPendingAtOrAbove`). Its read starts in
the call's turn and the close waits for it; a failed one is caught and the ordinary write follows.
Probe (`reference/replica-close-no-coi-stop.probe.ts`, the installer's writes and `mkdir -p` at clean
and pending paths, `closeAll()` in the same turn, then `stopOwner`): barriers asked
`["/p/d/clean: none","/p/d: none"]`, all four calls `ok`. Not checked: a read through a link whose
target has a pending op.

## Question

Should a replica read started before `closeAll()` behind a pending op answer (a new reader state; the
close waits for it), or is `beforeClose` narrowed to nothing pending (ADR-0643/0429 corrected)?

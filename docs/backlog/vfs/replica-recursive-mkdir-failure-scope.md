---
area: vfs
status: draft
title: A recursive mkdir names its existing parents, so a failed batch marks them dirty and a pending one makes reads under them wait
created: 2026-12-17
why: A quota failure in one directory makes an already persisted sibling file report EIO on sync; with ADR-0643 §7's read rule, reads under an existing top directory take a barrier while the mkdir waits
sources: [ADR-0358, docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, PR #1428 review, docs/backlog/vfs/persist-ledger-fault-rows-completion.md]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-drain-scheduler.ts, packages/vfs/src/opfs-persist-ledger.ts, packages/workbench/src/glue/install-mirror-vfs.ts, packages/workbench/src/workers/project-terminal-namespace.ts]
---

## Context

Main `fe4c5439d`, Node 24.16.0. Real Workbench guest VFS over
`installOpfsFs` with replica layout. Supply only native storage handles.
`persistMkdirAsync` names the whole recursive chain, including existing
parents. `persistReplicaBatch` records every named path on failure.

1. Mount `/.rifty/workbench/v2/projects/scratch/tree` (P) at `/home/project`.
   Persist `P/existing/`, `P/node_modules/` and `P/data.db` containing byte
   123. Check the owner's `syncFile(P/data.db)` succeeds.
2. Through the guest view, call
   `mkdirSync('/home/project/existing', {recursive: true})` and write
   `/home/project/existing/out` in the same batch. Reject the native
   segment write with `QuotaExceededError`. Inspect before any further mutation.
3. The persisted byte remains 123. Eight failures include P. On the owner,
   `syncFile(P/data.db)` throws `EIO` and `isPersistenceClean(P/node_modules)`
   returns false. Omitting mkdir leaves only the output path failed,
   sync succeeds and the dependency directory stays clean.

Pin this guest case when revisiting replica failure attribution.

## Pending: reads under existing parents wait

Same naming, second consequence; found in the #1428 cross-review (Opus 5.5).
The registry scope is the chain on purpose: in files layout a later `/a/f`
write must find `/a` there (comment at `persistMkdirAsync`, ADR-0358 ancestor
gating). Since #1428 (ADR-0643 §7: a replica async read waits for an op
pending at its path or above), `mkdir -p /a/b/c` with `/a/b`
existing puts the read barrier on every async read under `/a` and on
`readdir('/')` while it is pending. The answers are right; the cost is a
barrier, which commits the batch before its 100 ms spacing.

Probe (Opus 5.5's own scratch test, not in the repo: real `OpfsFsSync`,
controlled commits, #1428 at `393258da2`): `readBarrier('/a/b/f', false)`
defined, `isPersistenceClean('/a/b/f')` false. The clean answer predates #1428
(`hasPendingAtOrAbove`): the installer's skip check (`InstallMirrorVfs`)
treated such a path as unclean before it.

Count so far (#1428 at `a9d8e0fb4`, no-COI `vite@7.3.6` install, 4 bins,
committed lock; one line per replica commit and per read that waited, over a
`BroadcastChannel`; 2 runs each, identical): cold 344 ops / 4 commits, repeat
19 / 7, repeat 2 19 / 7; reads waited 0 in each; the three vfs files of main
before #1428, at the same base, gave the same. The installer reads only paths
`isPersistenceClean` reports clean, the same at-or-above check as the barrier
for `readFile`/`stat`, so it never waits.

## Question

Does the chain scope cost a measurable barrier or forced commit anywhere?
Decide it by count: extra barriers and forced commits per install (above: 0
reads waited for the no-COI installer, so 0 inferred), and per embedder
`asyncVfs()` read after a `mkdir -p` (`initBackend({ namespace })`, then
`mkdirSync('/w')` and `new Shell({ cwd: '/w' })` running
`git init && mkdir -p src/lib && git status`: shell `ls` reads the sync mirror,
`git` the replica's async view), with and without the existing ancestors in the
scope. The cwd must exist before the `mkdir -p`: at Shell's default `/` the chain
is `/src`, `/src/lib`, both new, so both variants have the same scope, and
`/.git` is not under it. Shipped `OpfsFsSync` (replica, only the native commit supplied), main
`03edf5bf6`: after `mkdir -p /src/lib` a read of `/.git/HEAD` takes no barrier;
after `mkdir -p /w/src/lib`, one of `/w/.git/HEAD` does. The Shell + git run
itself not done. Open: whether batch mode needs the chain
at all (batches commit in FIFO order, so the files-layout race may not exist
there), and whether a pending chain makes a cached install write a package it
could skip (the counts above match main before #1428, where the clean check is
the same, so they do not settle it).

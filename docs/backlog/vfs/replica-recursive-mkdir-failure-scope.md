---
area: vfs
status: draft
title: A failed replica batch with recursive mkdir marks existing parents dirty
created: 2026-12-17
why: A quota failure in one directory makes an already persisted sibling file report EIO on sync.
sources: [ADR-0358, docs/backlog/vfs/persist-ledger-fault-rows-completion.md]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-persist-ledger.ts, packages/workbench/src/workers/project-terminal-namespace.ts]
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

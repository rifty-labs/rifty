---
area: vfs
status: draft
title: A link another process puts on a path between the link view's walk and the operation reaches the program as the store's `ELINK`
created: 2026-12-26
why: "Node never answers `ELINK` (it is the store's signal to the view, ADR-0596); Linux, with the link there when its walk passes, follows it. In rifty an exclusive create and a rename check the walk, then make the store call outside the view's follow loop — a link put in between is `ELINK open` / `ELINK rename`, and in no-COI the claims of a rename are already revoked"
sources: [ADR-0596, PR-vfs-links-direct-path]
code: [packages/vfs/src/links.ts, packages/workbench/src/workers/install-claim-fs.ts, packages/runtime-js/src/builtins/fs-link-walk-race.fault.test.ts]
---

## Context

Found writing the race rows of PR vfs-links-direct-path; the same on main (rows green on both).
`LinkResolvingFsSync` follows a link when the store refuses one (`ELINK`) only in `#one`/`#run`.
Two syscall operations take the walk first and the store call after, outside them:

- `create(…, exclusive)`: the walk of the name's directory, then `#statLinkFree(entry)` — a link
  put on the way in between: that `lstat` answers `ELINK`, rethrown. `writeFileSync(p, …, { flag:
  'wx' })` → `ELINK open` (row «before the name is answered»).
- `rename(from, to)`: both walks, then `store.renameSync(src, dst)` — a link put on either way →
  `ELINK rename`, nothing moved (row «before the rename»).

Under `InstallClaimFs` (no-COI) `renameSync` runs `revokeIn(from)` — removes the install claims
under `from` — before `raw.renameSync` (install-claim-fs.ts:116-120); the race above then throws
`ELINK` with the claims gone and nothing moved.

Repro: `fs-link-walk-race.fault.test.ts` (another writer on the real `MemoryFsSync` at one store
call). The user path: two programs of a project, one swapping a directory for a link (a package
manager re-linking `node_modules`) while the other creates or renames under it. Not reproduced
with two real programs.

## Question

What answers Linux's in that window (the walk with the link there: followed), at what cost in
store calls on the link-free path — and is it the same change as the owner-side create in one
step (`runtime-js/fs-open-create-in-one-step.md`)?

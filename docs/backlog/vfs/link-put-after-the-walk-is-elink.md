---
area: vfs
status: draft
title: A link another process puts on a path while or after the link view walks it reaches the program as the store's `ELINK`
created: 2026-12-26
why: "`ELINK` is the store's signal to the link view (ADR-0596), not an answer of a Linux syscall; in rifty an exclusive create, a rename and a hard link meet it outside the view's follow loop when a link is put on the way between the walk and the store call — `ELINK open` / `ELINK rename` / `ELINK link` reach the program"
sources: [ADR-0596, PR-1623]
code: [packages/vfs/src/links.ts, packages/vfs/src/hard-link.ts, packages/workbench/src/workers/install-claim-fs.ts, packages/runtime-js/src/builtins/fs-link-walk-race.fault.test.ts]
---

## Context

Found writing the race rows of PR #1623; the same on main (rows green on both).
`LinkResolvingFsSync` follows a link the store refuses (`ELINK`) in `#one`/`#run` and in
`#collapse`; `canonical` follows one it meets by `lstat`, but rethrows an `ELINK` its `lstat` gets
(a link put above the name it asks). Three syscall operations take the walk first and the store
call after, outside the follow loop:

- `create(…, exclusive)`: the walk (`walkedEntry`), then `#statLinkFree(target)` — a link put on
  the way in between: that `lstat` answers `ELINK`, rethrown. `writeFileSync(p, …, { flag: 'wx' })`
  → `ELINK open` (row «before the name is answered»).
- `rename(from, to)`: both walks, then `store.renameSync(src, dst)` — a link put on `to`'s way →
  `ELINK rename`, nothing moved (row «before the rename»; no row for `from`'s way).
- `hardLink(existing, to)` (`hard-link.ts`): the walk of `to`, then `isTaken`'s `lstat` of the new
  name — a link put on the way in between: `ELINK link` (row «before the new name is answered»).

Read from the code, no run: under `InstallClaimFs` (no-COI) `renameSync` runs `revokeIn(from)` —
removes the install claims under `from` — before `raw.renameSync` (install-claim-fs.ts:116-120);
with the link on `to`'s way that call then throws `ELINK`, the claims gone and nothing moved.

Repro: `fs-link-walk-race.fault.test.ts` (another writer on the real `MemoryFsSync` at one store
call). The user path: two programs of a project, one swapping a directory for a link (a package
manager re-linking `node_modules`) while the other creates or renames under it. Not reproduced
with two real programs.

## Question

What does Linux answer when the link is put on the way at each of these moments (a parity or
two-process probe), what answers it in rifty at what cost in store calls on the link-free path,
and is it the same change as the owner-side create in one step
(`runtime-js/fs-open-create-in-one-step.md`)?

---
area: runtime-js
status: draft
title: fs.rmSync of a tree a rifty layer refuses removes nothing, where Node removes the entries before the refusal
created: 2026-12-26
why: a program removing a tree that holds a read-only area sees the error with the whole tree left; Node leaves only what it could not remove
sources: [PR t3/fs-rm-recursive-one-call, packages/workbench/src/workers/rm-recursive-refusals.fault.test.ts]
code: [packages/runtime-js/src/builtins/fs-entry-ops.ts]
---

## Context

Main `2729c3fb5f`. `fs.rmSync(p, { recursive: true })` and `fs.rmdirSync(p, { recursive: true })` of a
plain path make one store call (`removed` → `syncMirror().rmSync(entry, { recursive: true })`). Every
rifty layer that refuses a subtree refuses it whole, before removing anything: the Workbench namespace
(a mount point or an ancestor of one: `EPERM`), a twin mount (`EROFS`), the no-COI read-only paths and
npm image (`EROFS`), the owner's install claim (`EPERM`). So the program gets the error with every entry
left. Read from the code: no test pins a `rmSync` row yet (the rows below are the async forms'). Node's `binding.rmSync` (libstdc++ `remove_all`) removes the entries it meets before the failing
one. The async forms walk as Node's `rimraf` does and match Node here: see the `MAIN` rows of
`rm-recursive-refusals.fault.test.ts`, e.g. `rm /home/project` → `EPERM|unlink|…/.rifty-install-stamp.json`
with `/scratch/app/a` gone.

No Node oracle has these layers. Open question: what Node does on a Linux analog (a read-only bind
mount inside the tree). Not probed. libstdc++ `remove_all` stops at the first failing entry and does not
restore the ones before it. Only rifty's read-only areas reach it.

Owner: manager npm epic (reported from the PR above).

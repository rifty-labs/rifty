---
area: shell
status: draft
title: Recursive cp writes through a destination child link without declaring its target to Workbench
created: 2026-12-16
why: "The package owner can miss a manifest write. Predicting extra targets can invalidate an untouched installation."
sources: [PR-855, PR-773, PR-772, PR-775, ADR-0276, packages/workbench/src/workers/workbench-project-vfs.test.ts, docs/public/compat/shell.md]
code: [packages/shell/src/commands/cp.ts, packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/project-terminal-namespace.ts, packages/workbench/src/workers/workbench-project-vfs.ts, packages/workbench/src/workers/owner-package-state.ts]
---

## Context

Workbench terminal, project mounted at `/home/project`. Seed `d/z="Z"`,
`e/note="old"`, `e/d/z -> ../note`. Run `cp -r d e`. On main the link remains,
`e/note="Z"`, but the owner sees only `copy(d, e/d)`. Related #772 probe
(e3cacf0eb) used `cp -r l*/ dest/` with `ld -> d`, `d/g="g"` and `dest/ld/g -> ../../f`. Only `dest/ld` declared, `f` changed. A destination under `node_modules` can
reach a project manifest outside the declared tree.

Original #773 regression (Shell f7d1301ef). In the Workbench project VFS test
harness also seed file `d/a="A"` and directory `e/d/a`. Publish the snapshot.
Run the same command via `createProjectTerminalNamespace`, recording batches
before forwarding to `h.vfs.mutationGuard`. Exit 1, `a` refused, `z` still
writes through the link. One publication from the initial revision with the
updated snapshot. Expected owner batch (paths relative to project root)
`[copy(d, e/d), write(e/note)]`. The write is missing.

## Guest-absolute targets

Main (6a85573c1), real Workbench terminal namespace, trusted project at
`/home/project`. Start each row fresh. Observe the claim as the guarded
mutation starts, before any bytes change.

- `src/a="new"`, `dest/src/a -> /home/project/package.json`. `cp -r src dest`
  exits 0, writes `"new"` to the manifest, enters trusted. Only `dest/src`
  declared as the destination.
- `input="new"`, `link -> /home/project/input`, `out -> /home/project/package.json`.
  Both `cp link out` and `cp -r link out` declare `copy(link, out)` and enter
  trusted. Only the first writes the manifest. The second replaces `out`.
- Even a direct write through `out` produces no transition. The owner wrapper
  reads the link in the guest layout, but discovery wraps it in another walk
  without that mapping. An alias of `/home/project/node_modules` also misses
  revocation. See `package-mutation-executor.test.ts` in #855.

## Evidence and open question

Manager's in-memory recursive-copy experiments on #775 (7e2a76643) and #773
(f7d1301ef), 2026-12-12. Partial link replacements can reach a third endpoint
beyond the initial and all-success paths. Independent guesses about repeated
visits to one link invented a manifest write. Separate guard batches let
another writer retarget the link during a wait. A successful policy flush
demoted an untouched installation, a failed flush rejected an allowed copy.
Rechecking inside apply was too late. A wrapper can also replace the callback.

How can the durable policy owner validate the live destination before changing
package state and keep that ordering through the write? Require one publication.
Admit predetermined external targets before sibling writes (different chains
can converge). Check conditional targets at the effect. On late denial publish
the applied prefix and stop writes and metadata updates. Ordinary filesystem
errors still allow GNU sibling continuation. Prove host and namespace support,
existing callers and both direct and glob cases before changing any contract.
No public guard change approved.

Owner: Workbench package admission and shell. Trigger: recursive copy into an
existing tree with a linked child. Compat ⚠️ `docs/public/compat/shell.md`.
Dedup: backlog, traps and declined ADRs searched for recursive copy, copy
intents and package admission. `shell/cp-mv-per-operand-plan` covers refused
operands, not external writes within an accepted operand.

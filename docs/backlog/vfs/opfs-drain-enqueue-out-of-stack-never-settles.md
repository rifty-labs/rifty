---
area: vfs
status: draft
title: A write that runs out of stack inside the OPFS drain's enqueue leaves an operation that never settles, and nothing is saved after it
created: 2026-12-29
why: silent loss for an SDK host: one swallowed `RangeError` in a deep call of its program and, until the storage is opened again, `flush()` does not resolve and later writes reach the live tree only
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md]
code: [packages/vfs/src/opfs-drain-scheduler.ts, packages/runtime-js/src/runtime-worker-boot.ts]
---

## Context

Found in the review of PR #2123 (its row "a creation out of stack by itself"), not touched there. No match in
`docs/backlog`, `docs/process/traps.md`, ADR §Declined concepts (`grep -rliE "settleOp|enqueue.*stack"`). Related, another
mechanism: `opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md`.

`OpfsDrainScheduler.enqueue` makes the operation's promises with `new Promise((resolve) => { settleOp = resolve; })`
(`settled`; the same in `resetReporting`). Out of stack at that call, the executor does not run: the constructor throws nothing, the
promise rejects unheard, `settleOp` stays undefined, and the operation is queued. When its batch ends, `settle` calls it:
`TypeError: op.settleOp is not a function`, inside a `then` nobody holds. `activeCount` is not brought down, so no batch starts again, and
the operations after it in the batch are not settled either.

Probe 2026-12-29, main `217fc4b7b5`, Node v24.16.0 `--experimental-transform-types`, `OpfsFsSync` + `OpfsReplicaStore` over an
in-memory directory: `writeFileSync('/x')` called from each depth near the end of the stack, its error caught, until an operation
without `settleOp` is queued; then a plain `/later` is written with the stack free.

| | |
|---|---|
| `writeFileSync('/x')` | throws `RangeError`; `/x` is readable |
| `flush()` | resolves, 0 failures |
| `fence()` | rejects with the `RangeError` (documented: never rejects) |
| `writeFileSync('/later')`, `flush()` | not settled in 1 500 ms, 2 operations pending |
| the storage opened again | `/`, `/x`; no `/later` |
| unhandled rejections | `Maximum call stack size exceeded`, `op.settleOp is not a function` |

The same on the branch of PR #2123. The depth is a few frames wide and moves with the engine's tiers. Chromium not measured.

**Reach**: an ordinary program in the SDK without isolation: a recursion catches the `RangeError`, and its later writes are not saved, with
no error to the program. By the code, not run there: the program is evaluated in the Worker that holds the store (`runtime-worker-boot.ts`
`handleEval` → `runtime-program.ts` `evaluate`), and its `fs.writeFileSync` (`builtins/fs.ts`) calls `syncMirror().writeFileSync` →
`LinkResolvingFsSync` (`links.ts`) → `OpfsFsSync.writeFileSync` → `enqueue`, all synchronous, on the program's own stack; the SDK's `storage`
is OPFS by default where the browser has it (`packages/rifty/README.md`). A guest of the isolated Workbench calls over RPC, from the owner's own
shallow stack.

## Question

What does a write out of stack owe: nothing applied and a throw, or applied and saved? Either way the queue must go on.

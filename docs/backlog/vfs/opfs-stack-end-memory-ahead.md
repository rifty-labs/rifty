---
area: vfs
status: draft
title: A sync fs call at the end of the stack still loses its change unreported before the OPFS hand-off, and still stops the per-file drain
created: 2026-12-31
why: a program that catches a `RangeError` from a deep sync fs call can go on with a change that `flush()` does not report and a reopen does not have, or with a `flush()` that never settles
sources: [ADR-0358, ADR-0643, ADR-0682]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-persist-ledger.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

What audit E07 leaves after PR #2218, which counts an op as offered before it asks the drain: a throw from there on
is a failure of the next `flush()`. No match in `docs/backlog`, `docs/process/traps.md`, ADR §Declined concepts
(`grep -rliE "end of the stack|out of stack|RangeError|memory ahead"`); related, other mechanisms:
`opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md` (index vs listing), open #2123's
`opfs-drain-enqueue-out-of-stack-never-settles.md` (item 1 here).

Counts: Node v24.16.0, one call at each of 61 heights × 17 one-slot steps (1 037 trials) above the end of the stack,
a fresh mount each, `main` `2140baaddc` → #2218.

1. **The drain stops: per-file `flush()` never settles.** `enqueue` stores into `pending` before the calls that can
   throw. Five runs each: `writeFileSync` 31 → 26–32 trials, `mkdirSync` 32 → 29, `rmSync` 32 → 32, `renameSync`
   33 → 32; two
   `writeFileSync`, each caught, on warm code 33 → 32, all thrown in `collectDependencies`. To see it: in
   `opfs-stack-end.fault.test.ts`, make the per-file rows fail where they return on `'hang'`. The scheduler's own
   PR takes it: branch `t3/fix-e07-scheduler`.
2. **A throw before the offer is not counted.** Every mutation of `OpfsFsSync` changes memory first (`content`,
   `index`, `times`, `attachChild`/`detachChild`), then offers the op. Unreported, first calls of a process:
   replica `rmSync` 112 → 59, `chmodSync` 36 → 21; per-file `rmSync` 80 → 50, `writeFileSync` 76 → 1. After 300
   calls: replica `mkdirSync` 87 → 4, the other calls 0. Where, by call: the table below.
3. **A barrier called at the end of the stack.** A replica batch it admits there can be refused with no room to
   record that: unreported after `flush()` 198 → 68 of 1 173 trials, after `fence()` 222–233 → 68.
4. **Per-file: several lost ops in a row are one failure at `/`** (which ones is not known). It answers for every
   path and nothing ends it before a reopen. The replica's next batch writes the whole tree and ends it.

Probe 2026-12-31, Node v24.16.0, vitest `--project unit`, main `14f2e6d2cf`, interpreted code (each function
compiled at the bottom of the stack first), `OpfsFsSync` replica over a stub store; each call once at every
distance from the end of the stack (80 frames × 17 one-slot steps = 1 360 trials), top frame of the `RangeError`
(output: `reference/opfs-stack-end-memory-ahead-probe.txt`; "seq=1": the drain never saw the op):

| call | trials thrown past the hand-off's reach | where |
|---|---|---|
| `writeFileSync('/x')` | 27 + ~12, all after `content.set` | `stampContent` (`VFS_P.DateNow`), `fileEntry` / `createStatMetadata` |
| `renameSync` | ~24 | `detachChild` → `unlinkChild` / `uncountChild` |
| `rmSync` | ~55 | `detachChild`, `unlinkChild`, `removeSubtree` |

Inside `detachChild`/`removeSubtree` a throw may also come before their first store; which ones are after it is
not split here.

## Question

How does a mutation make its memory change and its offer one step (2), and who records a batch refused before it
could start (3)? For 2, none decided: count the op as offered before the first memory store of every mutation; one
wrapper frame around each mutation's whole body. Both touch every mutation in `opfs-sync.ts` (open #2123 edits the
same file). For 3: the drain's failure-settle, at the bottom of the stack, could tell the ledger.

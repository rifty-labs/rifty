---
area: vfs
status: draft
title: An OpfsFsSync mutation that runs out of stack after its memory change leaves memory ahead of the disk with flush() answering 0 failures
created: 2026-12-31
why: silent loss for a program that catches a `RangeError` from a deep sync fs call — the change is readable in this session, `flush()` reports no failure, and a reopen does not have it
sources: [ADR-0358, ADR-0643]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-persist-ledger.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

Second half of audit E07. The first (PR #2218) keeps the drain going: a throw inside `OpfsDrainScheduler` leaves
the op queued whole or not at all, and `flush()`/`fence()` settle. What it leaves:

Every mutation of `OpfsFsSync` changes memory first (`content`, `index`, `times`, `attachChild`/`detachChild`),
then hands the op to the drain. A `RangeError` after the first memory store loses the op, and nothing records it:

1. **Inside the drain's `enqueue`, before the op is queued.** Chromium 148, native OPFS in a Worker, replica layout,
   `writeFileSync` at every distance from the end of the stack, `main` 2026-12-31: 115 of 132 throws there are
   missing after a reopen, `flush()` answers 0. A batch or task whose own call runs out of stack before its `catch`
   is refused and not recorded either.
2. **Before the hand-off**, in the mutation itself (counts below).

Next PR: branch `t3/fix-e07b-handoff-memory-ahead` closes 1 (an op is counted as offered before the drain is asked,
against what the drain queued; a refused batch is recorded at its settle). Its open review findings go with it.
No match in `docs/backlog`, `docs/process/traps.md`, ADR §Declined concepts
(`grep -rliE "end of the stack|out of stack|RangeError|memory ahead"`); related, other mechanisms:
`opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md` (index vs listing), open #2123's
`opfs-drain-enqueue-out-of-stack-never-settles.md` (the drain that stops, closed by #2218).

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

How does a mutation make its memory change and its drain hand-off one step, so that no `RangeError` position
leaves memory ahead of the disk unrecorded? For 2, none decided: count the op as offered before the first memory
store of every mutation; one wrapper frame around each mutation's whole body (its own prologue precedes all memory
stores). Both touch every mutation in `opfs-sync.ts` (open #2123 edits the same file).

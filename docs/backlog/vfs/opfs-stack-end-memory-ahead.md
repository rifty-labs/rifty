---
area: vfs
status: draft
title: An OpfsFsSync mutation that runs out of stack after its memory change and before its drain hand-off leaves memory ahead of the disk with flush() answering 0 failures
created: 2026-12-31
why: silent loss for a program that catches a `RangeError` from a deep sync fs call — the change is readable in this session, `flush()` reports no failure, and a reopen does not have it
sources: [ADR-0358, ADR-0643]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-persist-ledger.ts]
---

## Context

Residual of E07 (PR `t3/fix-e07-drain-enqueue-stack-overflow`). That PR makes a throw anywhere inside
`OpfsDrainScheduler` leave the op queued whole or not at all, and makes `enqueuePending` (now the one hand-off of
every op to the drain) count an op as offered before it asks the drain: offered more than queued = lost ops, found at
the ledger's next read, so `flush()` reports them and the next replica batch writes them from memory. Its fault test
`opfs-stack-end.fault.test.ts` judges the throws once an op was offered. No match in `docs/backlog`,
`docs/process/traps.md`, ADR §Declined
concepts (`grep -rliE "end of the stack|out of stack|RangeError|memory ahead"`); related, other mechanisms:
`opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md` (index vs listing), open #2123's
`opfs-drain-enqueue-out-of-stack-never-settles.md` (the E07 defect itself, closed by that PR).

Every mutation of `OpfsFsSync` changes memory first (`content`, `index`, `times`, `attachChild`/`detachChild`),
then calls `enqueuePending`. A `RangeError` between the two — in a call after the first memory store, or at
the prologue of `enqueuePending` itself — is never counted.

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

Per-file layout (`installOpfsFs` default, `boot.ts` without `storage`): even a lost op that is reported stays a
failure until a later op heals its path - no memory image is rewritten. Two or more lost in a row: which ones is not
known, the failure is `/` and answers for every path; the replica's next batch writes the whole tree and ends it,
per-file nothing does before a reopen.

Reported, not healed: a `flush()` called at the end of the stack may start a batch whose capture runs out of it
(60 of 1 156 trials, Node v24.16.0). The batch is refused as one a full disk refuses: `flush()` answers the failure
until a write of the path, a retry or a complete image; a later batch carries it only if a sync request covered it.

## Question

How does a mutation make its memory change and its drain hand-off one step, so that no `RangeError` position
leaves memory ahead of the disk unrecorded? Known options, none decided: register the op (or count it offered) before the first memory store of every mutation; one wrapper frame around each
mutation's whole body that records on any throw (its own prologue precedes all memory stores). Both touch every
mutation in `opfs-sync.ts` (open #2123 edits the same file). In Chromium the drain-side throws are reached
(`tests/browser-unit/opfs-stack-end.spec.ts`); its sweep meets the ones above too (`stampContent`), not counted
there: the counts above are Node's interpreted tier.

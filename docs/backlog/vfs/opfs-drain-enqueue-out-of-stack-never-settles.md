---
area: vfs
status: draft
title: A sync fs call near the end of the stack may lose its change silently, or stop the OPFS drain, even if it returns
created: 2026-12-29
why: silent loss for an SDK host: one sync fs call deep in its program, its `RangeError` swallowed or none thrown, and a change is in memory and not on the disk while `flush()` says 0 failures, or nothing after it is saved until the storage is opened again
sources: [docs/adr/vfs/0358-bounded-per-path-parallel-opfs-write-through-drain-with-ancestor-fencing-and-stamp-barrier.md, docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md]
code: [packages/vfs/src/opfs-drain-scheduler.ts, packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-persist-ledger.ts, packages/runtime-js/src/runtime-worker-boot.ts]
---

## Context

Audit E07, and the review of PR #2123 on its own: one record of both. Related, another mechanism:
`opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md`, `opfs-sync-rm-root-leaves-listed-orphans.md`.

A sync fs call of `OpfsFsSync` changes memory, then hands an op to `OpfsDrainScheduler.enqueue`. Any call in between or inside may be the
one that does not fit.

Commands run from the repository root, Node v24.16.0, on this checkout or on `TREE=<another>`; `$S` =
`node --no-warnings --experimental-transform-types docs/backlog/vfs/reference/opfs-stack-end`. Full output, 2027-01-01:
`reference/opfs-stack-end/measured-2027-01-01.txt`. The disk is a stub. Counts move with the size of a frame, the tier of the code and the load
of the machine: a run may fall a few per cent outside a range here. Compare two trees by the same script only.

### On `main`

**The drain stops** (`$S/drain-stops.mjs`; `main` `2d2a9d4be3` and `30df356868`, the same). `enqueue` makes the promises of an op with
`new Promise((resolve) => { settleOp = resolve; })` (`settled`; the same in `resetReporting`). Out of stack there, the executor does not run: the
constructor throws nothing, the promise rejects unheard, `settleOp` stays undefined, and the op is queued. When its batch ends, `settle` calls
it: `op.settleOp is not a function`, inside a `then` nobody holds. `activeCount` is not brought down, so no batch starts again, and the
ops after it in the batch are not settled either.

The replica, `writeFileSync('/x')` the first call of the process on it, 410 frames above the end of the stack (`drain-stops.mjs 410`):

| | |
|---|---|
| `writeFileSync('/x')` | **returns**; `/x` is readable |
| `flush()` | resolves, 0 failures |
| `fence()` | rejects with a `RangeError` (documented: never rejects) |
| `writeFileSync('/later')`, `flush()` | not settled in 1 500 ms, 2 ops pending |
| the storage opened again | `/`, `/x`; no `/later` |
| unhandled rejection | `op.settleOp is not a function` |

At 409 frames the same, but the call throws `RangeError`; at 408 and 411 no such op. A program that goes on after each error, one frame more each
time, meets it at 532 (`drain-stops.mjs`): its call throws, and a second rejection is unhandled, `Maximum call stack size exceeded`.

**One call near the end of the stack**, 1 037 trials a case: 61 heights × 17 one-slot steps, a fresh store each. Trials, not distances: in optimised
code a frame is shorter than 17 slots, and steps of two heights meet. Seven calls per-file and ten on the replica, each run once and 200
times at the bottom before; the trials warm the code further (`$S/stands.mjs ordinary | stuck-files | stuck-replica`). Silent: in
memory, not on the disk, named by no failure of `flush()`. Waits: `flush()` does not answer. Ordinary: five runs, the others three.

| state of the drain | | `main` `30df356868` | `main` `2d2a9d4be3` (after #2123) |
|---|---|---|---|
| ordinary: idle, the realm's clock; 34 cases | silent | 2 250–2 270 | 1 622–1 645 |
| | of them before the drain was asked | 230–235 | 148–155 |
| | of them the call returned | 65–66 | 58–59 |
| | waits | 720–729 | 619–643 |
| stuck-files: all sixteen lanes past the report bound; 14 cases | waits while the disk is stuck | 1 037–1 109 | 986–990 |
| | waits once it has answered | 420–448 | 387 |
| | silent once it has answered | 801–850 | 457–476 |
| stuck-replica: the batch in flight past the bound; 20 cases | waits while the disk is stuck | 225–228 | 253–258 |
| | waits once it has answered | 0 | 0 |
| | silent once it has answered | 1 103–1 140 | 850–868 |

**`rmSync('/', { recursive: true })`** of six files (`$S/rm-root.mjs`): memory drops all, then one op is offered for each. Of the calls that
threw, silent at once: on `30df356868` per-file 87 of 364, replica 45 of 254; on `2d2a9d4be3` per-file 40 of 361; replica 0 of 254 or 271 in each
of 15 runs, 13 of 250 in some runs of this record's check.

**Chromium**, native OPFS in a Worker, one `writeFileSync` at each step of such a sweep, sources of `30df356868`, one run: replica 111 silent of 128 that threw in
the drain; per-file 106 silent, 64 stopped drains, 4 unhandled rejections, of 699. Command, on the branch of the attempt with `main`'s
`packages/vfs/src/opfs-*.ts` put back: `npx playwright test --config playwright.browser-unit.config.ts tests/browser-unit/opfs-stack-end.spec.ts`.

**Reach**: an ordinary program in the SDK without isolation: a recursion catches the `RangeError` and goes on. By the code, not run there: the
program is evaluated in the Worker that holds the store (`runtime-worker-boot.ts` `handleEval` → `runtime-program.ts` `evaluate`), and its
`fs.writeFileSync` goes `syncMirror().writeFileSync` → `LinkResolvingFsSync` → `OpfsFsSync.writeFileSync` → `enqueue`, all on the program's
own stack; the SDK's `storage` is OPFS by default where the browser has it (`packages/rifty/README.md`). A guest of the isolated Workbench
calls over RPC, from the owner's own shallow stack.

### An attempt, kept aside

Branch `t3/e07-narrow-kept-aside`, on `main` `30df356868` and not merged with it since: its head `776c3aa9c2` is `c5d1486f02` (PR #2275 as last
read) and one more variant. An op is counted as offered before the drain is asked and as queued after it; the difference is a failure of the next
`flush()`, and the replica's next batch writes it. By the same stands, as many runs:

| | `main` `30df356868` | attempt `c5d1486f02` |
|---|---|---|
| ordinary: silent / before the drain was asked / returned / waits | 2 250–2 270 / 230–235 / 65–66 / 720–729 | 228–230 / 228–230 / 0 / 165–168 |
| stuck-files: waits while stuck / once answered / silent | 1 037–1 109 / 420–448 / 801–850 | 603–606 / 0 / 65 |
| stuck-replica: waits while stuck / once answered / silent | 225–228 / 0 / 1 103–1 140 | **519–520** / 0 / 107–108 |
| `drain-stops.mjs`, and at 409 and 410 frames | the drain stops | no such op |

Kept aside for what its readings found, one head after another:

| Found | Where | Measured |
|---|---|---|
| the waiter of a blocked op heard before its failure was recorded: `flush()` says 0 failures for a write not saved | `reportBlocked` | `$S/released-by-another-call.mjs`: `main` 0 of 748, `aacc93c0b1` 28; `c5d1486f02` 0, the order of `main` put back |
| the record of a failure takes more stack than on `main`: with the disk stuck, more calls throw there and `flush()` waits | `PersistLedger.#record`, from `reportBlocked` | stuck-replica: 225–228 → 519–520, more than `main` in 14 cases of 20 |
| a handler on the promise of every op: the program's own `Promise.prototype.then` runs inside each write; one that writes a file recurses | `resetReporting` | `$S/patched-then.mjs`: `main` 0 calls on the replica, 2 per-file; `c5d1486f02` 738 and a `RangeError`; `776c3aa9c2` as `main` |
| the ordinary path calls built-ins a program can replace otherwise than `main` | `settle`, `recordFailed`, `recordBatch`; `addBelow`, `topmost` | `BASE=<main> TREE=<attempt> $S/built-ins.mjs files \| replica 200`, below |
| `rmSync('/')`: the ops after the one that threw are offered to nobody, and not named | `OpfsFsSync.rmSync` | `$S/rm-root.mjs`, replica: 58 of 267 named in part, and silent after the next write |

`built-ins.mjs`, 200 random programs without a stack end, `30df356868` → `776c3aa9c2`. What the programs see is the same in all 200; `Promise` and
`queueMicrotask` do not differ; `main` against itself: no difference. Every other count that differs:

| | per-file | replica |
|---|---|---|
| in a call of the store | none | `Map.get` 46 975 → 47 500, `Set` iterator 3 750 → 4 483, `Set.add` 11 634 → 11 682, `Array` iterator 26 103 → 26 989, `Array.push` 9 155 → 9 203; fewer: `Array.at` 617 → 0 |
| in the drain's own turns | `WeakSet.has` 0 → 1 358, `WeakSet.add` 0 → 679, `Array.map` 1 022 → 1 701, `Array` iterator 8 904 → 10 754, `Array.at` 0 → 142 | `WeakSet.has` 0 → 496, `WeakSet.add` 0 → 248, `Math.max` 1 164 → 1 647, `Map.get` 21 015 → 21 187, `Set` iterator 6 892 → 7 345, `Set.add` 7 560 → 7 576, `Array` iterator 26 897 → 27 181, `Array.map` 7 866 → 8 114, `Array.push` 17 584 → 17 600, `Array.at` 409 → 496 |

With a disk that refuses nothing (`HEALTHY=1`): per-file none; replica more of `Map.get`, `Set.add`, `Array.push` and the two iterators, no `Array.at`
at all.

A second one, the whole scheduler rewritten so that near the end of the stack it starts nothing in the call, is the branch
`t3/fix-e07-full-scheduler` (`2f72aa4edc`), not merged; whether it ever is, is the user's decision.

### One line tried: losses that the stop hid come out (PR #2313, closed)

Branch `t3/e07-oneline-kept-aside` (`b1b9b12a6a`): in `settle`, `op.settleOp?.(…)`. The op without its executor ends, the next batch starts. Not merged: a
session that goes on meets two older faults of the end of the stack, both below (seeds 102; 350, 648 and 782) and both on `main` without such an op too. In the
programs below `main` had stopped. The 10 programs with a named failure are not explained here.

`BASE=<main> TREE=<attempt> node --no-warnings --experimental-transform-types docs/backlog/vfs/reference/opfs-stack-end/stall-masks-damage.mjs 1 900`: random programs on
the replica, cold code; output in `measured-2027-01-01-damage.txt`. Of 900 pairs 419 have such an op; the other 481 are the same on both. Control: the same
program without the calls that made the op.

| of the 419, worse on the disk of the attempt | programs | control |
|---|---|---|
| a file that `main` has saved is not there: seed 102, `flush()` at 0 failures | 1 | the same on both, both lose it |
| a file is there, not as in memory; on the disk of `main` it is, by bytes of the image that no batch of `main` wrote: seed 350, `flush()` at 0 failures | 1 | the same on both, not as in memory |
| a path that a call removed or renamed away, and returned, is still there; `main` has it not: 2 (648 and 782) with `flush()` at 0 failures, 10 named | 12 | the same on both; 11 keep it so; 315 does not, its `flush()` does not answer on either |

**The tree in memory torn.** Seed 102 (`… stall-masks-damage.mjs 102 1`; one side: `TREE=<checkout> node --predictable --no-warnings --experimental-transform-types … stall-masks-damage.mjs one 102`):

1. `writeFileSync('/b/p2')`, 39 frames above the end, throws in `OpfsFsSync.add` between `index.set` and `attachChild`: `stat` has the file, `readdir('/b')` does not.
2. The same write, 59 frames, throws in `enqueue` with the op queued: a batch saves `/b/p2`. The entry is there already, so nothing attaches it.
3. With the stack free `renameSync('/c', '/b')` returns: `/b` lists nothing, so it passes for empty. On the disk its subtree is deleted.

The attempt: `/b/p2` in memory, not on the disk, `flush()` says 0 failures; nine entries are on the disk. `main` had stopped before 3: `/b/p2` is on the disk,
three entries in all, and `flush()` does not answer. Without the two calls that made such ops both lose `/b/p2`.

**A batch that a barrier starts near the end of the stack.** Seeds 350, 648 and 782: `fence()` or `flush()` starts the batch itself; it throws a `RangeError`, the
line that records its failure (`recordBatch`, `opfs-sync.ts:698`) another, and `flush()` says 0 failures. In 782 the tree in memory is whole after each call; in 350 and 648 only `/p9`, none of the
paths found, is torn. `BASE=<main> TREE=<attempt> … stall-masks-damage.mjs why`, of 782:

```
seed 782, the attempt: torn after some call: none
  batch started in call 28, fence, 533 frames: 6 ops, capture RangeError, rejects with RangeError, at OpfsFsSync.persistReplicaBatch (opfs-sync.ts:698:65), ops named by a failure: 0
  batch started in call 48, flush, 71 frames: 10 ops, capture RangeError, rejects with RangeError, at OpfsFsSync.persistReplicaBatch (opfs-sync.ts:698:65), ops named by a failure: 0
  whole program: flush() clean, ops without executor 1, /c NOT as in memory, /b/f3 NOT as in memory
  without calls 28,48: flush() clean, ops without executor 1, /c as in memory, /b/f3 as in memory
```

There `rmSync` of `/b` and of `/c`, recursive, returns; `/b/f3` and `/c` stay on the disk of the attempt and come back when it is opened again.

The numbers of the attempt itself: sessions whose `flush()` never answers again, of 720 random programs with sync calls only 96 → 0, of 720 with a `flush()`,
`fence()` or the end of a `hold()` near the end too 150 → 26; two runs, the same; one run on another machine 97 → 0 and 150 → 28. Its branch and the text of #2313
say 89 / 158 → 0 / 24–25, and the text calls seed 2028 noise: taken by a stand that waited by its manual clock only, while the store tries a refused write again by the
host's. Mended in `b1b9b12a6a`; take these.

So: `settleOp?.` does not come back before both are closed: the tree of `OpfsFsSync` torn by a caught `RangeError`, and the batch lost that a barrier starts near the
end of the stack. The item of both: `opfs-sync-call-out-of-stack-tears-the-tree.md`.

### Measures for the next attempt

Each on both layouts and in all three states of the drain, before the first review:

1. The record of a failure comes before the answer to whoever waits. `released-by-another-call.mjs`: 0.
2. On the way to that record no more frames than on `main`. `stands.mjs stuck-files`, `stuck-replica`: in no case more waits than on `main`.
3. On the ordinary path no more calls of built-ins a program can replace than on `main`. `built-ins.mjs`: no line; `patched-then.mjs`: as `main`.
4. No silent count above `main` in any case. `stands.mjs`, all three states; `rm-root.mjs`; `drain-stops.mjs`: no such op.
5. Programs of more than one generator: `stall-masks-damage.mjs` (the replica only) beside `stands.mjs`. `0 content on the disk of main, not saved by head`
   of 1 440 programs of the stand of #2313, on both machines; `2 KIND lost` of the 900 of the other, seeds 102 and 350.

### Not measured

- The states of the stuck disk in Chromium: the stands are Node's, on a stub.
- Why the build matters. In vitest the replica of the attempt waits less than `main`, not more: `rmSync` of a file, after 100 / 200 / 400 calls, `main`
  `30df356868` 103 / 104 / 104, `c5d1486f02` 13–15 / 13 / 17 of 1 037 (`opfs-stack-end-stuck-disk-declared.test.ts` on the branch of the attempt).
- A batch in flight past its bound with an armed gather timer or a waiting `fence`.

## Question

What does a change out of stack owe: nothing applied and a throw, or applied and saved? Either way the queue must go on.

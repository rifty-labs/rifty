---
area: vfs
status: draft
title: A sync fs call near the end of the stack may lose its change silently, even if it returns; a flush there, or per-file the call, may stop the OPFS drain
created: 2026-12-29
why: silent loss for an SDK host: one sync fs call deep in its program, its `RangeError` swallowed or none thrown, and a change is in memory and not on the disk while `flush()` says 0 failures; per-file, after sixteen such calls nothing after them is saved until the storage is opened again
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

**The drain stops**, up to `c0e637055e` (by a write: fixed by PR #2313, next section) (`$S/drain-stops.mjs`; `main` `2d2a9d4be3`, `30df356868` and `c0e637055e`, the same). `enqueue` makes the promises of an op with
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

### The stop by a write near the end is gone on the replica; by a `flush()`, `fence()` or end of a `hold()` there it is left (PR #2313)

`settle`: `op.settleOp?.(…)`. The replica's op without its executor ends: its batch is let go, the ops after it are settled, the next batch
starts. Its `settled` stays rejected with the `RangeError`, as on `main`: whoever waits for it hears that (`fence()`, `persistMutation`, and
`closeAll()`, whose writer's guard then stays held) until the op ends; on `main` it never does. Per-file such an op does not get as far as
`settle`, on `main` nor with it: it stays queued, holds no lane, is not on the disk (`$S/untested.mjs files`: 2 of 2 positions, both trees). Rows:
`packages/vfs/src/opfs-drain-stack-end.fault.test.ts`, `packages/vfs/src/opfs-drain-stack-end-programs.fault.test.ts` (random programs, and the
three of "A call that returned" below), `tests/browser-unit/opfs-stack-end-session.spec.ts` (native OPFS in a Chromium Worker): red on `c0e637055e`, green with it.

**What of a program is on the disk** (`BASE=<main> TREE=<with it> node --no-warnings docs/backlog/vfs/reference/opfs-stack-end/disk-programs.mjs`; the
replica, cold code, 360 random programs near the end of the stack × 4: an empty disk or one with an image, sync calls only or `flush()`, `fence()`
and the end of a `hold()` there too; 1 440 pairs, 224 with an op without its executor; three runs, and three of `main` against itself). A session
that stopped goes on in most; what a call near the end loses is still lost, and `flush()` does not say so, where on `main` the last `flush()` did
not answer.

| | `main` `c0e637055e` | with it |
|---|---|---|
| content that this side has saved and the other not, of 1 440, each of three runs | **0** | 222–223 |
| the same, `main` against itself | 1, 1, 0 | - |
| the 1 216 without such an op: calls, reports, disk | - | the same but seed 2028, in two runs of three |
| `flush()` never answers again, sync calls only / with `flush()`, `fence()`, `hold()` there, of 720 each | 89 / 158 | **0** / 24–25 |
| `flush()` says 0 failures, a change is lost, of 1 440 | 187 | 247 |
| of those: only changes of calls that threw / a change the drain had taken, its batch led by a `flush()`, `fence()`, `hold()` near the end | 164 / 23 | 206 / 41 |
| `flush()` names a failure and not another change lost | 22 | 37 |
| of those, by the same two causes | 18 / 4 | 30 / 7 |

Of the 247 and the 37 with it, the same program on `main`: silent of the same changes 187 and 22, its session stopped 60 and 15, named or saved one of
them 0. No content on the disk of `main` is missing with it in any of them.

Seed 2028 (no such op) differs between two runs of one tree: in most its last `flush()` does not answer, on both; `main` was seen to answer in some.
It is the one pair that differs, `main` against itself too. Seed 4130: a removed file is off the disk of `main` and on the disk with it. It never
was on that of `main`, whose session stopped after the first batch; with it the file was saved, then the disk refused its removal, and `flush()` names it.

The batch that a `flush()` near the end leads (`$S/flush-near-end.mjs <window|plain>`, two writes, then `flush()` at every third height of 699):
neither its capture nor the record of its failure fits, so `flush()` says 0 failures and both writes are off the disk until the next batch. Heights
529, 532, 535, 538, the same four on `main` with two plain writes and with an op without its executor here; on `main` with such an op no
`flush()` answers. At 526 the drain stops, on both, with such an op or not.

`main` `c0e637055e` → with it, the same scripts, three runs each, the two sides one after the other in a run. `$S/session.mjs`: after the call,
with the stack free, `/later1`, `flush`, `/later2`, `flush`; dead: neither on the disk (`bash <ref>/all.sh <out> <tree>…`, then `python3 <ref>/sum.py <out>`; `<ref>` = `reference/opfs-stack-end`).
`$S/untested.mjs <mode>`, `$S/untested2.mjs <mode>`: what the probe of `dd8ead2997` did not measure; their heads say what each does; one run
each (`hold` ten). Sums: `reference/opfs-stack-end/measured-2027-01-01-settle.txt`.

| | `main` `c0e637055e` | with it |
|---|---|---|
| session dead, replica, first call on cold code, returned / threw, of 1 398 | 2 / 4 | **0 / 0** |
| session dead, code that ran, 34 cases, both layouts | 0, 0, 1 | 0 |
| per-file, `flush()` never answers again, later writes saved: cold / code that ran | 1 / 587–598 | 1 / 581–598 |
| the call's own change lost silently: per-file / replica, code that ran | 596–615 / 834–842 | 592–630 / 832–859 |
| `stands.mjs ordinary`: silent / before the drain was asked / returned / waits | 1 641–1 661 / 147–151 / 62 / 550–569 | 1 641–1 662 / 147–148 / 62 / 548–570 |
| `stuck-files`: waits while stuck / silent after | 831–896 / 472–524 | 897–900 / 463–471 |
| `stuck-replica`: waits while stuck / silent after | 227–232 / 814–860 | 227–231 / 860 |
| cases with more than `main` in all three runs, any count of `stands.mjs`, of 34 / 14 / 20 | - | 0 |
| `released-by-another-call.mjs`, of 748 | 0 | 0 |
| `rm-root.mjs` silent at once: per-file / replica | 40–41 / 0 | 40 / 0 |
| `patched-then.mjs`, per-file / replica | 2 / 0 | 2 / 0 |
| `built-ins.mjs`, 400 programs a layout: same logs / other counts | - | 400 / none (and `main` against itself) |
| `drain-stops.mjs`, 532 frames: `/later` after `flush()` | not settled in 1 500 ms, not on the disk | saved, 0 pending |
| window op (`settleOp` absent) in a batch the disk refuses (`untested.mjs refused`) | the drain stops | ends; the next `flush()` names 1 failure; the next write saves it and `/later` |
| in a batch past its report bound, then let go (`timedout`) | `/later` not saved | saved |
| made by `persistMutation` (`persist`) | rejects `RangeError`; the drain stops | rejects `RangeError`; saved, `/later` too |
| two in one batch (`two`) | the drain stops | both end, all saved |
| `resetReporting` without its executor, `settleOp` there (`reporting`), 1 position | `flush()` 0 failures, `fence()` resolves, all saved | the same |
| `closeAll()` at once after a window op (`close`) | the writer's guard held | the same |
| the end of a `hold()` out of stack, cold, 699 heights (`hold`): the held write not saved 150 ms later, no other call / not after a write and `flush()` | 546 / 2 (6 runs); 546 / 2–3 (3 more) | 546 / 2, 547 in 2 of 10 runs beside the other stands (a 150 ms wait of the host's clock); 546 / 2–3 in 10 of 10 more, one at a time |
| the replica's gather timer armed out of stack, 1 037 trials (`untested2.mjs gather`): queued and not admitted when due / the call's own change lost | 0 / 43 | 0 / 43 |
| per-file, one store, calls out of stack until sixteen leave a lane held (`untested2.mjs lanes`) | 431 calls; then `/later` not saved, `flush()` no answer in 200 ms | the same |

Left, as on `main`: the call's own change may be lost silently; `fence()` over such an op rejects with a `RangeError`; `flush()` may answer before
the disk; a `flush()`, `fence()` or end of a `hold()` itself near the end may stop the replica's drain (24–25 of the 720 programs above), or lose its
batch silently (next section); per-file, a call that leaves its lane held (`flush()` waits) — after sixteen, nothing is saved until the storage is
opened again.

### A call that returned, its change off the disk, and `flush()` does not say so

The program's own `flush()`, `fence()` or end of a `hold()` near the end of the stack leads the batch: neither the capture nor the record of the
failure fits. The calls in that batch had returned; the program may hear no error at all. By the same command (the lines "a call returned"), of the
720 programs with such calls, the same in three runs; of the 720 without them none:

| | `main` `c0e637055e` | PR #2313 |
|---|---|---|
| no op without its executor | 25 | 25 |
| with one | 0: its session had stopped | 16 |

Three of the 16 (`TREE=<checkout> node --predictable --no-warnings --experimental-transform-types <ref>/disk-programs.mjs <seed> barriers empty`), rows with the
divergence marked, not expected, in `opfs-drain-stack-end-programs.fault.test.ts`:

| seed | the call, frames above the end | after it |
|---|---|---|
| 3005 | `chmod` of `/p1`, 570 | four of `flush()`, `fence()` at 29–413, all returned; `flush()` names six others, not `/p1` |
| 4067 | `rename` of `/p8` to `/r43`, 535: itself the op without its executor | `flush()` at 538 returned; neither path is named |
| 4003 | `write` of `/p10`, 535 | end of a `hold()` at 538, `fence()` at 541 returned; `flush()` says 0 failures |

An idea for its design, not tried: mark the op in flight before the call, while there is stack; a `flush()` that finds the count not zero names what
was not confirmed.

### An attempt, kept aside

Branch `t3/e07-narrow-kept-aside`, on `main` `30df356868` and not merged with it since: its commit `776c3aa9c2` is `c5d1486f02` (PR #2275 as last
read) and one more variant; the branch's head is now `dd8ead2997`, the probe of the one line above (`probe-r7/`). An op is counted as offered before the drain is asked and as queued after it; the difference is a failure of the next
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

### Measures for the next attempt

Each on both layouts and in all three states of the drain, before the first review:

1. The record of a failure comes before the answer to whoever waits. `released-by-another-call.mjs`: 0.
2. On the way to that record no more frames than on `main`. `stands.mjs stuck-files`, `stuck-replica`: in no case more waits than on `main`.
3. On the ordinary path no more calls of built-ins a program can replace than on `main`. `built-ins.mjs`: no line; `patched-then.mjs`: as `main`.
4. No silent count above `main` in any case. `stands.mjs`, all three states; `rm-root.mjs`; `drain-stops.mjs`: no such op.

### Not measured

- The states of the stuck disk in Chromium: the stands are Node's, on a stub.
- Why the build matters. In vitest the replica of the attempt waits less than `main`, not more: `rmSync` of a file, after 100 / 200 / 400 calls, `main`
  `30df356868` 103 / 104 / 104, `c5d1486f02` 13–15 / 13 / 17 of 1 037 (`opfs-stack-end-stuck-disk-declared.test.ts` on the branch of the attempt).
- A batch in flight past its bound with an armed gather timer or a waiting `fence`.

## Question

What does a change out of stack owe: nothing applied and a throw, or applied and saved? Either way the queue must go on.

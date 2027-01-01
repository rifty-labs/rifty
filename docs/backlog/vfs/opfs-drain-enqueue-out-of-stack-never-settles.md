---
area: vfs
status: draft
title: A program that goes on writing after a `RangeError` at the end of its stack may lose a change silently, or stop the OPFS drain
created: 2026-12-29
why: silent loss for an SDK host: one swallowed `RangeError` in a deep sync fs call, and a change is in memory and not on the disk while `flush()` says 0 failures, or nothing after it is saved until the storage is opened again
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
`reference/opfs-stack-end/measured-2027-01-01.txt`. The disk is a stub. A count moves by some with the size of a frame and the tier of
the code: compare two trees by the same script only.

### On `main`

**The drain stops** (`$S/drain-stops.mjs`, `main` `2d2a9d4be3` and `30df356868`, the same). The replica, its code not run yet, a
`writeFileSync('/x')` at 532 frames above the end of the stack: the executor of the op's promise does not run, `settleOp` stays undefined, the
op is queued all the same.

| | |
|---|---|
| `writeFileSync('/x')` | throws `RangeError`; `/x` is readable |
| `flush()` | resolves, 0 failures |
| `fence()` | rejects with the `RangeError` (documented: never rejects) |
| `writeFileSync('/later')`, `flush()` | not settled in 1 500 ms |
| the storage opened again | `/`, `/x`; no `/later` |
| unhandled rejections | `Maximum call stack size exceeded`, `op.settleOp is not a function` |

**One call at each of 1 037 distances from the end of the stack**, a fresh store each: seven calls per-file and ten on the replica, first
calls of a process and after 200 (`$S/stands.mjs ordinary | stuck-files | stuck-replica`). Silent: in memory, not on the disk, named by no
failure of `flush()`. Waits: `flush()` does not answer. Three runs each; ordinary: one on `30df356868`, four on `2d2a9d4be3`.

| state of the drain | | `main` `30df356868` | `main` `2d2a9d4be3` (after #2123) |
|---|---|---|---|
| ordinary: idle, the realm's clock; 34 cases | silent | 2 319 | 1 668–1 673 |
| | of them before the drain was asked | 234 | 148–155 |
| | waits | 666 | 580–586 |
| stuck-files: all sixteen lanes past the report bound; 14 cases | waits while the disk is stuck | 1 037–1 109 | 952–992 |
| | waits once it has answered | 421–448 | 387 |
| | silent once it has answered | 800–850 | 457–477 |
| stuck-replica: the batch in flight past the bound; 20 cases | waits while the disk is stuck | 229–230 | 250–258 |
| | waits once it has answered | 0 | 0 |
| | silent once it has answered | 1 103–1 139 | 844–845 |

**`rmSync('/', { recursive: true })`** of six files (`$S/rm-root.mjs`): memory drops all, then one op is offered for each. Of the calls that
threw, silent at once: on `30df356868` per-file 87 of 364, replica 45 of 254; on `2d2a9d4be3` per-file 40 of 361, replica 0 of 254.

**Chromium**, native OPFS in a Worker, one `writeFileSync` per distance, sources of `30df356868`: replica 111 silent of 128 that threw in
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
`flush()`, and the replica's next batch writes it. By the same stands, three runs each:

| | `main` `30df356868` | attempt `c5d1486f02` |
|---|---|---|
| ordinary: silent / of them before the drain was asked / waits | 2 319 / 234 / 666 | 229–230 / 229–230 / 143–146 |
| stuck-files: waits while stuck / once answered / silent | 1 037–1 109 / 421–448 / 800–850 | 602–605 / 0 / 65 |
| stuck-replica: waits while stuck / once answered / silent | 229–230 / 0 / 1 103–1 139 | **516–520** / 0 / 106–111 |
| `drain-stops.mjs` | the drain stops | no such op |

Why it is kept aside: four independent readings in a row each found a serious fault on the way of every write.

| Found | Where | Measured |
|---|---|---|
| the waiter of a blocked op heard before its failure was recorded: `flush()` says 0 failures for a write not saved | `reportBlocked` | `$S/released-by-another-call.mjs`: `main` 0 of 748, `aacc93c0b1` 29; `c5d1486f02` 0, the order of `main` put back |
| the record of a failure takes more stack than on `main`: with the disk stuck, more calls throw there and `flush()` waits | `PersistLedger.#record`, from `reportBlocked` | stuck-replica: 229–230 → 516–520, more than `main` in 14 cases of 20 |
| a handler on the promise of every op: the program's own `Promise.prototype.then` runs inside each write; one that writes a file recurses | `resetReporting` | `$S/patched-then.mjs`: `main` 0 calls on the replica, 2 per-file; `c5d1486f02` 738 and a `RangeError`; `776c3aa9c2` as `main` |
| more calls of collections a program can replace, on the ordinary path | `settle`, `recordFailed`, `recordBatch`; `addBelow`, `topmost` | `BASE=<main> TREE=<attempt> $S/built-ins.mjs files \| replica 200`, table below |
| `rmSync('/')`: the ops after the one that threw are offered to nobody, and not named | `OpfsFsSync.rmSync` | `$S/rm-root.mjs`, replica: 58 of 267 named in part, and silent after the next write |

`built-ins.mjs`, 200 random programs without a stack end, `30df356868` → `776c3aa9c2`; what they see is the same in all 200; `Promise` and
`queueMicrotask` do not differ; `main` against itself: no difference.

| | per-file | replica |
|---|---|---|
| in a call of the store | none | `Map.get` 46 975 → 47 500, `Set` iterator 3 750 → 4 483, `Array` iterator 26 103 → 26 989, `Set.add`, `Array.push`, `Array.at` |
| in the drain's own turns | `WeakSet.has` 0 → 1 358, `WeakSet.add` 0 → 679, `Array.map` 1 022 → 1 701, `Array` iterator, `Array.at` | `WeakSet.has` 0 → 496, `WeakSet.add` 0 → 248, `Math.max` 1 164 → 1 647, the same collections |
| the disk refuses nothing (`HEALTHY=1`) | none | the same of `Map`, `Set`, `Array`; no `WeakSet`, `Math` |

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

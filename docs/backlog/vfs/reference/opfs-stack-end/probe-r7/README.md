# Probe: the least change that keeps a session saving after a call at the end of the stack (E07)

2027-01-01, Node v24.16.0, linux x64, a stub disk, `main` `2d2a9d4be3`. Not a proposal to merge this branch: material for a PR of its own.
The record of the defect: `docs/backlog/vfs/opfs-drain-enqueue-out-of-stack-never-settles.md` of PR #2275 (`69d4cd4da4`).

## The candidate: `one-line.patch`

`packages/vfs/src/opfs-drain-scheduler.ts`, `settle`: `op.settleOp(…)` → `op.settleOp?.(…)`. On `main` an op whose promise got no executor has no
`settleOp`; `settle` throws on it, `activeCount` is not brought down, and no batch starts again. With it the op ends and the drain goes on. It is
not a hunk of the attempt on this branch.

## Trees

Each patch applies to `main` `2d2a9d4be3` with `git apply`, from the repository root.

| name in `runs/` | patch | what |
|---|---|---|
| `main-now` | - | `main` `2d2a9d4be3` |
| `one-line` | `one-line.patch` | the candidate |
| `min-order` | `min-order.patch` | dependencies before `pending.set`, `ready` before `pending`, the batch mark after `queueMicrotask` |
| `exec-only` | `exec-only.patch` | an op without `settleOp` is refused with a throw (a hunk of the attempt) |
| `min-exec`, `min-soft`, `soft-replica` | the same names | `min-order` with `exec-only`; `min-order` with `one-line`; `one-line` with the two moves of the replica only |
| `ported` | `full-attempt-on-main-2d2a9d4be3.vfs.patch` | the whole attempt, `packages/vfs` only; its workbench part, types and vitest rows not run there |
| `main`, `kept` | - | the base of the attempt `30df356868`; the attempt `776c3aa9c2` on it |

## Numbers

Silent: in memory, not on the disk, in no failure of `flush()`. The stands of the record: two runs each. Full sums: `runs/stands-sums.txt`, `runs/session-sums.txt`.

| | `main` | one line | `min-order` | `ported` |
|---|---|---|---|---|
| changed lines of product | - | 2 (one replaced) | 8 | 300 |
| session dead, replica, first call on cold code, returned / threw, of 1 398 | 3 / 3 | 0 / 0 | 3 / 3 | 0 / 0 |
| session dead, code that ran, 34 cases, both layouts | 0 | 0 | 0 | 0 |
| per-file, `flush()` never answers again, later writes are saved, cold / ran | 2 / 583 | 2 / 589 | 0 / 132 | 0 / 128 |
| `stands.mjs ordinary`, silent | 1 624-1 636 | 1 616-1 624 | 2 106-2 108 | 157-169 |
| of them the call returned | 58 | 58 | 58 | 0 |
| of them before the drain was asked | 148-149 | 153-159 | 148 | 157-169 |
| `stands.mjs ordinary`, `flush()` does not answer | 631-643 | 637-643 | 160 | 159 |
| cases with more silent than `main` in both runs, of 34 | - | 0 | 13 | 0 |
| `stuck-files`, waits while stuck / silent after | 990 / 456-476 | 990-991 / 455-457 | 600-602 / 849-874 | 507-547 / 36 |
| `stuck-replica`, waits while stuck / silent after | 253-258 / 844-851 | 249-251 / 845 | 229-230 / 844-846 | 534-535 / 79-91 |
| `released-by-another-call.mjs`, of 748 | 0 | 0 | 0 | 0 |
| `built-ins.mjs`, 400 programs a layout: same logs / other counts | - | 400 / none | 400 / none | 400 / differ |
| `patched-then.mjs`, per-file / replica | 2 / 0 | 2 / 0 | 2 / 0 | 2 / 0 |

- The moves of `min-order` do not keep the session, and computing the dependencies before `pending.set` turns waits of the per-file layout into silent
  losses, as nothing counts the op then. `exec-only` keeps it, and loses more silently on cold replica code: 10 → 16 of 1 398.
- "3 returned" are not the 58 above. Those 58 are per-file `rmSync` on code that ran: the call's own change is lost, the session lives. The 3 are first
  calls on a cold replica (`writeFileSync` 2, `mkdirSync` 1): the call's own change is saved, all after it is lost.

## Commands

From the repository root; `TREE` is a checkout whose `packages/vfs` is measured (default: this one), `BASE` the one to compare with.

- `bash <here>/all.sh <out dir> <tree>...`, then `python3 <here>/sum.py <out dir>`: the session stand, all cases. One case:
  `TREE=<tree> node --no-warnings --experimental-transform-types <here>/session.mjs cold replica first 0`, or `seeded <files|replica> <call> <runs before>`;
  calls `flush` and `fence` too (`runs/barrier.txt`).
- `BASE=<main> TREE=<tree> node --no-warnings --experimental-transform-types <here>/built-ins.mjs <files|replica> 400`: the random programs of the ordinary path; its first
  line is how many say the same on both trees, the rest the built-ins whose counts differ. `HEALTHY=1`: no refusals.
- The rest as in the record: `stands.mjs`, `drain-stops.mjs`, `released-by-another-call.mjs`, `patched-then.mjs`, `rm-root.mjs`.

Of these the record has, and they run on `main` as they are: `lib.mjs`, `stands.mjs`, `drain-stops.mjs`, `released-by-another-call.mjs`, `patched-then.mjs`, `rm-root.mjs`,
`built-ins.mjs`. Only here: `session.mjs`, `all.sh`, `sum.py`, the patches, `runs/`. A count moves with the size of a frame: compare trees by one script.

## Not measured

- The end of a `hold()` near the end of the stack; a gather timer that did not fit and leaves a dead one armed.
- Per-file: sixteen positions in a row where `flush()` never answers, each holding a lane. The session may be dead then.
- `one-line` on an op without `settleOp` whose batch is refused, timed out, or awaited by `persistMutation`; `fence()` still rejects with a `RangeError` there.
- `resetReporting` without its executor: as on `main`, `flush()` may answer before the disk does.
- Chromium and vitest: no tree here was run in either. No row holds `one-line`; `drain-stops.mjs` with no height, at 409 and at 410 frames shows the stop on `main`.

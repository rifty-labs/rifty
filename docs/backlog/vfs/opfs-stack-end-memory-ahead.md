---
area: vfs
status: draft
title: At the end of the stack a sync fs call may still lose its change unreported before the OPFS hand-off, or stop the drain
created: 2026-12-31
why: a program that catches a `RangeError` from a deep sync fs call can go on with a change that `flush()` does not report and a reopen does not have, or with a `flush()` that never settles
sources: [ADR-0358, ADR-0643, ADR-0682]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-persist-ledger.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

What audit E07 leaves after the hand-off counts an op as offered before it asks the drain: a throw from there on is a
failure of the next `flush()`. No match in `docs/backlog`, `docs/process/traps.md`, ADR §Declined concepts
(`grep -rliE "end of the stack|out of stack|RangeError|memory ahead"`); related, other mechanism:
`opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md` (index vs listing). A version that closes 2 and 3 by a
rewritten scheduler (near the end of the stack the drain starts nothing in the call) is the branch
`t3/fix-e07-full-scheduler`, not merged.

Counts: Node v24.16.0, the realm's own clock, one call at each of 61 heights × 17 one-slot steps (1 037 trials) above the
end of the stack, a fresh mount each; `main` → with the accounting. Over 32 cases (calls, both layouts, first calls of a process and after
200): silent losses 1 971 → 258 positions, after the offer 0 of them; before the offer 249 → 259 (a second sweep).

1. **A throw before the offer is not counted.** Every mutation of `OpfsFsSync` changes memory first (`content`,
   `index`, `times`, `attachChild`/`detachChild`), then offers the op. Unreported, first calls of a process: replica
   `rmSync` 69 → 49, `renameSync` of a file 87 → 34, overwriting 103 → 30; per-file `rmSync` 111 → 27, `renameSync` of
   a file 96 → 34, overwriting 130 → 31. After 200 calls: replica `mkdirSync` 84 → 8,
   the other calls 0. One case of the 32 loses more in total than `main`:
   replica `chmodSync` on cold code after `mkdirSync`, 38–40 → 43–46, 3 to 8 positions by the frame size of the sweep (in
   vitest 38 or 44 → 43–45); in other orders 71–74 → 43–47. Held as
   declared by `opfs-stack-end-before-offer-declared.test.ts`, red once it is gone. Where: the table below.
2. **The drain stops, `flush()` never settles.** Per-file, `enqueue` and `activate` store, then call what may throw: most often
   the watchdog's `setTimeout`. Per call: 39–78 → 9–14 trials; in a Chromium Worker on native OPFS 52–64 → 0
   of some 700 writes that threw. A replica barrier called there, `flush()` or `fence()`, stops it at 0–2 of 1 173 on both; so
   does the end of a `hold()` (1 of 2 346 on both). `armGather` clears the armed timer before it arms another: if `setTimeout` does
   not fit, `gatherTimer` keeps the dead one, and the changes before its time wait for a barrier or a
   later change once due (both; seen with `/a` written, then
   `/b` at the end of the stack).

   **The disk stuck, what holds it past its report bound** (per-file: all sixteen lanes; replica: the batch in flight).
   A blocked op's failure is recorded first, its waiter hears after, as on `main`; where the record does not fit, the call throws and
   `flush()` waits until the disk answers, then 0 wait (per-file `main` 487). Waiting while it is stuck, first calls and after 200:
   per-file 677 → 137 of 14 518, no case of 14 more than `main`; replica 233 → 551 of 20 740: in the layout of the Workbench, with the disk
   stuck, more calls throw at the end of the stack than on `main` in 15 cases of 20. Replica by the calls run before, 1 / 100 / 200 / 400:
   `main` 212 / 51 / 21 / 21, now 290 / 259 / 261 / 252 of 10 370 each. In exchange, silent once the disk answered: per-file 730 → 68, replica
   1 140 → 111, all of them before the offer. Where: at the entry of `PersistLedger.#record` (298) and in its `instanceof` check
   (104), from `reportBlocked`. For whoever goes on: no more frames on the way to the record of a failure than on `main` (4). The
   largest cases are rows: `opfs-stack-end-stuck-disk-declared.test.ts`; there, in vitest's build, the replica has fewer than `main`.
3. **A rejection nobody handles**, when the executor of a promise the drain makes did not fit: the op is not stored, its
   loss is reported, and the promise gets a handler where it was made. In Chromium, per-file, none is left (`main` 3–4
   per sweep, without that handler 8–11); they go to the host page's console, a program in a plain sandbox does not
   hear of one and goes on. In Node the handler may not help: the note that a rejection was handled is a hook of its
   own and may not fit there. That is a matter of the tests: OPFS and this drain run in a browser only.
4. **Per-file: several lost ops in a row are one failure at `/`** (which ones is not known). It answers for every path
   and nothing ends it before a reopen. The replica's next batch writes the whole tree and ends it.
5. **The first read of a loss, near the end of the stack**: `isPersistenceClean`, or `syncFile` of a store with a loss,
   throws `RangeError` if `#settleLost` never ran before (it compiles there, some 40 KB). Loud, and the loss is kept for
   the next read.
6. **A replica barrier at the end of the stack that arms anew the reporting promise** of an op a timeout had released (read, not seen; `main` too): if
   its executor does not fit, `flush()` answers before the disk does, with the timeout's failure in its report.
7. **Worse than `main` in theory, not seen at a real end of the stack** (0 of 7 806 throws in `enqueue`; only with the throw
   injected): a replica op is ready before it is stored, and if `pending.set` itself throws in between, a barrier admits an op no
   barrier waits for. `flush()` names it and its landing ends the failure, but `fence()`, `idle`, `release()` and `closeAll()` do not
   wait for the commit: a second owner that mounts then can lose what it wrote. On `main` that op is lost silently.

Any line of `enqueue` may be the one that does not fit; positions of 2 too rare to judge, and the one where `flush()` answers
before the disk does, are counted in `packages/vfs/src/opfs-stack-end-barrier.fault.test.ts`.
Its first row does not tell a recorded failure from a silent answer: the one count seen in 200 runs was an I/O call that did not fit, recorded in
`OpfsFsSync`.
To see 2 and 3: `packages/vfs/src/opfs-stack-end.fault.test.ts` prints both counts per row; the row of the `files` layout
in `tests/browser-unit/opfs-stack-end.spec.ts` prints `stopped` and `left`.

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

Is the rest worth a scheduler that starts nothing near the end of the stack (2, 3), and how does a mutation make its memory
change and its offer one step (1)? For 1, none decided: count the op as offered before the first memory store of every
mutation; one wrapper frame around each mutation's whole body. Both touch every mutation in `opfs-sync.ts` (open #2123
edits the same file).

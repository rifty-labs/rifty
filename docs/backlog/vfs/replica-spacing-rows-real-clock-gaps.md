---
area: vfs
status: draft
title: Replica spacing rows on the real clock — a load-bound ceiling, a sub-ms spacing blind spot, default timers unguarded
created: 2026-12-27
why: Four gaps in the ADR-0643 spacing rows, found in PR #1804's cross-review (issue #1801), none of them #1801's row; one reds a correct product under load, three let a broken drain pass
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/process/rules/testing.md, https://github.com/rifty-labs/rifty/issues/1801, https://github.com/rifty-labs/rifty/pull/1804]
code: [packages/vfs/src/opfs-sync-fsync.fault.test.ts, packages/vfs/src/opfs-replica-gather.fault.test.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

Measured in PR #1804's review rounds (head `0510504`, 2026-12-27, linux-x64, Node + vitest 3.2.7).

1. **Upper bound on the real clock reds a correct product.** `opfs-sync-fsync.fault.test.ts` › "a refusing
   disk on the real clock: each refused commit doubles the wait…" asserts `gap < 2 * wait` on
   `performance.now()`. Isolated row under `taskset -c 22 nice -n 19` with 8 `stress-ng` CPU workers on that
   core: **1706.7 ms**, expected `< 800`, during the 400 ms backoff. Main's version: **1292.9 ms**, same red.
   A real-clock ceiling is a load input with no `// physical:` margin (`testing.md`: clock amounts need one;
   a floor on elapsed time doesn't). The exact doubling is already pinned on the supplied clock (same
   file, "a refusing disk: after k refused…"). The lower bound is sound.
2. **A sub-ms spacing mutant survives.** `gatherWait()`'s `this.lastAdmission + REPLICA_GATHER_MS` →
   `+ 99.9`: the whole vfs suite stays green (917/917). The fsync real-clock spacing row reds it 5/100
   times (main's version asserts `≥ 99`: it can't). Why real admissions mostly land ≥ 100 ms apart
   is not measured (Node truncates a fractional delay; a re-arm for a sub-ms remainder waits ≥ 1 ms).
   The supplied-clock spacing rows step whole ms around the boundary. Missing: a supplied-clock row with a fractional `now`
   (e.g. 99.95 ms after an admission → no commit).
3. **Real-clock gather rows bypass the default clock.** `opfs-replica-gather.fault.test.ts` › "a 1 s stream
   of writes 10 ms apart, each commit taking 20 ms…" and the two "a burst of twice … in quarters…" rows
   pass `timers: { now, setTimeout, clearTimeout }`, so they never run `REALM_TIMERS`
   (`opfs-drain-scheduler.ts`). The early-timer row supplies its own `setTimeout` by design. #1803 put
   the fsync rows on the same pass-through: `REALM_TIMERS.now` at 2× rate passed the whole vfs suite.
   #1804 moved them back with a `vi.hoisted` preload over `performance.now` (in place before
   `REALM_TIMERS` binds it; a pass-through that remembers the last reading), so the drain runs its
   default timers. The gather rows stay on the pass-through. The fsync recorder assumes the admission
   stamp is the last `performance.now` reading before `commit()`; nothing guards it (a reading added to
   the synchronous capture would bring #1801's shape back).
4. **A late default `setTimeout` passes.** `REALM_TIMERS.setTimeout` firing at twice the delay: the fsync
   and gather files stay green (59/59), on main too. A late timer only lengthens a wait; the ceiling
   of item 1 catches it only sometimes (one run read 400.05 against `< 400`).

## Challenge

challenge: not run — a factual capture (README §Challenge).

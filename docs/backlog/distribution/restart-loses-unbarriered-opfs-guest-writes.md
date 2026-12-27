---
area: distribution
status: draft
title: dispose() drops unbarriered OPFS guest writes without a report
created: 2026-12-23
why: On OPFS storage a running resident bin's or `runtime.writeFile`'s write is lost by `dispose()` inside the replica spacing (ADR-0643) and nothing reports it; `restart()` (#1399) and `stopResident()` wait for it
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md, docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, docs/backlog/distribution/no-coi-bin-memory-restart.md, docs/backlog/distribution/restart-loses-writes-after-flush-answer.md]
code: [packages/rifty/src/sandbox.ts, packages/rifty/src/sandbox-restart.ts, packages/runtime-js/src/host.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

Found in the cross-review of PR #1083 (ADR-0643). A write no barrier covers — a still running
resident bin's, or `runtime.writeFile` (`host.ts` sends `load-fixture`, no flush on that path) — is
on OPFS only when its replica commit lands: when it follows the last admission by less than 100 ms,
when 100 ms have passed since that admission, or when the commit then running lands if later
(ADR-0643); otherwise, as before, when the commit then running lands.

The bounded flush is done for `restart()` (#1399, 5bdc8c6) and, by user decision 2026-12-26,
for `stopResident()` (ADR-0377 correction 2026-12-26):
`replaceWorker` runs `flushBeforeRestart` (`sandbox-restart.ts`) before `current.dispose()`: the
old Worker must answer within `RESTART_LIVENESS_TIMEOUT_MS` = 1 s, its storage flush gets
`RESTART_FLUSH_TIMEOUT_MS` = 30 s in total. The runBin stop callback never lost what the bin wrote: it runs
only on a retirement, after `host.ts` terminated the Worker, which had flushed itself
(`flushMirror` in `runInstalledBin`) before answering `retire`; the chokepoint finds it gone and
does not wait. Still open:

- `dispose()` (`disposeSandbox`) disposes the Worker without a flush and returns nothing
  (synchronous today; the user decided it waits with the same bounds: the next PR).
- `restart()`/`stopResident()` do not wait, and report `unflushedWrites: true`, when the Worker
  does not answer within 1 s, the flush runs past 30 s, storage reports a failed write, an owned
  operation (project command, `startBin` launch, `project.fs` call) refuses the probe as busy, or
  the Worker crashed: those writes can be lost, reported, not prevented.
- A write made after the flush answers and before termination: backlog
  `restart-loses-writes-after-flush-answer`.

Widened by ADR-0682 (2026-12-26): a guest `fsync`/`fsyncSync` (SQLite's xSync included) is no
barrier on the replica, it answers at once and its writes go in the next spaced batch. So a write
whose fsync returned is lost the same way by `dispose()` inside that window (one batch interval
after the previous admission, plus the commits it queues behind), silently, in order. Before, a
returned fsync's writes had landed. `restart()` and `stopResident()` flush them.

Same class on ephemeral storage: `no-coi-bin-memory-restart.md`; a related `dispose()` question:
`sdk-dispose-running-command-outcome.md`.

## Question

Decided (user, 2026-12-26): `dispose()` called while guest code runs waits for the writes the
guest already made, with `restart()`'s bounds; the cost (a slower call) is accepted. Open for its
PR: the shape (`dispose()` is synchronous and returns nothing today).

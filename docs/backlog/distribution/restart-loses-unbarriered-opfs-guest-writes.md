---
area: distribution
status: draft
title: stopResident() and dispose() drop unbarriered OPFS guest writes without a report
created: 2026-12-23
why: On OPFS storage a running resident bin's or `runtime.writeFile`'s write is lost by `stopResident()` or `dispose()` inside the replica spacing (ADR-0643) and nothing reports it; `restart()` waits for it since #1399
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md, docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, docs/backlog/distribution/no-coi-bin-memory-restart.md, docs/backlog/distribution/restart-loses-writes-after-flush-answer.md]
code: [packages/rifty/src/sandbox.ts, packages/rifty/src/sandbox-restart.ts, packages/runtime-js/src/host.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

Found in the cross-review of PR #1083 (ADR-0643). A write no barrier covers — a still running
resident bin's, or `runtime.writeFile` (`host.ts` sends `load-fixture`, no flush on that path) — is
on OPFS only when its replica commit lands: when it follows the last admission by less than 100 ms,
when 100 ms have passed since that admission, or when the commit then running lands if later
(ADR-0643); otherwise, as before, when the commit then running lands.

Option (a) below is done for `restart()` (#1399, 5bdc8c6): `replaceWorker({ restart, flush: true })`
runs `flushBeforeRestart` (`sandbox-restart.ts`) before `current.dispose()`: the old Worker must
answer within `RESTART_LIVENESS_TIMEOUT_MS` = 1 s, its storage flush gets
`RESTART_FLUSH_TIMEOUT_MS` = 30 s in total. Still open:

- `stopResident()` and the runBin stop callback call `replaceWorker({ stop: true })`: no flush;
  `unflushedWrites` counts SDK operations only (`pendingWrites`, `recordEffects`), so such a loss
  is silent.
- `dispose()` (`disposeSandbox`) disposes the Worker without a flush and returns nothing.
- `restart()` does not wait, and reports `unflushedWrites: true`, when the Worker does not answer
  within 1 s, the flush runs past 30 s, storage reports a failed write, an owned operation (project
  command, `startBin` launch, `project.fs` call) refuses the probe as busy, or the Worker crashed:
  those writes can be lost, reported, not prevented.
- A write made after the flush answers and before termination: backlog
  `restart-loses-writes-after-flush-answer`.

Widened by ADR-0682 (2026-12-26): a guest `fsync`/`fsyncSync` (SQLite's xSync included) is no
barrier on the replica, it answers at once and its writes go in the next spaced batch. So a write
whose fsync returned is lost the same way by `stopResident()`/`dispose()` inside that window (one
batch interval after the previous admission, plus the commits it queues behind), silently, in
order. Before, a returned fsync's writes had landed. `restart()` still flushes them.

Same class on ephemeral storage: `no-coi-bin-memory-restart.md`; a related `dispose()` question:
`sdk-dispose-running-command-outcome.md`.

## Question

Should `stopResident()` and `dispose()` cover unbarriered guest writes, as `restart()` now does?
Options seen, none decided: the same bounded flush before replacing (`stopResident()` would then
wait up to 30 s on wedged OPFS, `dispose()` is synchronous today); `unflushedWrites` on
`stopResident()` also counting ops the old owner still holds (no such RPC exists); or keep today's
contract for them. User-owned; the epic manager brings it to the user.

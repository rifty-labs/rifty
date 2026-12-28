---
area: distribution
status: draft
title: restart(), stopResident() or dispose() called from a crashed Worker's stderr listener waits the 1 s liveness bound
created: 2026-12-27
why: the host's crash handler emits the `[worker error] …` stderr diagnostic before it sets `ready = false`, so the chokepoint still sees a ready Worker and sends its stop to a dead one; the report is right (`true`) but the call waits the full liveness bound
sources: [docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md]
code: [packages/runtime-js/src/host.ts, packages/rifty/src/sandbox-restart.ts]
---

## Context

Split from the removed `restart-loses-writes-after-flush-answer` (its window is closed by ADR-0697; this
part predates #1399 and was not touched by it). `runtime.isReady()` answers `true` inside a `stderr` or
`exit` (`reason: 'error'`) listener on a crashed Worker: the `host.ts` crash handler emits before it sets
`ready = false`. The sandbox avoids it for `exit` (error) listeners only: it marks the crashed controller
in its own `exit` listener, which runs before the caller's. A `restart()`, `stopResident()` or
`dispose()` called from the crash's `stderr` diagnostic (emitted first) still sends the stop to the dead
Worker and waits the 1 s liveness bound (report correct: `true`; for `dispose()` the crash handler
terminates the Worker in the same turn, once the listener returns, and only the promise waits — PR #1754
review round 4). Moving `ready = false` ahead of the emits in `host.ts` would fix it, but changes what
every crash listener reads from `isReady()`.

Declared with it (manager 2026-12-28, PR 1 of quiesce-before-flush, round-3 review of PR 1827): a
`runBin` that ends by itself in the flush wait rejects `WorkerTerminated`, its writes on disk, report
`false`; on main with slow storage it resolved `{ exitCode: 0 }` (the sweep's "as on main" holds for a
`runBin` still running when the wait ends). Kill condition: a row of a `runBin` ending in the wait sees
it resolve with its own exit, as on main.

## Challenge

challenge: 2026-12-27 — not run (split of a declared gap; README §Challenge).

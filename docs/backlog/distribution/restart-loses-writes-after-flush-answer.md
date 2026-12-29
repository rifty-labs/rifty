---
area: distribution
status: draft
title: restart(), stopResident() and dispose() lose a write running code makes after the flush was asked, reporting false
created: 2026-12-24
why: On OPFS, public `restart()` (and `stopResident()`, `dispose()`: same chokepoint) flushes the old Worker, then terminates it; guest code still running can write after the flush snapshot its pending ops, and that write is lost while `unflushedWrites` stays false
sources: [docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, packages/rifty/README.md]
code: [packages/rifty/src/sandbox-restart.ts, packages/runtime-js/src/host.ts, packages/runtime-js/src/runtime-worker-boot.ts, packages/workbench/src/workers/no-coi-owner-core.ts]
---

## Context

Found in the cross-review of PR #1399 (bounded flush before `restart()`, ADR-0377 correction
2026-12-24); declared in the rifty README and ADR-0377. `fs.flush()` waits on the vfs
`reportingBarrier()`, a snapshot of the ops pending when it is called (`opfs-drain-scheduler.ts`);
`flushBeforeRestart` resolves when it answers, and the page then disposes the Worker. From the
snapshot to `terminate()` — a message hop plus page microtasks when storage is fast, up to the 30 s
total when a slow replica commit holds the flush open — the Worker's event loop keeps running guest
code. Only ops that take the resident-transition claim (command, start-bin launch, project-fs)
refuse fs; a resident bin, an async `eval` (the fs handler awaits `evalTurn()`, program load only),
`runBin` and install/open/apply-snapshot claim nothing. A write such code makes in that window
is not covered by the barrier and dies with the realm unless a later commit persists it before
termination; the report says `false`.

Since #1754 `dispose()` waits through the same chokepoint, and a request another realm of the
origin sends to the guest's servers during the wait is such code (backlog
`flush-wait-serves-sibling-realms`). Measured 2026-12-27 (one-off probe, not kept), Chromium, real OPFS, a client sandbox
fetching the resident in a loop across `dispose()`: 12/12 runs lost the writes of the last 2–4
requests served (served, not on disk in a fresh sandbox), every report `unflushedWrites: false`.

Why inherent today: one toolchain realm both runs the guest and holds its unflushed writes, and the
page can only terminate that realm, not pause it. Any page-side flush-then-terminate leaves the
window; reporting `true` whenever code might run would make every resident restart dirty.

What would close it: the realm stops guest turns (timers, I/O callbacks, message-driven guest work)
before it snapshots its final flush and answers only then, so nothing can write after the barrier —
a Worker protocol change (quiesce-then-flush). Measure the window's real size first.

Separate, pre-existing (not touched by #1399): `runtime.isReady()` answers `true` inside a
`stderr` or `exit` (`reason: 'error'`) listener on a crashed Worker — the `host.ts` crash handler
emits before it sets `ready = false`. #1399 avoids it for `exit` (error) listeners only: the
sandbox marks the crashed controller in its own `exit` listener, which runs before the caller's.
A `restart()`, (since #1728) `stopResident()` or (since #1754) `dispose()` called from the
crash's `stderr` diagnostic (`[worker error] …`, emitted first) still probes the dead Worker and
waits the 1 s liveness bound (report correct: `true`; for `dispose()` the crash handler terminates
the Worker in the same turn, once the listener returns, and only the promise waits — PR #1754
review round 4). The chokepoint cannot tell at
that moment: the controller still answers ready; moving `ready = false` ahead of the emits in
`host.ts` would, but changes what every crash listener reads from `isReady()`.

Since 2026-12-28 the Worker ends its own realm with the answer when no write is under way (ADR-0377 correction):
what is left is a write between the flush request and the answer. One under way at the answer: the
realm runs on until `terminate()`, as before.

## Challenge

challenge: 2026-12-24 — not run (just-file capture of a declared gap; README §Challenge).

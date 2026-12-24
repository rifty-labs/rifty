---
area: distribution
status: draft
title: restart() loses a write running code makes between the flush answer and terminate, reporting false
created: 2026-12-24
why: On OPFS, public `restart()` flushes the old Worker, then terminates it; guest code still running can write after the flush answered, and that write is lost while `unflushedWrites` stays false
sources: [docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, packages/rifty/README.md]
code: [packages/rifty/src/sandbox-restart.ts, packages/runtime-js/src/host.ts, packages/runtime-js/src/runtime-worker-boot.ts, packages/workbench/src/workers/no-coi-owner-core.ts]
---

## Context

Found in the cross-review of PR #1399 (bounded flush before `restart()`, ADR-0377 correction
2026-12-24); declared in the rifty README and ADR-0377. `flushBeforeRestart` resolves when
`fs.flush()` answers; the page then disposes the Worker. Between the receipt leaving the Worker and
`terminate()` (a message hop plus page microtasks), the Worker's event loop keeps running guest
code. Only ops that take the resident-transition claim (command, start-bin launch, project-fs)
refuse fs; a resident bin, an async `eval` (the fs handler awaits `evalTurn()`, program load only),
`runBin` and install/open/apply-snapshot claim nothing. A write such code makes in that window
lives only in the old mirror and dies with it; the report says `false`.

Why inherent today: one toolchain realm both runs the guest and holds its unflushed writes, and the
page can only terminate that realm, not pause it. Any page-side flush-then-terminate leaves the
window; reporting `true` whenever code might run would make every resident restart dirty.

What would close it: the realm stops guest turns (timers, I/O callbacks, message-driven guest work)
before its final flush and answers only then, so nothing can write after the barrier — a Worker
protocol change (quiesce-then-flush). Measure the window's real size first.

Separate, pre-existing (not touched by #1399): `runtime.isReady()` answers `true` inside a
`stderr` or `exit` (`reason: 'error'`) listener on a crashed Worker — the `host.ts` crash handler
emits before it sets `ready = false`. #1399 does not rely on it: the sandbox marks the crashed
controller in its own listener, which runs before the caller's.

## Challenge

challenge: 2026-12-24 — not run (just-file capture of a declared gap; README §Challenge).

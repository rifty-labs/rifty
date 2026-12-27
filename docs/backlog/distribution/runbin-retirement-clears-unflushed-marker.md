---
area: distribution
status: draft
title: A runBin retirement clears the sandbox's unflushed marker, so the next restart() reports false
created: 2026-12-27
why: The runBin retirement callback replaces the Worker through `replaceWorker` and drops its report; `replaceWorker` resets `unflushedMarker`, so a mark SDK operations set before the retirement never reaches the next `restart()`/`stopResident()` report
sources: [docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, packages/rifty/README.md]
code: [packages/rifty/src/sandbox.ts, packages/rifty/src/sandbox-restart.ts, packages/runtime-js/src/host.ts, packages/workbench/src/workers/no-coi-owner-core.ts, packages/workbench/src/workers/no-coi-program-core.ts]
---

## Context

Found in the review of PR #1728 (same on `main` before it). `sandbox.ts` `toolchain.runBin` passes
`host.ts` an `onRetire` callback that calls `await replaceWorker({ stop: true })` and ignores the
returned `SandboxRestartReport`. `replaceWorker` ends with `unflushedWrites = unflushedMarker;
unflushedMarker = false`. So a mark set earlier — `recordEffects` (a project command whose
persistence is `failed`/`unknown`), `trackedMutation` (a `sandbox.fs` mutation that rejected after
applying; a `sandbox.fs` write in flight at the retirement rejects `WorkerTerminated` with unknown
effects and lands here) — is consumed by a report nobody reads. The next public `restart()` or
`stopResident()` reports `unflushedWrites: false` for writes that may not be on disk, against
the README ("Failed or unknown persistence of a settled command is also reported as
`unflushedWrites` by the next `restart`").

Since PR #1728 the stop path flushes too, but at `onRetire` `host.ts` has already terminated the
Worker (`discard()` → `terminateToolchainPeer`), so on OPFS `flushBeforeRestart` answers `false`
and every retirement marks — although the owner flushed (`flushMirror()` in `runInstalledBin`)
before answering `retire`. The same report consumes it; but when the replacement Worker's
handshake fails, the mark stays and the next `restart()` reports `true` for nothing lost (on `main`:
`false`). Likewise a `dispose()` while that replacement is still restoring reports `true`
(fault row `a runBin retirement whose restore is pending`, PR for `dispose()`). Carrying the marker as-is would report `true` after every retirement.

User-action path (not run): on OPFS storage, a project command reports `persistence: 'failed'`
(or a `sandbox.fs.writeFile` is in flight), then `runtime.toolchain.runBin` runs a bin that
retires its realm (`no-coi-program-core.ts` `runBin`: it leaves a server or request open, adds a
non-configurable global, or makes `process` non-extensible), then `restart()` → `unflushedWrites: false`.
Expected: `true`, as without the runBin in between.

## Question

Where does a mark taken before a retirement go: carried to the next public report (the retirement
does not consume the marker), surfaced on the `runBin` result, or something else? User-owned
observable choice; no carrier decided.

## Challenge

challenge: 2026-12-27 — not run (just-file capture of a pre-existing gap; README §Challenge).

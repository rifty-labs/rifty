---
area: distribution
status: draft
title: A command whose replacement Worker fails to start reports success and drops the reason
created: 2026-12-17
why: The SDK swallows the replacement's startup error, so the embedder learns of a dead sandbox only from the next call, as "Runtime is not running".
sources: [https://github.com/rifty-labs/rifty/pull/859]
code: [packages/rifty/src/sandbox-project.ts, packages/rifty/src/sandbox.ts, packages/runtime-js/src/host.ts]
---

## Context

A command that locks a global (graceful-fs does, so exceljs does) ends with its Worker replaced. If
the replacement misses `startupTimeoutMs`, crashes or closes, `createSandboxProject().run()` catches
the error (`.catch(() => 'terminated')`). Observed 2026-12-17 on main 20e9838a9, Chromium, with a
replacement Worker that never answers:

- `completion` resolves with `status: 'exited'`, `exitCode: 0`, `worker: 'terminated'`, no `error`;
- the next `sandbox.fs.readdir()` rejects with `WorkerTerminated: Runtime is not running`.

Only `worker: 'terminated'` tells; nothing names the deadline. One full no-COI run on an overloaded
machine had this rejection in `streams-scenario.spec.ts` `c-xlsx-roundtrip`, which opens without a
Service Worker. That run's log does not name the replacement's failure: the match is inferred.

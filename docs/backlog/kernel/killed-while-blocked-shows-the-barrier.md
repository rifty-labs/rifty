---
area: kernel
status: draft
title: A program killed while it is blocked shows the settlement second
created: 2026-12-24
why: "`kill` of a program blocked in `execSync` with a live `spawn` child prints an internal line, and a Stop within that second ends the run with code 1 where Node's program died of SIGTERM"
sources: [docs/public/compat/process.md, docs/adr/kernel/0333-descendant-settlement-barrier-preserves-recursive-teardown-ordering.md]
code: [packages/kernel/src/worker-process.ts, packages/kernel/src/process-manager.ts, packages/workbench/src/glue/run-foreground-child.ts, packages/workbench/src/workers/owner-child-dev-server.ts]
---

## Context

#1451 review, 2026-12-24, Chromium, at f6d54cf92 and with #1441 at 582689f01.

1. The program has a live `spawn` child and is blocked; `kill <pid>`, Ctrl+C, Stop or
   `execSync('kill ' + process.pid)` ends it. The status is right (143). It takes 1 s, and stderr gets
   `Worker PID … did not report descendant settlement within 1000ms; terminating it physically`.
   Node 24 and bash print no such line.
2. The same program blocked in `execSync('node x.js')`: another terminal's `kill <pid>`, Stop 200 ms
   later. The run prints `node: foreground child closed without an exit event` and ends
   `{ code: 1, signal: null }`; expected SIGTERM. The SDK the same: `execSync('kill ' + process.pid)` in a
   dev server, then `run.close()` within the second. `killRecordTree` returns false for a process that
   is ending already, which `requestKill` reads as "no exit will come".

Related: `descendant-barrier-adr-0333-drift` (the deadline itself).

---
area: kernel
status: draft
title: A `spawn` child's sync `fs` and the end of its threads wait while its parent is blocked
created: 2026-12-24
why: A server started with `spawn` and tested with `execSync` of its client hangs as soon as its handler reads a file; in Node it answers
user_story: As a dev whose script spawns a server and runs `execSync('node client.js')` against it, I want the client to get its answer, but today both wait for each other
sources: [docs/adr/kernel/0647-a-worker-threads-worker-is-created-and-served-by-the-realm-that-serves-its-creator-s-ring.md]
code: [packages/kernel/src/hosted-worker.ts, packages/kernel/src/process-manager.ts]
---

## Context

A `spawn` child's ring is served by its guest parent; blocked in `execSync` or `Atomics.wait`, the
parent serves nothing. Chromium Workbench, 2026-12-24, one run each: the parent spawns an HTTP server, then
`execSync`s a client that gives up after 3.5 s. What the handler does before it answers:

| Handler | Node 24.16.0 | main cd4ed49af | ADR-0647 |
| --- | --- | --- | --- |
| nothing, `kill()` of its own child, `new Worker()` | answers | answers | answers |
| `fs.readdirSync('.')` | answers | hangs | hangs |
| `thread.terminate()`, or awaits the `'exit'` of a thread that ends by itself | answers | answers | hangs |

A thread's end is a sync call since ADR-0647 §4: as a message it left the thread's SQLite lock held after
`await terminate()`.

## Direction

Host `spawn` children where threads are hosted (ADR-0647): the Workbench owner serves both and never
blocks. Decided 2026-12-24 as the next change after #1240. Acceptance: program `BLOCKED_PARENT`
(browser-unit `worker-thread-host.fault`), whose row now pins "no answer", gives Node's output.

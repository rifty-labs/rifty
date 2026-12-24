---
area: kernel
status: draft
title: A busy `worker_threads` thread runs up to 2 s after `terminate()` and its `'exit'`
created: 2026-12-23
why: Node stops the thread before `'exit'`; Chromium lets a Worker that never yields run on for its 2 s grace, so shared memory keeps changing after the creator was told the thread ended
sources: [docs/adr/kernel/0647-a-worker-threads-worker-is-created-and-served-by-the-realm-that-serves-its-creator-s-ring.md, docs/public/compat/process.md]
code: [packages/kernel/src/hosted-worker.ts, packages/kernel/src/worker-process.ts]
---

## Context

Thread: `for (;;) Atomics.add(cell, 0, 1)`; the creator calls `terminate()` once the cell moves and
samples it from `'exit'` on. Node 24.16.0: no change after `'exit'`. Chromium 148, two runs each:
`'exit'` after 7–13 ms, the cell moves for 2001 and 2004 ms more on main, 1993 and 1990 ms with
ADR-0647. A thread that yields stops before `'exit'` (row `worker-threads-terminate-ends-nested-worker`).

## Question

Hold `'exit'` until the realm is gone (no script-visible signal says so: ADR-0548 §Context), or cut
the thread's shared memory writes some other way? Trigger: a program that reuses a buffer a
terminated busy thread wrote to.

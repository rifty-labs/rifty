---
area: kernel
status: draft
title: A process started by a `worker_threads` thread ends with the thread
created: 2026-12-24
why: an async `spawn` child is a Worker nested in the realm that started it, so a thread's end takes it; in Node it is the process's child and lives on
sources: [docs/adr/kernel/0647-a-worker-threads-worker-is-created-and-served-by-the-realm-that-serves-its-creator-s-ring.md, docs/public/compat/process.md]
code: [packages/kernel/src/hosted-worker.ts, packages/kernel/src/process-manager.ts]
---

## Context

#1240 review, 2026-12-24, both reviewers. A thread runs `spawn(process.execPath, ['complete.cjs'])`,
posts the pid on the child's first output and calls `process.exit(7)`; the child writes a file after
550 ms.

| | Node 24.16.0 | main | #1240 |
|---|---|---|---|
| `process.kill(pid, 0)` in the thread's `'exit'` | `true` | `true` | `ESRCH` |
| the file 1.8 s later | written | absent | absent |

## Question

Goes with hosting `spawn` children where the thread's creator is served
(`kernel/nested-worker-notice-drop-residuals`, a separate PR, decided 2026-12-24): does the child then
belong to the process, not to the thread?

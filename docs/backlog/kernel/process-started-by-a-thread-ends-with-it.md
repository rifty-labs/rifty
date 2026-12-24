---
area: kernel
status: draft
title: A process started by a `worker_threads` thread ends with the thread
created: 2026-12-24
why: the host ends a `spawn` child with the realm that started it, a thread's too; in Node it is the process's child and lives on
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

Since ADR-0666 the child's Worker is the host's, so the thread's end need not take it. What holds the
child's exit code, stdio and IPC then? They are the thread's ports: in Node a pipe to a thread that
ended breaks (`EPIPE`), an inherited fd 1 lives on, and nobody reads the exit code. The host would
have to settle the pid itself.

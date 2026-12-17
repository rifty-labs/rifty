---
area: kernel
status: draft
title: Workbench close resolves before the physical stop of a running execSync child
created: 2026-12-17
why: A host can finish closing and deleting a project while an already started child still has a live filesystem view.
sources: [ADR-0531, ADR-0548, PR 858, PR 864]
code: [packages/kernel/src/process-manager.ts, packages/workbench/src/workers/owner-child-node-executor.ts, packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/workers/workbench-owner-child-vfs.ts]
---

## Context

Run a terminal Node program blocked in `execSync('node child.js')`. The child
stats `/tmp`, writes one stdout byte and stays alive. After output reaches the
owner, close the project and delete it. This child already passed admission.

Observed at the runtime/store boundary on Node 24.16.0, real worker_threads
with direct SAB RPC entries, Workbench PTY, owner mutation guard and memory VFS.
At cc80413df, `runtime.close()` then `vfs.close()` resolved. The child remained
registered when `store.deleteProject()` removed the container. With the ordinary
clock, SIGTERM settlement and retirement followed deletion.

Hold the one deferred zero-delay host callback during close. After deletion the
same Worker answered `existsSync('/tmp')` before the callback ran. Only the
Worker's `project-terminal-namespace.ts` varied. The owner stayed at cc80413df.

- Main base 0ac0506c7 (uncached view) attempted recursive mkdir. The guard
  rejected it with `ClosedHandleError: no active Workbench project owns child VFS writes`.
- cc80413df (warm view) returned false. The directory stayed absent in both runs.

`_finishTerminalIfDrained` defers finalization after projecting output.
`_killPendingCut` returns false once drained. The parent can exit first.
The probe did not exercise a browser round trip or a replacement project.

Owner — kernel Worker retirement and Workbench project close. Revisit when
changing descendant settlement or the project close barrier.

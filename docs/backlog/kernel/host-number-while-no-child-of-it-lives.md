---
area: kernel
status: draft
title: While no child of a Node host lives, the host's OS pid can go to another process of the table
created: 2027-01-01
why: "In a bare Node host with a small OS pid, children it starts later end `null SIGTERM` with a process that is not their parent"
sources: [packages/runtime-js/README.md, packages/kernel/tests/process-signals.fault.test.ts, docs/backlog/runtime-js/node-eval-work-queued-at-exit-runs.md]
code: [packages/kernel/src/process-manager.ts, packages/runtime-js/src/builtins/child_process-worker.ts]
---

## Context

#2322 review, 2027-01-01, Node 24.16.0. A bare Node host's `child_process` children have its OS pid as
their parent. The table skips that number only while a live process names it (`allocateLocalPid`). With none alive, a
process that is not the host's child can get it; the host's next children are then below it in the
table, and end with it. Two ways there:

1. `child_process` alone. The host's guest starts a process from work still run after its `process.exit()`:
   `Promise.resolve().then(() => spawn('node', ['daemon.cjs'])); process.exit(0)`, or the `spawn` after an
   `await`. The guest is gone from the table, so `daemon` has no live parent, and its children count on to the
   host's number. Node runs no such work: `runtime-js/node-eval-work-queued-at-exit-runs`.
2. The host also starts a process with `globalProcessManager.spawn('task', …)` (`@riftydev/kernel`; parent 1). `task`
   itself or a child of it gets the number.

`process.pid` supplied (`tests/integration/fixtures/host-pid/os-pid.mjs`); each row the same on main `ef7d00636f`
and with #2322:

| way | host's number | table before the end | the host's two children |
|---|---|---|---|
| 1 | 9 | `3<-2:node daemon.cjs 9<-3:node short.cjs 10<-9 11<-9` | 10, 11: `null SIGTERM` |
| 1 | 4000000 | `3<-2:node daemon.cjs 16<-4000000 17<-4000000` | 16, 17: exit 7, their own |
| 2 | 9 | `2<-1:task 9<-2:short 10<-9 11<-9` | 10, 11: `null SIGTERM` |
| 2 | 4000000 | `2<-1:task 15<-4000000 16<-4000000` | 15, 16: exit 7, their own |

The host lives in all; no cycle forms, so no `RangeError`. Pinned: `process-signals.fault.test.ts`, «known gap».

No orphan, so no gap, at host number 9: a `detached`, unreferenced child (it ends with its parent); a `sh` killed
with `SIGKILL` (its record, and its parent's number, stay while its child runs: 8, then 10).

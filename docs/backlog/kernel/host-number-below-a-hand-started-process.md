---
area: kernel
status: draft
title: A Node host's OS pid goes to a child of a process it started with ProcessManager.spawn
created: 2027-01-01
why: "A Node host that uses both `globalProcessManager.spawn` and `child_process`: its later `child_process` children end `null SIGTERM` with a process that is not their parent"
sources: [packages/runtime-js/README.md, packages/kernel/tests/process-signals.fault.test.ts]
code: [packages/kernel/src/process-manager.ts, packages/runtime-js/src/builtins/child_process-worker.ts]
---

## Context

#2322 review, 2027-01-01, Node 24.16.0. A bare Node host's `child_process` children have its OS pid as
their parent. The table skips that number only while a live process names it (`allocateLocalPid`).

1. The host starts a process with `globalProcessManager.spawn('task', …)` (`@riftydev/kernel`; parent 1), which
   has children of its own (`spawn('short', …, task.pid)`), one after another. No `child_process` child of
   the host is alive.
2. The count reaches the host's number: a child of `task` gets it.
3. The host starts two children with `child_process.spawn`: in the table they are below that child.
4. That child ends: both end with it.

`process.pid` supplied (`tests/integration/fixtures/host-pid/os-pid.mjs`), the same on main `ef7d00636f`
and with #2322:

| host's number | table before the end | the host's two children |
|---|---|---|
| 9 | `2<-1:task 9<-2:short 10<-9 11<-9` | 10, 11: `null SIGTERM` |
| 4000000 | `2<-1:task 15<-4000000 16<-4000000` | 15, 16: exit 7, their own |

The host lives in both; no cycle forms, so no `RangeError`. Pinned: `process-signals.fault.test.ts`, «known gap».

Not reached through `child_process` alone, tried at host number 9: a `detached`, unreferenced child ends with
its parent; a `sh` killed with `SIGKILL` stays in the table, its parent's number with it, while its child
runs (8, then 10); `sh -c '… &'` is `NotImplementedError`. Nothing in `packages/*/src` starts both kinds in a bare
Node host (searched, not proven).

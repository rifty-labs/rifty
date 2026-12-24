---
area: kernel
status: draft
title: What goes through an inherited stdin, stdout or stderr passes through the process it was inherited from
created: 2026-12-24
why: with `stdio: 'inherit'` a grandchild's lines are forwarded by the event loop of the process between; blocked, it holds them, and a SIGKILL of it loses them, where Node's fd is shared
user_story: As a dev whose script runner starts a server with `stdio: 'inherit'`, I want the server's last lines when I SIGKILL the runner, but lines still on their way through the runner are lost
sources: [docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-worker.ts, packages/kernel/src/hosted-worker.ts]
---

## Context

#1441 review, 2026-12-24. An outer process pipes a wrapper's stdout; the wrapper starts a grandchild
with `stdio: 'inherit'` and blocks. The grandchild's thread writes `visible` to fd 1, then a marker
file; the outer process sees the marker and kills the wrapper.

| | Node 24.16.0 | Chromium Workbench |
|---|---|---|
| SIGTERM | `visible` | `visible` |
| SIGKILL | `visible` | nothing |

`forwardWorkerStdio` copies the grandchild's output into the wrapper's own stdout, in the wrapper's
realm. A SIGTERM waits up to 1 s for descendants to settle, which lets it through; a SIGKILL does not.

Its stdin the same, before #1441 too: a wrapper is given `z` on its pipe, starts a child with
`stdio: 'inherit'` and blocks. In Node the child reads `z` at once; here when the wrapper's event loop
runs again.

## Direction

An inherited fd names its destination to the host, and the grandchild's port goes to the process that
reads it; an inherited fd 0 names the host's pipe. Open: the order against the wrapper's own writes to the same fd, which today is the
wrapper's; `'close'` of the outer child, which in Node waits for every holder of the pipe.

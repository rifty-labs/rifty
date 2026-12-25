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
Nor does any signal that ends a wrapper blocked in `execSync` (#1451, from reading, not run): that call
does not return after the signal, as in Node, so the wrapper's loop does not turn again.

The same line is lost if the wrapper, blocked while it was written, then calls `process.exit()` or
throws before its loop has turned; Node shows it. A wrapper that is not blocked loses none: the child
prints, then a file, a watch, a message or a signal ends the wrapper (6 programs × 12 runs, all shown).

Its stdin the same, before #1441 too: a wrapper is given `z` on its pipe, starts a child with
`stdio: 'inherit'` and blocks. In Node the child reads `z` at once; here when the wrapper's event loop
runs again.

## Direction

Decided 2026-12-24: after #1441 and #1090. From reading #1441 at `5fa8c538b` and #1090 at `8b5c249a3`;
nothing built or measured, line counts ±30%.

**First step: measure.** Each inherited write becomes a synchronous call to the host instead of a
message. Price it on `npm run build` with a chatty output. If dear: the child buffers and sends before
its turn of the loop ends and before it blocks.

**Shape.** What a thread's write to fd 1/2 does in #1441, for one more kind of writer:

- at `spawn` the child names to the host whose fd it took; the host resolves the owner of the real
  pipe through the whole chain of `inherit`;
- order with the wrapper's own writes: the host knows how much the wrapper has written and places the
  grandchild's write after it; the reader shows no later write before it. Browser rows hold this for
  threads;
- fd 0: the grandchild reads the host's pipe. Needs a queue of readers, today there is one;
- `'close'` of the outer child: `'exit'` at once, `'close'` when the last holder of the pipe is gone.
  Today the end of the Worker and of the lane to the parent are one step.

| Product lines | add | remove |
|---|---|---|
| name the fd, find its owner | 40 | |
| the grandchild's write through the host | 25 | 30 |
| fd 0: several readers | 60 | 110 (the read through the wrapper, `lend`) |
| `'exit'` apart from `'close'` | 70 | |
| living grandchildren pass to the host | 40 | |
| ports and terminal mode straight to the host | 45 | 60 |
| **total** | **~280** | **~200** |

Plus 6–8 rows against Node.

**#1090's border around a dead program** (`assertGuestAlive`: 30 checks in 17 files, about 100 lines
with its state in `shared-globals`, and the test of 31 ways × 16 sources) goes whole only if two more
reasons to keep the parent's Worker go:

1. `control:listening` and `control:tty-mode` frames of its child pass through the parent, which also
   settles the child's end. Counted above.
2. `spawn('sh', ['-c', …])` and `git` run in the parent's own Worker. They die of the signal with it, as in
   Node, so nothing is left to close there. An installed `npm` is a `node` child.

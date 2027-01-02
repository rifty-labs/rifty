---
area: runtime-js
status: draft
title: A port posted to a thread that ends without taking it is not closed by that end
created: 2027-01-01
why: a creator blocked in `Atomics.wait` for a `'close'` heard in another thread waits for ever when the thread it posted the other end to ends without a `'message'` listener; no real program known to do it
sources: ["audit B34 (PR #1882 review, finding 1), 2026-12-29", "Chromium probe, main 62b4e944f0, 2027-01-01"]
code: [packages/runtime-js/src/builtins/worker_threads-kernel.ts, packages/runtime-js/src/internal/message-port-ref.ts]
---

## Context

A thread's end marks over only the ends in `here` (`PortLinks.end()`, on its exit request). A port that comes by
`worker.postMessage` enters `here` when its message is given to a `'message'` listener (`give` in `kernelThreadPort`);
one still waiting there, or sent before `parentPort` exists, does not. Its other end then hears only from the creator,
when that one handles the thread's exit: blocked, it never does. Ports the thread starts with (`workerData`,
environment data) are taken before its program runs since B34.

Repro, `reference/posted-port-unread-at-thread-exit/` (`node main.cjs`):

| Case | Node 24.16 | rifty COI (Chromium) |
|---|---|---|
| thread holds `parentPort`, no listener | `posted-unheard ok` | `timed-out` (4 s) |
| thread never touches `worker_threads` | `posted-empty ok` | `timed-out` (4 s) |

Unblocked, the creator closes the pair at the thread's `'exit'`: later than Node, not lost.

A fix takes the end at the IPC receipt, before any listener, and gives it up when the message is given or dropped:
state for "received, not given", kept also before `kernelThreadPort` exists. More than one point; it moves when a
port's other end hears of the thread's end, so the rows of `port-between-threads-programs.ts` and the Node race of
`'close'` and `'exit'` (2–5 % `exit,close` in Node, 150 starts) bound it.

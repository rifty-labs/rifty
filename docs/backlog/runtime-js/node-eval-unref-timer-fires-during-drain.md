---
area: runtime-js
status: draft
title: same-realm child's unref'd timer fires while its loop confirms idle
created: 2026-11-18
why: Node exits as soon as only unref'd handles remain; a same-realm child keeps its loop a host turn longer and runs them.
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/timers.ts]
---

## Context

Owner: runtime-js. Trigger: the next change to the same-realm child's loop (`child_process-exec.ts`
`holdsLoop`), or a program that leaves effects from an `unref()`'d timer in such a child.

The shared keepalive (COI Workbench, no-COI commands and `runBin`, the isolate) holds unref'd timers
back since #935: a timer due once the loop went idle parks (`timers.ts` `#parks`,
`event-loop-keepalive.ts` `loopIdleSince`) and runs only if the loop is held again; parity
`timers/unref-at-idle`, isolate corpus `unref-timer-*`.

A same-realm child's timers live in their own scope (`createTimerScope(child)`); its loop is
`holdsLoop()` (timers, immediates, children, stdin, submitted I/O, IPC), confirmed by
`drainGuestMicrotasks()`, one host turn. `#parks` skips child scopes. Node v24.16.0, 2026-12-24:
a parent spawning `node u.cjs` with
`setTimeout(f, 0).unref(); setInterval(g, 1).unref()` (`g` clears itself) prints nothing; the
same-realm child prints from both, 10/10 runs on the #935 branch (parity `cjs` case, probe).
2026-12-16: `setTimeout(() => process.exit(42), 0).unref()` exits 42 (Node 0).

Fix shape: the child's loop needs what the keepalive keeps — the loop time it went idle in, parked
timers that run when it is held again or when it ends — fed by every `holdsLoop` input, not only
the timer count.

## Challenge

challenge: 2026-11-18 — finding capture; no premise critic (README §Challenge)

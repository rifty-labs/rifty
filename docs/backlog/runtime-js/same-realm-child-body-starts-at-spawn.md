---
area: runtime-js
status: draft
title: The body of a same-realm child runs at `spawn`, ahead of its parent's ticks and promise jobs
created: 2027-01-02
why: a parent that ends its child at once still gets a file the child writes and its output, where Node has not started the program
sources: [docs/public/compat/process.md, tests/browser-unit/same-realm-early-start.spec.ts, docs/backlog/runtime-js/child-lifecycle-gaps.md, "PR #2309 and its review", "B44 sweep early-ends.js, out of tree (evidence b44-pipe)"]
code: [packages/kernel/src/process-manager.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

B50. Chromium, SDK `createSandbox` without `toolchain` (the child runs in its parent's realm); the in-process form of the same property:
`child-lifecycle-gaps` («`child.kill('SIGTERM')` in the turn of the `spawn`»). A child that writes a file, prints to its `'pipe'` stdout
and stderr and waits, ended by its parent; `spawn`, `fork` and `execFile`; Node v24.16.0, main `ed02364895`. Two sources: browser-unit
`same-realm-early-start` (126 rows, one run each, beside Node) and sweep `early-ends.js` (the same cells, 20 runs a cell and side):

| ended by × when | Node | main | with B44 (pipe only) |
|---|---|---|---|
| `kill()`, `kill('SIGINT')`, `kill('SIGKILL')` × at once, tick, promise job, `queueMicrotask`, `'spawn'` | no output, no file | no output, the file | output, the file |
| `process.kill(pid)`, `abort()` × tick, promise job, `queueMicrotask`, `'spawn'`; a `signal` aborted before `spawn` | no output, no file | no output, the file | output, the file |
| `process.kill(pid)`, `abort()` × at once | no output, no file | as Node | as Node |
| all five × `setImmediate`, `setTimeout` 0 and 5 ms; `timeout: 1` | no output, no file in 19–20 of 20 (a race with the program's start: `fork`, `SIGKILL` at 5 ms, 1 of 20 ran) | output, the file | output, the file |

`execFile` lets go of the pipes at its signal's `AbortError`, so with `abort()` of the second line its output arrives on neither side.
Status, signal and `AbortError` are Node's in all 126. On main the output was lost where it is absent (B44), so 67 cells looked like Node's.

## Question

Which moment of start gives Node's answer in the rows before the first macrotask, and what in a parent relies on the body having run
already (`child_process-exec.ts` installs a fork's IPC listener ahead of an immediate `send`)?

---
area: runtime-js
status: draft
title: The body of a same-realm child runs at `spawn`, ahead of its parent's ticks and promise jobs
created: 2027-01-02
why: a parent that ends its child at once still gets the child's effects and files, where Node has not started the program
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/child-lifecycle-gaps.md, "closed PR #2349 (the runs)"]
code: [packages/kernel/src/process-manager.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Chromium, SDK `createSandbox` without `toolchain` (the child runs in its parent's realm). The kernel starts the body in the microtask after
`spawn` (`process-manager.ts`). A child that writes a file, prints and waits, ended by its parent; 20 runs per cell and side,
Node v24.16.0, main `d6488c5f3f`, 2027-01-02; `spawn`, `fork` and `execFile` alike but for the note:

| ended by × when | Node | main |
|---|---|---|
| `kill()`, `kill('SIGINT')`, `kill('SIGKILL')` × at once, tick, promise job, `queueMicrotask`, `'spawn'` | no output, no file | the file; its output is lost (`same-realm-child-fatal-report-browser`) |
| `process.kill(pid)`, `abort()` × tick, promise job, `queueMicrotask`, `'spawn'`; a `signal` aborted before `spawn` | no output, no file | the file; its output is lost |
| `process.kill(pid)`, `abort()` × at once | no output, no file | as Node |
| all five × `setImmediate`, `setTimeout` 0 and 5 ms; `timeout: 1` | no output, no file | the file and the output |

Note: `execFile` lets go of the pipes at its signal's `AbortError`: no output from `abort()` of the second line, lost or not.
Status, signal and `AbortError` are Node's in all 126. Node's side of the last line races the start of the program (1 run in 20 on a busy machine).

In-process the same start: `child-lifecycle-gaps` (`child.kill('SIGTERM')` in the turn of the `spawn`).

## Question

Where does a same-realm child's body start so that a parent's ticks, promise jobs and `'spawn'` come first, and what ends a child the
parent kills from a timer before its program has run (the last line)?

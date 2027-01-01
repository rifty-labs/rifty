---
area: runtime-js
status: draft
title: The body of a same-realm child runs at `spawn`, ahead of its parent's ticks and promise jobs
created: 2027-01-01
why: a parent that ends its child at once still gets the child's effects, files and output, where Node has not started the program
sources: [docs/public/compat/process.md, "PR #2309 and its review", docs/backlog/runtime-js/child-lifecycle-gaps.md]
code: [packages/kernel/src/process-manager.ts, packages/runtime-js/src/builtins/child_process-exec.ts, tests/browser-unit/same-realm-exit-output.spec.ts]
---

## Context

B50. Chromium, SDK `createSandbox` without `toolchain` (the child runs in its parent's realm). The kernel starts the body in the microtask after
`spawn`; a Node program starts tens of ms later. A child that writes a file, prints and waits, ended by its parent; 20 of 20 runs per cell on
each side, Node v24.16.0, main `821a0b47a`; `spawn`, `fork` and `execFile` alike but for the note:

| ended by × when | Node | main | with B44 (PR #2309) |
|---|---|---|---|
| `kill()`, `kill('SIGINT')`, `kill('SIGKILL')` × at once, tick, promise job, `queueMicrotask`, `'spawn'` | no output, no file | no output, the file | output, the file |
| `process.kill(pid)`, `abort()` × tick, promise job, `queueMicrotask`, `'spawn'`; a `signal` aborted before `spawn` | no output, no file | no output, the file | output, the file |
| `process.kill(pid)`, `abort()` × at once | no output, no file | as Node | as Node |
| all five × `setImmediate`, `setTimeout` 0 and 5 ms; `timeout: 1` | no output, no file | output, the file | output, the file |

Note: `execFile` lets go of the pipes at its signal's `AbortError`, so with `abort()` of the second line its output arrives on neither side.
Status, signal and `AbortError` are Node's in all 126. On main the output was lost where it is absent (B44), so 67 cells looked like Node's.

Done when the 126 rows of browser-unit `same-realm-exit-output` («has run its body by then») answer as Node, or as many as a start put off to a
macrotask can: the last line of the table needs more than that. Not looked into: what in a parent relies on the body having run
(`child_process-exec.ts` installs a fork's IPC listener ahead of an immediate `send`).

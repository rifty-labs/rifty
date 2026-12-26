---
area: runtime-js
status: draft
title: A worker thread and its children do not know that fds 1 and 2 are the terminal
created: 2026-12-26
why: "In a terminal, `tty.isatty(1)` is `false` in a `worker_threads` thread and in a child it starts with `stdio: 'inherit'`; Node says `true`. A CLI that prints from such a child loses its colours and width."
user_story: "As a developer, I want a tool that runs its work in a thread to see my terminal, but it takes the output for a pipe."
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md]
code: [packages/runtime-js/src/builtins/child_process-worker.ts, packages/runtime-js/src/builtins/worker_threads-kernel.ts, packages/runtime-js/src/builtins/process.ts]
---

## Context

#1629 review, 2026-12-26, Chromium Workbench terminal against Node 24.16.0 under a PTY, fds 1 and 2:

| Where | `fs.fstatSync(fd).isCharacterDevice()` | `tty.isatty(fd)` |
|---|---|---|
| a thread | `true` in both | Node `true`, rifty `false` |
| a thread's child, `stdio: 'inherit'` | `true` in both | Node `true`, rifty `false` |
| the program's child, `stdio: 'inherit'` | `true` in both | `true` in both |

`isatty` is as it was before #1629, which gave threads the first column. A thread's launch carries
`outputs` and no terminal: no size, no resize, no raw mode, so `childTerminalOf` has none to pass on.

## Direction

The thread's launch carries its process's terminal (size, resize, mode) and `TTY_FDS` for 1 and 2; its own
`process.stdout.isTTY` stays `undefined`, as in Node.

## Acceptance

The table's lines give Node's answers in a browser row, a thread's child also Node's `process.stdout.columns`
after a resize.

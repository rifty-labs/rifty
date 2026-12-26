---
area: shell
status: draft
title: "`kill` started as a program takes every signal the shell's `kill` takes"
created: 2026-12-24
why: "`spawn('kill', ['-9', pid])` reaches a second `kill` that knows only `-USR2`; at the terminal `pgrep -f x | xargs kill` and `env kill <pid>` find none"
sources: [docs/public/compat/shell.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-machine.ts, packages/shell/src/job-builtins.ts]
---

## Context

Two of them: the shell's builtin (`job-builtins.ts`, over `ProcessManager.signal`) and `runKill` in
`child_process`, made for nodemon. Linux has two as well (bash's and procps' `/bin/kill`), with one
signal table and one kill(2). Replace `runKill` by a program over the same call, with procps' texts
(`kill: (99999): No such process`). `spawnSync` reaches machine programs since #1054:
`spawnSync('kill', ['-0', pid])` is a named refusal with status 1, Node gives 0.

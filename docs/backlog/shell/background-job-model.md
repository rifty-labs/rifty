---
area: shell
status: draft
title: Job control beyond `cmd &` and `jobs`
created: 2026-06-08
why: "`cmd &` runs the whole list as a job in the terminal, but `fg`, `bg`, `wait`, `kill %1`, `$!` are missing, a job of a `sh -c` or npm line ends with the line, and no-COI project commands refuse `&`"
user_story: As a developer at the rifty shell prompt, I want `node server.js & sleep 1; curl localhost:3000; kill %1` to work, but today only `&` does.
sources: [ADR-0089, ADR-0418, docs/public/compat/shell.md]
code: [packages/shell/src/shell.ts, packages/workbench/src/glue/run-nested-shell-command.ts]
---

## Context

On Linux a job outlives the `sh -c` that started it; here a nested `Shell` is disposed at the end of
its line and aborts what still runs. Outliving needs an owner for the process after its shell is
gone (`kernel/server-shaped-worker-process-lifecycle`). Its own ADR when taken up.

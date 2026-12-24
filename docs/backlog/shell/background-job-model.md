---
area: shell
status: draft
title: Job control beyond `&`, `jobs`, `kill` and `wait`
created: 2026-06-08
why: "`fg`, `bg` and Ctrl+Z are missing, a job of a `sh -c` or npm line ends with the line, and no-COI project commands refuse `&`"
user_story: As a developer at the rifty shell prompt, I want `fg` to bring back the server I started with `&`, but today I can only `kill` it.
sources: [ADR-0089, ADR-0418, docs/public/compat/shell.md]
code: [packages/shell/src/shell.ts, packages/shell/src/jobs.ts, packages/workbench/src/glue/shell-processes.ts, packages/workbench/src/glue/run-nested-shell-command.ts]
---

## Context

On Linux a job outlives the `sh -c` that started it; here a nested `Shell` is disposed at the end of
its line and aborts what still runs. Outliving needs an owner for the process after its shell is
gone (`kernel/server-shaped-worker-process-lifecycle`). Its own ADR when taken up.

A process group (`kill -- -<pid>`, Ctrl+C to a whole job) is the kernel's: none yet.

`sh -c 'sleep 9 & kill $!; sleep 1; wait $!'` prints `Terminated`; dash prints it only when no command
between the two saw the job end.

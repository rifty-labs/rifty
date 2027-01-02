---
area: kernel
status: draft
title: "A `sh` of rifty outlives SIGPIPE and SIGUSR1, which dash dies of"
created: 2027-01-01
why: "SIGPIPE or SIGUSR1 to a program's `sh -c` line leaves the sh running: its next command runs, where dash is gone"
sources: [tests/integration/shell-command-in-child-sh.parity.test.ts, tests/integration/fixtures/shell-command-in-child-sh.json]
code: [packages/kernel/src/process-signals.ts]
---

## Context

A program runs `sh -c 'git commit -q -m second; echo st=$?'` (or with `trap 'echo trapped' INT`) and
sends SIGPIPE or SIGUSR1 to the line's group while git's hook runs. Live dash 0.5.12 dies of either
(the default action), so does git 2.53: `ended SIGPIPE`, no commit. rifty's sh goes on:
`st=1`, or `on` under the trap. No commit either way: git lives on too (`shell/git-hook-signals-in-a-program-sh`), the hook
of these rows fails by itself.

The kernel's default for a process with no listener is Node's (`IGNORED` in
`process-signals.ts`: SIGPIPE, SIGXFSZ, SIGUSR1 besides Linux's own), and a `sh` started through
`child_process` is such a process. The four rows are declared in the parity file above (the two
signals × with and without an INT trap); red there = fixed. Owner: the kernel's signal delivery.

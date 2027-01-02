---
area: shell
status: draft
title: "The rest of the signals end, stop or spare git and npx as they do live"
created: 2027-01-01
why: "`kill -TSTP` to a job is refused, and a job of npx dies of a SIGUSR1 that opens live node's debugger"
sources: [tests/integration/shell-command-signals.parity.test.ts, tests/integration/fixtures/shell-command-signals.json]
code: [packages/shell/src/foreground-sh.ts, packages/shell/src/commands/_timeout.ts, packages/shell/src/job-builtins.ts]
---

## Context

The table: every name of `SIGNALS` × `git commit` over a hook, `npx tool` × to the line's group, from
`timeout --foreground --preserve-status`, by `kill` to the job's pid × the program catches it or not. 348 readings of
git 2.53.0, npm 11.21.3, bash 5.3.9, GNU timeout 9.4 (`tests/integration/live-tools`). rifty differs in 91 (`differs` of the fixture), each as on main 77e867be0e: 20 of git's 174, 71 of npx's. Of
npx's, 42 are one gap, `npx-after-a-key`: it answers by its program's status. The rest:

| | live | rifty | rows |
|---|---|---|---|
| `kill -s TSTP\|TTIN\|TTOU` to the job; `timeout -s` one of them, over git and over npx | goes on (an orphaned group is not stopped) | named refusals `shell.kill.…`, `shell.timeout.-s …`; from `timeout` the command is not started | 24 |
| TSTP, TTIN, TTOU to the group, npx's program does not catch it | goes on, as above | the program dies of it, 128+n | 3 |
| CHLD, CONT, URG, WINCH from `timeout`, the program catches it | `timeout --foreground` signals its child alone: the program never hears it | it hears it, exits 0 | 8 |
| PIPE, USR1 to npx's job, its group, from `timeout` | npx is a node: it lives on, `9`; to the group its `sh` dies, npx ends with 1 | the job dies; to the group and from `timeout` the program's own status | 10 |
| INT, QUIT to git's job | a job of `bash -c` ignores them | the job dies, as an interactive bash's | 4 |

Not read by the table: where a stop signal ends git's hook in rifty, git adds `error: … died of signal 20` (21, 22);
live the hook lives on. Same status, same commit.

Not in the table: SIGKILL and SIGSTOP. No process answers them, and GNU `timeout --foreground` sends no CONT after a
STOP: the line stays stopped.

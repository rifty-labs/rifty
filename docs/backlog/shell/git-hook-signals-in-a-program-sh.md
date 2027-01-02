---
area: shell
status: draft
title: "git over its hook gets the signals of a program's `sh -c` as a process of its own"
created: 2027-01-02
why: "Ctrl-C over a program's `sh -c` that traps INT and runs `git commit` makes the commit when the hook's program catches the key"
user_story: "As a user whose release script runs `git commit` in a `sh -c`, I want Ctrl-C during the hook to stop the commit, but today it is made."
sources: [tests/integration/shell-command-in-child-sh.parity.test.ts, tests/integration/fixtures/shell-command-in-child-sh.json, docs/backlog/shell/reference/a33-signal-readings.md, https://github.com/rifty-labs/rifty/pull/2331, https://github.com/rifty-labs/rifty/pull/2304, https://github.com/rifty-labs/rifty/pull/2247]
code: [packages/shell/src/foreground-sh.ts, packages/shell/src/commands/_git-hooks.ts, packages/shell/src/child-shell.ts, packages/runtime-js/src/builtins/child_process-under.ts]
---

## Context

PR #2304 (`inGroup`): git over its hook dies of a signal the line's *foreground* gives the hook. A `sh` that is a
process of the machine's has no such foreground: a program's `sh -c` or `bash -c` (`child_process`, in-process, COI and
without it), a `#!/bin/sh` file typed at the terminal (a Worker). The kernel signals processes, and git is none there.

Parity rows, live git 2.53.0, bash 5.3.9, dash 0.5.12, Node 24.16.0: 214, rifty differs in 109 (`differs` of the
fixture; a row turns red when its answer changes, either way). 67 are this record's, in 44 of them rifty makes a commit or a
push git does not:

| | live | rifty |
|---|---|---|
| INT to the group, `trap … INT` in the sh, a bash hook whose program exits 0 of it (pre-commit, commit-msg; pre-push) | git dies, `st=130`, no commit, no push | **the commit, the push is made** |
| INT to the `sh`'s pid alone, a bash hook that `exec`s its program | the hook hears nothing; the sh dies, or its trap runs | the hook's program hears it: the `exec` took the sh's place (`globalProcessManager.replaced`). It exits 0: **the commit is made** |
| a signal to git's pid | git dies, `128+n` | there is no git in the table: `process.ppid` of the hook is the `sh` |
| `spawn('git', ['commit'])`: INT to its pid, the same hook; INT to its group, a bash hook with an INT trap of its own | git dies, no commit | the hook has git's process: its program or its trap takes the signal, **the commit is made** |
| a bash pre-commit that does `kill $$`, git in a `sh -c` | the hook dies, no commit | `No such process`, it goes on: **the commit is made** |

A bash hook whose `exec` is not its own (`sh -c 'exec node h.cjs'`) reads as live for INT to the
`sh`'s pid. Under `spawn('git', …)` `runHook` drops
`replaces` from git's context but keeps `process.replace`: so the hook's bash takes git's process; its `kill $$` ends git
(live: git exits 1; no commit in either).

14 differ by a word alone: rifty reports a hook that died of INT or QUIT (`error: … died of signal 2`, in a push `failed to push
some refs` too), git 2.53 says nothing of INT, QUIT and PIPE, `trap '' INT` or not: record `git-hook-died-of-int-quit-pipe-told`
(A60; done in `34220d11de` of the reference branch). Its fix leaves the 2 pre-push rows off by `failed to push some refs`: git
writes it for any failed pre-push, live git itself died of the group's INT there. 28 are other records' (the end of this one).

Random lines (shell form × hook × program × signal × to whom), the product of this record: 320, 97 differ; in 8 rifty
commits where git does not, in 13 the other way: 11 a signal to the `sh`'s pid
alone, where the live git goes on without it, 2 to the group over `timeout`, whose git is in a group of its own.

## Three designs, each broke lines that are right today

Review of PR #2331: five rounds, five blockers. The code of the last: branch `t3/a33-step2-reference`.

1. **git a kernel record (`waitingCommand`), every program of a child sh started through the new path.** Broke:
   `timeout` over git no longer told git (right since #2304); with no git in the line, `bash -c './start.sh'` with `exec node srv`:
   `child.kill()` did not reach the server; `exec git commit` had one process more than live.
2. **The new path only under `inGroup`; bashes of this realm numbered past the machine's pids, `kill` looking there
   after the kernel's table.** The numbers began anew in each `sh`: a restart script with `kill "$(cat app.pid)"` killed
   itself by the pid file of its last run.
3. **Numbers and `kill` as on main; a bash hook has the pid of git's record.** Now `$$` names a process: `trap 'kill -- -$$'
   EXIT` in a pre-commit → `NotImplementedError('shell.kill.group')`, no commit (live and main: `No such process`, commit); `kill $$`
   in a post-commit → `st=143` (0); INT to `$$` from a child of a hook that traps or ignores it → no commit (commit).

What held in the third: no git in the line = main (444 lines about pids, 384 others, 361 of them
signalled, 156 about pids under COI); git with no signal, its hook sending none to its own `$$`, = main (72); of the table above the first three lines, and INT to a
spawned git's pid. Not its INT to the group under a hook's own trap: that bash listens in git's process (`runShellProcess`).

## Next attempt

Start: the reference branch with `replace: false` for git's record in `inGroup` (`foreground-sh.ts`), so that a hook's bash keeps
its number of today. By reading it takes back the three of design 3, and leaves the table's last line and the hook's own trap in
a spawned git. Not run.

Measure before any review, three columns (the change, #2304, main) against live:

- lines without git: the change = main, to the number. Forms: `$$`, pid files over two `sh -c`, `kill`, EXIT traps, nested shells, `exec`;
- hooks: all four of a commit and pre-push; a signal from the hook itself, from its child program, to `-$$`;
- count by end, status and commit apart. «Main as live word for word» hid all of design 3's: `kill: (2)` is never live's text;
- each set red on a known bad tree first. The rows that guard are in the parity file: `its $$`, `the pid file of an earlier one`, `and its $$`.

Generators, tables and the reviews: `/home/user/rifty-manager/evidence/A33/review-step2/` on the manager's machine (`gen-sweep.py`, `gen-pid.py`,
`cmp-parts.py`, `sweep-*.txt`). The COI and no-COI specs are in the reference branch.

Not here: `sh` and SIGPIPE, SIGUSR1 (`kernel/sh-outlives-pipe-and-usr1`); a hook's bash after a key (`bash-child-after-a-key`); a
killed `sh` or `bash`, a nested bash's `$$` (`runtime-js/killed-sh-gaps`); git killed with no hook (`killed-git-goes-on`).

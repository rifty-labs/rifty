---
area: shell
status: draft
title: "`kill -INT` to a `sh` running `git commit` reaches the hook's program, not the `sh`"
created: 2027-01-01
why: "`kill -INT` to a `sh` running `git commit` goes to the hook's program: the commit is made, the trap does not run"
sources: [docs/backlog/shell/reference/a33-signal-readings.md, https://github.com/rifty-labs/rifty/pull/2247]
code: [packages/shell/src/commands/_git-hooks.ts, packages/shell/src/foreground-sh.ts, packages/runtime-js/src/builtins/child_process-under.ts]
---

## Context

A program runs `sh -c 'git commit -q -m next; echo st=$?'` (or with `trap 'echo t' INT`), the
`pre-commit` hook is `#!/bin/bash` with `exec node h.cjs`, and the program signals the `sh`'s pid
alone (`kill(pid, 'SIGINT')`) while the hook runs. Readings in the reference file, main `2d2a9d4be3`:

| line | live dash, git 2.53 | rifty |
|---|---|---|
| no trap, `h` exits 0 of INT | `sh` dies of SIGINT, no commit (the hook is not signalled; it fails) | `h` hears it, `st=0`, **commit made** |
| `trap 'echo t' INT`, same | `t`, `st=1`, no commit | no `t`, `st=0`, **commit made** |
| no trap, `h` without a listener | `sh` dies of SIGINT | the hook dies of it, `st=1`, the `sh` lives |
| `trap 'echo t' INT`, `h` without a listener | `t`, `st=1` | no `t`, `st=1` |

With the hook `#!/bin/bash` + `sh -c 'exec node h0.cjs'` (the `exec` not bash's own) rifty reads as live.

Not traced to the line. The rows read as the `sh`'s kernel process being marked replaced by the hook's
program (`globalProcessManager.replaced`, from a child started with `replaces`), so its pid is the program's
from then on. The review of PR #2247 (B43) named one path for `spawn('git', …)`: `runHook` drops `replaces`
from git's context but keeps `process.replace`, so the hook's bash takes git's process as its own. Here git is
not alone on its line, and the reading is the same.

A33's rule (git dies of the signal the line's foreground gave its hook) leaves these rows as they are: no
foreground signal is involved.

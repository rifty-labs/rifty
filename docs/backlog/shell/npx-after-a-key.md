---
area: shell
status: draft
title: "npx dies of the signal its program got, as npm's does"
created: 2027-01-01
why: "after Ctrl-C `npx tool && next` runs `next` when `tool` catches the key and exits 0"
user_story: "As a user who stops `npx tool && npm publish` with Ctrl-C, I want the line to end, but today it goes on when `tool` cleans up and exits 0."
blocked_by: [shell/bash-child-after-a-key]
sources: [tests/integration/shell-command-group-signal.parity.test.ts, tests/integration/shell-command-signals.parity.test.ts, docs/backlog/shell/bash-child-after-a-key.md, https://github.com/rifty-labs/rifty/pull/2304]
code: [packages/shell/src/commands/npx.ts, packages/shell/src/foreground-sh.ts]
---

## Context

npm 11.21.3's npx is a node that waits for its program: a signal to the line's group ends it, `128+n`, whatever the program
makes of it (INT under `trap '' INT` too; not PIPE, USR1 and the signals that stop or do nothing). rifty's answers by
the program's status: 0 for a program that caught the key. `git` over a hook has the rule (`inGroup`).

PR #2304 had npx under the same rule and took it out: lines right on main went wrong, in three ways.

| line, the program catches the key | live and main | with the rule |
|---|---|---|
| `sh -c "trap '' INT; git commit …"`, a bash hook `trap '…; exit 0' INT; npx tool` | `st=0`, the commit is made | `st=1`, no commit |
| the same over a hook `exec npx tool` | no word | `error: … died of signal 2` |
| typed `npx tool \| npx tool`, `tool` exits 130 | the second one starts (whether it says a word before the key is a race, live) | not started (the status: right with the rule, wrong on main) |

The first two: live the hook's bash hears the key, rifty's is deaf there (`bash-child-after-a-key`), and main was right by
npx's 0. So: a PR of its own, after that bash is mended. The third: stages run one after another.

The rows are declared in both tests (`differs` of their fixtures) and turn red when npx changes.

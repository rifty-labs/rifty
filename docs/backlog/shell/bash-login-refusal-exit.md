---
area: shell
status: draft
title: "A refusal of a login bash's file skips the EXIT its profile set"
created: 2026-12-31
why: "The profile has run by then: a lock file it made and its EXIT would remove stays."
sources: [docs/public/compat/shell.md, bash 5.3.9]
code: [packages/shell/src/bash-login.ts, packages/shell/src/runner.ts, packages/shell/src/traps.ts]
---

## Context

`~/.bash_profile`: `echo in > lock; trap 'echo trap $?; rm lock' EXIT`; the file `f`: `declare -A x`, which bash runs
and rifty refuses. Rows of `packages/shell/tests/bash-program.test.ts` ("a refusal skips the EXIT set before it"):

| | bash 5.3.9 | rifty |
|---|---|---|
| `bash -l f` | 0, `trap 0`, no `lock` | refusal, 1, `lock` stays |
| the same two lines, then `. ./f` | 0, `trap 0`, no `lock` | refusal, 1, `lock` stays |

Before #2238 `bash -l f` was refused before the profile ran: no `lock` was made (probe of `208a093773`, no test row).
A syntax error in `f` does run EXIT, as in bash (row in the same file).

Tried in #2238 and taken out: running EXIT, then telling the refusal. `Runner.run` awaited the opening of the file
on every line of every shell. A line's first command must start in the same turn as `Shell.run()`: a turn later, an
abort or `dispose()` that follows at once finds no command to end (`shell-signal`, `cancel-output.fault`,
`process-exit`, `run-nested-shell-command`, `run-foreground-child` tests red). Only a shell with a file to open may wait.
`trap 'exit 0' EXIT` must not turn the refusal into 0, nor a profile's `exec 2>/dev/null` hide it, nor a refusal in
EXIT replace it. A second version that keeps to this, tests green, not reviewed: `reference/bash-login-refusal-exit.patch`
(on `006956635a`).

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)

---
area: shell
status: draft
title: "git says nothing of a hook that died of INT, QUIT or PIPE, as git 2.53"
created: 2027-01-02
why: "rifty adds `error: .git/hooks/<hook> died of signal 2` (3, 13) to stderr where git 2.53 is silent. Status and commit as in git"
sources: [tests/integration/shell-command-group-signal.parity.test.ts, tests/integration/fixtures/shell-command-group-signal.json, tests/integration/shell-command-in-child-sh.parity.test.ts, tests/integration/fixtures/shell-command-in-child-sh.json]
code: [packages/shell/src/commands/_git-hooks.ts]
---

## Context

`runHook` (`_git-hooks.ts:180`) writes `error: <hook> died of signal N` for any signal that ended the hook. git 2.53's
`wait_or_whine` (`run-command.c`) writes it for none of SIGINT, SIGQUIT, SIGPIPE, `trap '' INT` around git or not; for
the others it does. S4: one line of stderr more; exit code and commit unchanged.

git 2.53.0 live (review of #2331, step 2): a `pre-commit` whose program, node or bash, dies of the signal; `git
commit`'s stderr and status. rifty: by the code, and the declared rows below (INT, QUIT):

| signal | git 2.53.0 | rifty main |
|---|---|---|
| INT, QUIT, PIPE; INT under `trap '' INT` | nothing, 1 | `error: .git/hooks/pre-commit died of signal 2` (3, 13), 1 |
| HUP, KILL, USR2, ALRM, TERM (also under `trap '' INT`) | `error: .git/hooks/pre-commit died of signal N`, 1 | the same |

A node hook does not die of USR1 (Node's debugger opens); a bash one does, and git tells of it (10).

Declared rows: on main one, `npx: trap '' INT, git commit, pre-commit exec npx, hdef` in
`fixtures/shell-command-group-signal.json` (live `UP` alone, rifty `UP` and the line). 14 more in
`fixtures/shell-command-in-child-sh.json`; its record `git-hook-signals-in-a-program-sh` counts them as this task's.
12 are off live by this line alone. 2 (`pre-push … under a sh with an INT trap`) add `error: failed to push some
refs`: git 2.53 writes it for a pre-push that fails (exit 1 too), and live there git itself died of the group's INT,
that record's gap; after the fix they stay off by that line. 4 more rows of that fixture carry the line beside a gap of
that record (`pre-commit bash exec hdef`, INT to the group, the `sh` or the command). The hunk below alone turns 19
rows red (run 2027-01-02: 18 of 214 and 1 of 140): 13 `differs` entries go, 6 are declared anew. Row 2 of
`npx-after-a-key`'s table, the word #2304's rule for npx would add, goes too (as in `34220d11de`).

## Fix

Known, not merged: reference branch `t3/a33-step2-reference` (head `463f4eab71`), commit `34220d11de` — a set
`UNTOLD` of the three in `_git-hooks.ts`, `if (signal && !UNTOLD.has(signal))` (~4 lines). That commit carries A33
step 2 as well; take the hunk of `runHook` alone. Red rows first, from a recording of git 2.53
(`tests/integration/live-tools/record.sh`): the hook dead of each of INT, QUIT, PIPE, TERM, HUP, KILL, with `trap ''
INT` and without. An earlier take of step 2 (`b2eb781c7c`) kept silent of INT alone and only where git hears it;
review round 1 of #2331 showed git silent of all three, under `trap '' INT` too.

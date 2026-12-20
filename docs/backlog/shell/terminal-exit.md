---
area: shell
status: draft
title: "`exit` typed at the terminal refuses; a real interactive shell ends its session"
created: 2026-12-19
why: "a user typing `exit` (or `exit 3`) in the Workbench terminal gets `NotImplementedError('shell.builtin')`, status 1, the terminal stays; bash/dash end the session with the operand or the last status"
user_story: As a user in the Workbench terminal, I want `exit` to end the shell as in a real terminal, but today it prints a refusal and nothing ends.
sources: [packages/shell/tests/sh-line-exit.test.ts, packages/workbench/src/workbench/project-terminal.ts, docs/public/compat/shell.md]
code: [packages/shell/src/tokenize.ts, packages/shell/src/shell.ts]
---

## Context

Observed (PR t3/sh-line-exit): the terminal's `Shell` (no `shName`) refuses `exit` before the line
runs — `assertSimpleCommands`, `MISSING_BUILTIN_NAMES`. Pinned: `sh-line-exit.test.ts` «the typed
terminal line still refuses exit». Through the Workbench project terminal API the run rejects with
that message (`ProjectTerminalRun.exited`), and the project's close then fails reporting it
(observed in a browser-unit probe, `tests/browser-unit/npm-terminal.spec.ts` harness, any line
refused before it runs). A `sh -c` line's `exit` (npm scripts, `child_process`, a typed `sh -c`) runs as
dash's since that PR. Interactive bash/dash: `exit [n]` ends the session, status `n` or the last
status. Dedup: no item covers it (`terminal/ctrl-d-eof-line-discipline` is the line editor's EOF;
`terminal/hangup-sighup-delivery` the reverse direction).

## Question

What does "the session ends" mean in the Workbench — the terminal tab closes, the run's
`exited` resolves and a new shell starts, or the host is told? Until decided, the refusal stays.

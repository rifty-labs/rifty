---
area: shell
status: draft
title: "`case`, functions, `[[ … ]]` and `time` run in a line"
created: 2026-12-23
why: a line with `case`, `select`, a function, `[[ … ]]` or `time` is refused by name (`shell.compound-command`) where bash runs it
user_story: As an agent in a rifty project, I want `case "$1" in build) …;; esac` and `f() { …; }; f` to run, but today the line throws `NotImplementedError`.
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, docs/public/compat/shell.md]
code: [packages/shell/src/script-syntax.ts, packages/shell/src/runner.ts]
---

## Context

bash's readings: fixture rows `compound-case`, `compound-select`, `compound-time`, `compound-double-bracket`, `compound-function-*`. `case` runs in
sh files already on the same runner. Functions bring `return`, `local`, `shift` (`Jump` in
`shell-state.ts` carries `break`/`continue` already).

With functions: `sh -c '…' _ a b` gives the line its `$0`, `$1`…, `$@` and `shift` (today a named
refusal), so `find … -exec sh -c 'cmd "$1"' _ {} \;` and `xargs sh -c '…' _` run.

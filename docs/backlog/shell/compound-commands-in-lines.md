---
area: shell
status: draft
title: Loops, `case`, functions, `[[ … ]]` and `time` run in a line
created: 2026-12-23
why: a line with `for`, `while`, `until`, `case`, `select`, a function, `[[ … ]]` or `time` is refused by name (`shell.compound-command`) where bash runs it
user_story: As an agent in a rifty project, I want `for f in src/*.js; do node --check "$f"; done` to run, but today the line throws `NotImplementedError`.
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, docs/public/compat/shell.md]
code: [packages/shell/src/script-syntax.ts, packages/shell/src/runner.ts]
---

## Context

bash's readings: fixture rows `compound-for`, `compound-while`, `compound-until`, `compound-case`,
`compound-select`, `compound-time`, `compound-double-bracket`, `compound-function-*`. `case` runs in
sh files already on the same runner. Needs `break`/`continue`/`return` as control flow of `Runner`
and Ctrl+C between iterations of a loop whose body starts no program.

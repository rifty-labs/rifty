---
area: shell
status: draft
title: "`[[ … ]]`, `select` and `time` run in a line"
created: 2026-12-23
why: a line with `select`, `[[ … ]]` or `time` is refused by name (`shell.compound-command`) where bash runs it
user_story: As an agent in a rifty project, I want `[[ $x == a* ]] && …` to run, but today the line throws `NotImplementedError`.
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, docs/public/compat/shell.md]
code: [packages/shell/src/script-syntax.ts, packages/shell/src/runner.ts]
---

## Context

bash's readings: fixture rows `compound-select`, `compound-time`, `compound-double-bracket`.

---
area: shell
status: draft
title: Expansions a line refuses run as bash's
created: 2026-06-08
why: "`${X:-y}`, `${#X}`, `$((1+2))`, `$$`, `$!`, `$-`, `$'…'`, arrays and a changed `IFS` refuse the whole line by name; package scripts and agents write the first three daily"
user_story: As a developer at the rifty shell prompt, I want `${PORT:-3000}` and `$((n + 1))` to work, but today the line throws `NotImplementedError`.
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, docs/public/compat/shell.md]
code: [packages/shell/src/script-syntax.ts, packages/shell/src/runner.ts]
---

## Context

bash's readings: fixture rows `gap-parameter-*`, `gap-arithmetic`, `gap-ansi-c`, `gap-array*`, `gap-ifs`.
Features `shell.parameter-expansion`, `shell.arithmetic`, `shell.special-parameter`,
`shell.ansi-c-quoting`, `shell.array` are refused at parse; `shell.ifs` when a field would split on
another `IFS`. The words are parsed as a tree (`script-syntax.ts`), so each form is one more part kind.
Next in the shell-language work; order by the frequency corpus.

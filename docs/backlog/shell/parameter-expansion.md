---
area: shell
status: draft
title: Expansions a line refuses run as bash's
created: 2026-06-08
why: "`$'…'`, arrays, `${!x}`, `${x@Q}`, `$$` and `$-` refuse the whole line by name"
user_story: As a developer at the rifty shell prompt, I want `IFS=$'\n'` and `files=(src/*.ts)` to work, but today the line throws `NotImplementedError`.
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, docs/public/compat/shell.md]
code: [packages/shell/src/word-syntax.ts, packages/shell/src/expansion.ts]
---

## Context

bash's readings: fixture rows `gap-parameter-*`, `gap-ansi-c`, `gap-array*`.
Features `shell.parameter-expansion`, `shell.special-parameter`, `shell.ansi-c-quoting`, `shell.array`
are refused at parse. Each form is one more part kind (`script-tree.ts`), read in `word-syntax.ts` and
expanded in `expansion.ts`. `$$` comes with `trap` (`shell/missing-posix-builtins`); order the rest by the frequency corpus.

---
area: shell
status: draft
title: git log selects by date, author and message, shows patches and renames, and draws the graph
created: 2026-12-24
why: changelog tools and people call `git log --since`, `--grep`, `-p`, `--graph`; each ends with 128
sources: [packages/shell/tests/git-log.integration.test.ts, git 2.53.0]
code: [packages/shell/src/commands/_git-log.ts, packages/shell/src/commands/_git-pretty.ts, packages/git/src/history.ts]
---

## Context

- Refused by name: the list `LACKING` in `_git-log.ts`, `%<`, `%>`, `%w`, `%(…)`, `%N`, `%G?`,
  `--pretty=email`, pathspecs with globs or magic, `--branches=<pattern>` and its like.
- `--stat`, `--numstat`, `--shortstat`, `--name-only`, `--name-status`: the next change.
- `git log main...<a file>`: git's line `error: object … is a blob, not a commit` and `Invalid symmetric difference
  expression`, rifty one `fatal:` line with the first text.
- `git stash list` takes the options of `git log`, but no path and no name of a stash.
- `.mailmap` is not read: `%aN` is `%an`. `log.showSignature`, `log.mailmap`, `log.follow` neither.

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
  `--pretty=email`, `--date=format:…`, `--date=human`, `%ah`, `%ch`, pathspecs with globs or magic, `--branches=<pattern>` and its like.
- Renames: git finds them in every list of files (` a => b | 0`, `R100`), also of similar files; rifty lists one file
  deleted and one created. The same search serves `diff`, `status` and the summary of `commit`.
- `git log main...<a file>`: git's line `error: object … is a blob, not a commit` and `Invalid symmetric difference
  expression`, rifty one `fatal:` line with the first text.
- `git stash list` takes the options of `git log`, but no path and no name of a stash.
- `refs/replace` and `.git/info/grafts` are not read: `git log` lists the history as it was committed. `%x80` to `%xff`
  are refused by name.
- `git log --first-parent a..b -- <path>`: rifty lists a merge whose parents `a` reaches, git does not.
- `git commit`, `checkout`, `branch -v`, `push`, `reset`, `tag -d`, `stash` print short names of 7 digits, git as many as
  `shortIds` in `packages/git/src/short-ids.ts` gives.
- `git log --not a...b`: refused by name.
- `[include]` in a configuration is not followed: `log.date` or `core.abbrev` in such a file has no effect.
- A pack index of version 1 (`pack.indexVersion=1`): refused by name.
- `:/text`, `a^!`, `a^@`, `a^-`: refused by name.
- `.mailmap` is not read: `%aN` is `%an`. `log.showSignature`, `log.mailmap`, `log.follow`,
  `log.excludeDecoration` neither.

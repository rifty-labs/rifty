---
area: shell
status: draft
title: "`merge`, `checkout`, `pull` and other verbs run the hooks of the repository"
created: 2026-12-23
why: a hook of these verbs is skipped in silence
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md, docs/backlog/shell/reference/a33-signal-readings.md]
code: [packages/shell/src/commands/_git-hooks.ts, packages/shell/src/commands/git.ts]
---

## Context

The four commit hooks run (`_git-commit-turn.ts`). A hook can run git, so the repository turn
and the owner's queue are free then. Check HEAD again afterwards.

`pre-push` runs (`_git-push.ts`). Other verbs with hooks (`merge`, `checkout`, `pull`) say nothing:
`git merge side` (a merge commit) with an executable `.git/hooks/pre-merge-commit` makes the commit without
running it, no warning (2027-01-01, git 2.53 runs it; Ctrl-C there ends git 2.53 with no commit).
`post-index-change`, `reference-transaction` and `post-rewrite` on amend get a warning only. Silent: a commit
from the Source Control panel (`playground-session-tools-owner.ts`), and a `core.hooksPath` set in
`~/.gitconfig` or an `[include]`d file.

A `pre-push` that appears while a push without one reads the remote's refs: git 2.53 runs it. In Workbench the
owner's queue puts that write after the push; without a queue (`createSandbox` no-COI, a bare `Shell`) the push
goes unchecked, if the program writes the hook beside its own push. A `pre-push` that makes a repository of the
caller's directory (`git init` there): git sends, rifty refuses, 128.

---
area: shell
status: draft
title: "`git push` and other verbs run the hooks of the repository"
created: 2026-12-23
why: a push skips the project's checks
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/_git-hooks.ts, packages/shell/src/commands/git.ts]
---

## Context

The four commit hooks run (`_git-commit-turn.ts`). A hook can run git, so the repository turn
and the owner's queue are free then. Check HEAD again afterwards.

A push names an executable `pre-push` it skipped; git passes it the remote and URL, and the
refs on stdin. Other verbs with hooks (`merge`, `checkout`, `pull`) say nothing. `post-index-change`,
`reference-transaction` and `post-rewrite` on amend get a warning only. Silent: a commit from the Source
Control panel (`playground-session-tools-owner.ts`), and a `core.hooksPath` set in `~/.gitconfig` or an
`[include]`d file.

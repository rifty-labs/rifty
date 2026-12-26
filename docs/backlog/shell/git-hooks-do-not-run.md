---
area: shell
status: draft
title: "`git push` and the remaining repository hooks"
created: 2026-12-23
why: a push can pass without the project’s checks
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/_git-hooks.ts, packages/shell/src/commands/git.ts]
---

## Context

A push names an executable `pre-push` it skipped; git passes it the remote and URL, and the
refs on stdin. Other verbs with hooks (`merge`, `checkout`, `pull`) say nothing.
`git commit` runs its four message and commit hooks. `post-index-change`, `reference-transaction`
and `post-rewrite` on amend still get a warning only.
Silent: a commit from the Source Control panel (`playground-session-tools-owner.ts`), and a
`core.hooksPath` set in `~/.gitconfig` or an `[include]`d file.

A hook can run git. Release the repository turn and the owner's mutation queue first
(`_git-commit-turn.ts`), then check the repository and what the command read again.

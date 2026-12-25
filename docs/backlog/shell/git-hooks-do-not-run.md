---
area: shell
status: draft
title: "`git commit` and `git push` run the hooks of the repository"
created: 2026-12-23
why: husky installs its hooks, and a commit passes without the check the project relies on
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/_git-hooks.ts, packages/shell/src/commands/git.ts]
---

## Context

A commit made or a push sent names on stderr the executable hooks git would have run (`core.hooksPath` or
`.git/hooks`); a push names `pre-push` only. Other verbs with hooks (`merge`, `checkout`, `pull`) say nothing yet.
The hook files of husky 9 run when started (evidence §husky): git starting them is what is missing.

Trap: a verb holds its repository's turn (`repository-lock.ts`) while it runs, so `git add` inside
`pre-commit` (lint-staged) would wait for its own parent and be refused after 5 s. git lets it write
the index the parent named (`GIT_INDEX_FILE`).

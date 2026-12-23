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
`.git/hooks`). Other verbs with hooks (`merge`, `checkout`, `pull`) say nothing yet. The hooks of
husky 9 need sh features rifty refuses in a file: evidence §husky,
[shell-script-support-surface](shell-script-support-surface.md).

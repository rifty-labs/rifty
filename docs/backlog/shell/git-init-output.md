---
area: shell
status: draft
title: Shell `git init` ignores `-q` and prints a different line than git
created: 2026-12-24
why: `git init -q` must print nothing and `git init` names the repository path; rifty prints `Initialized empty Git repository` either way, so a script piping init's output sees text git never writes
sources: [docs/public/compat/git.md, docs/backlog/shell/git-command-isomorphic.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Found while building the RED for ADR-0643 §7 (PR #1083): in a browser Worker with
`new Shell({})`, `git init -q && … && git status --porcelain` printed
`Initialized empty Git repository\nA  a\n`. `packages/shell/src/commands/git.ts:2854` writes that
line on every `init` and does not read `-q`/`--quiet`.

Reference (git 2.43.0, linux-x64, 2026-12-24): `git init -q a` → no output;
`git init b` → `Initialized empty Git repository in <abs>/b/.git/`. Compat `git.md` marks `init` ✅
without an output note. Several backlog repros start with `git init -q`
(`git-checkout-replacement-directory.md`, `git-status-ignored-replacements.md`,
`git-ignore-pruning.md`), so their outputs carry the extra line.

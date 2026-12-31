---
area: shell
status: draft
title: isomorphic-git keeps file names as text, so every git verb can change their bytes
created: 2026-12-24
why: "`git add b` renames another file of the index whose name is not UTF-8"
sources: [packages/shell/tests/git-commit.integration.test.ts, git 2.56.1, PR #1508 review]
code: [packages/git/src/commit-tree.ts, packages/git/src/add.ts, packages/git/src/git.ts]
---

## Context

Measured beside git 2.56.1, each verb ends with 0 and says nothing:

| Repository | Line | git | rifty |
|---|---|---|---|
| the index has `f\376` | `add b`, `reset b`, `rm --cached b` | `f\376` stays | the index has `f\357\277\275` in its place |

Two names of a tree that differ only in such bytes are read as one. `commit` alone refuses:
`git.index.name`, `git.tree.name`. Names past U+FFFF beside ones from U+E000 are sorted otherwise than in git, in every tree.

Its own reading of `.git/config` is `shell/git-config-isomorphic-readers`.

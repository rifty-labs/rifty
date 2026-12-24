---
area: shell
status: draft
title: git checkout -b <name> <other commit> moves the branch, keeps the old files
created: 2026-12-24
why: the branch names the start point while index and files stay at the old commit; the next commit silently records the old content
sources: [PR #1226 review]
code: [packages/git/src/git.ts]
---

## Context

Two commits, `a.txt` = `one`, then `two`; `git checkout -b n HEAD~1`, beside real git (2026-12-24):

| After it | git | rifty |
|---|---|---|
| `cat a.txt` | `one` | `two` |
| `git status --short` | empty | `M  a.txt` |
| `git commit -m 3` | nothing to commit, exit 1 | commits `two`, exit 0 |

Any start point other than `HEAD`'s commit does it: a branch, a tag, a short id. `git checkout <commit>`
updates the files. By reading: `checkout` with `create` calls `git.branch({ checkout: true, object })`,
which writes the refs only.

Contract sketch: the start point's tree is checked out as `git checkout <commit>` does it, local changes
kept or refused as git; the branch appears only when that succeeded. RED first beside real git.

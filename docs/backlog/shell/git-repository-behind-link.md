---
area: shell
status: draft
title: Git follows a link in the place of a branch file or of the repository itself
created: 2026-12-24
why: Two places outside the worktree's own paths are still written through a link.
sources: [Git 2.53.0 on Linux, "#1473"]
code: [packages/git/src/git.ts, packages/git/src/worktree-entry.ts, packages/git/src/fs-adapter.ts]
---

## Context

- Two commits on `main`, then `mv .git/refs/heads/main .git/mine; ln -s ../../mine .git/refs/heads/main`.
  `git reset --soft HEAD~1`: git makes `main` a file and leaves `.git/mine`, rifty writes into `.git/mine`.
  Both exit 0. The same on main (`f54326db1`).
- During `git restore a b` another process moves the repository `/r` away and puts a link to `/other` there.
  git goes on in the directory it entered. rifty, which goes by the path, writes `/other/a` and `/other/b`.
  `entryAt` looks at the path below the repository, not at the repository. Found in the review of #1473.

## Acceptance

- [ ] A row for each: what the link points to stays.

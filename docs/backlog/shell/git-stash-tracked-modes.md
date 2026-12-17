---
area: shell
status: draft
title: Git stash misses ignored tracked edits and loses links and executable bits
created: 2026-12-17
why: Stashing a tracked edit can lose its file type or permissions, or miss the edit entirely.
sources: [Git 2.43.0 on Linux, Node 24.16.0, isomorphic-git 1.38.5, docs/public/compat/git.md]
code: [packages/git/src/git.ts, packages/git/src/worktree-entry.ts, packages/git/tests/modes-links.test.ts]
---

## Context

Reproduce each case in a fresh temporary repository with author identity set.
Run the same operations with `makeGit` over `vfsToGitFs(linkView(new MemoryFsSync()))`
and `user.name` / `user.email` set. Use `g.stash('push', 'edit')` then `g.stash('pop')`.

```sh
git init -q
mkdir src
printf one > one
printf two > two
printf base > src/a
git add -f src/a one two
git commit -qm base
printf edited > src/a
git stash push -m edit
git ls-tree -r refs/stash src
git stash pop
```

Variations and observations on `b48da9e2a`:

- Write `src` to `.gitignore` and stage it before the commit. Git saves
  `100644 src/a` and restores `edited`. Rifty reports “nothing to stash”.
- Without ignores, `chmod 755 src/a` before adding. Git saves `100755` and
  restores mode 0755. Rifty restores 0644.
- Without ignores, replace the edit with `unlink src/a && ln -s ../two src/a`.
  Git saves `120000` and restores the link. Rifty writes regular text `../two`.
- Start the previous case with `ln -s ../one src/a` instead of a regular file.
  Git restores the retargeted link. Rifty push records a stash then checkout
  fails with EEXIST.

The dependency checks ignore rules during tracked walks, sets blob modes
to 100644 when building stash trees and writes regular files on apply.

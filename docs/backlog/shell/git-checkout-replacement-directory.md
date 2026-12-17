---
area: shell
status: draft
title: Git checkout cannot restore a tracked file over a directory
created: 2026-12-17
why: Restoring a file after a file-to-directory change fails with EISDIR.
sources: [Git 2.43.0 on Linux, Node 24.16.0, PR 856, PR 867, docs/public/compat/git.md]
code: [packages/git/src/git.ts, packages/git/src/worktree-entry.ts, packages/git/tests/checkout.test.ts]
---

## Context

Run in a fresh temporary directory with Git author identity configured.

```sh
git init -q
mkdir src
printf 'src/\n' > .gitignore
printf base > src/a
git add -f src/a
git commit -qm base
git rm --cached src/a
unlink src/a
mkdir src/a
printf child > src/a/b
git add -f src/a/b
printf untracked > src/a/other
git ls-files
git checkout HEAD -- src/a
git ls-files
cat src/a
```

Git 2.43.0 replaces the directory and both children, including the ignored
untracked file. The index changes from `src/a/b` to `src/a` and `cat` prints
`base`. Over Memory VFS on #856 and #867, use `g.remove('src/a')` for the
index removal and `g.checkout({ op: 'restore', source: 'HEAD', pathspecs:
['src/a'] })` for checkout. Checkout throws `EISDIR`, leaves both children
on disk and keeps only `src/a/b` indexed. The obstruction here occupies
the requested file itself. Replacing an obstructing parent is a separate case.

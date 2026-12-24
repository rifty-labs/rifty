---
area: shell
status: draft
title: git status names renames, ignored files and submodules, and counts ahead/behind without reading the whole history
created: 2026-12-24
why: a staged rename is shown as a deletion and an addition with status 0; the options rifty lacks are refused by name
sources: [packages/shell/tests/git-status.integration.test.ts, simple-git 4.3.0 beside git 2.53.0]
code: [packages/shell/src/commands/_git-status.ts]
---

## Context

- `git mv a b`, `git status -s`: git `R  a -> b`, rifty `D  a` and `A  b` (git's own `--no-renames` answer).
- Refused by name: `--porcelain=v2`, `--ignored`, `-v`, `--show-stash`, `--column`,
  `--find-renames`/`-M`, `--ignore-submodules`, `--no-ahead-behind`, pathspecs with globs or magic.
- Not read: `status.short`, `status.branch`, `status.relativePaths`, `status.renames`.
- A repository inside is listed file by file under `-uall`; git names it `dir/`.
- Ahead/behind reads both histories whole (`g.log`). `commitsOnlyIn` of `git branch` (#1446) stops
  near the fork; use it here once it is on `main`.
- Detached: git names what was checked out (`HEAD detached at v1`, `from …`), rifty the commit HEAD is
  at. Needs a reflog.

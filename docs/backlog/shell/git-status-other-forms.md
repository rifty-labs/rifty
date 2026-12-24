---
area: shell
status: draft
title: git status names renames, ignored files and submodules
created: 2026-12-24
why: a staged rename is shown as a deletion and an addition with status 0; the options rifty lacks are refused by name
sources: [packages/shell/tests/git-status.integration.test.ts, simple-git 4.3.0 beside git 2.53.0]
code: [packages/shell/src/commands/_git-status.ts]
---

## Context

- `git mv a b`, `git status -s`: git `R  a -> b`, rifty `D  a` and `A  b` (git's own `--no-renames` answer).
- Refused by name: `--porcelain=v2`, `--ignored`, `-v`, `--show-stash`, `--column`,
  `--find-renames`/`-M`, `--no-ahead-behind`, pathspecs with globs or magic; also the harmless
  `--no-column`, `--no-verbose`, `--no-ignored`, `--no-show-stash`.
- Not read: `status.short`, `status.branch`, `status.relativePaths`, `status.renames`,
  `advice.statusHints`.
- A repository inside is listed file by file under `-uall` (what simple-git asks); git names it `dir/`.
  With no file in it (`git init sub`) it is not shown at all, git `?? sub/`. The `readdir` of
  `statusMatrix` sees each `.git`: stop there and report the directory, unless the index has files
  under it.
- A conflict git left in the index (rifty makes none): git `UU a` and `Unmerged paths:`, rifty `MM a`.
- A file replaced by a link: git ` T a`, `typechange:`, rifty ` M a`, `modified:`.
- `status --long -z`: git refuses with 128, rifty prints the long text.
- A branch whose upstream stands in a file `.git/config` includes: git names the upstream, rifty says
  nothing of it (`git branch -vv` refuses).
- A line on branches or remotes written in an unusual way (a tab before `=`) stops `git status` and
  `git status -b` with 128, as it stops `git branch`; `assertRead` in `packages/git/src/branch.ts`.
- An upstream that is a tag: git `v1`, rifty `refs/tags/v1`, and an annotated one is counted wrong.
- Detached: git names what was checked out (`HEAD detached at v1`, `from …`), rifty the commit HEAD is
  at. Needs a reflog.

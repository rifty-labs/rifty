---
area: shell
status: draft
title: git status and git init answer in the rarer forms as git
created: 2026-12-24
why: a staged rename is shown as a deletion and an addition with status 0; the options rifty lacks are refused by name
sources: [packages/shell/tests/git-status.integration.test.ts, simple-git 4.3.0 beside git 2.53.0]
code: [packages/shell/src/commands/_git-status.ts]
---

## Context

- `git mv a b`, `git status -s`: git `R  a -> b`, rifty `D  a` and `A  b` (git's own `--no-renames` answer).
- Refused by name: `--porcelain=v2`, `--ignored`, `-v`, `--show-stash`, `--column`,
  `--find-renames`/`-M`, `--no-ahead-behind`, pathspec magic other than `glob`, `exclude` and `top`; also the harmless
  `--no-column`, `--no-verbose`, `--no-ignored`, `--no-show-stash`.
- Not read: `status.short`, `status.branch`, `status.relativePaths`, `status.renames`,
  `advice.statusHints`.
- A repository inside is listed file by file under `-uall` (what simple-git asks); git names it `dir/`.
  With no file in it (`git init sub`) it is not shown at all, git `?? sub/`. The `readdir` of
  `statusMatrix` sees each `.git`: stop there and report the directory, unless the index has files
  under it.
- A conflict git left in the index (rifty makes none): git `UU a` and `Unmerged paths:`, rifty `MM a`.
- A file replaced by a link: git ` T a`, `typechange:`, rifty ` M a`, `modified:`. Where the file held just the link's
  target (`printf target > f`, `ln -s target f`), rifty shows nothing, and `git add -A` leaves it; `git diff` lists it.
- `status --long -z`: git refuses with 128, rifty prints the long text.
- An upstream git itself does not write, a short `branch.x.merge` (`dev`): rifty says gone. A local upstream
  `up` beside `refs/remotes/up/HEAD`: git `up`, rifty `heads/up` (`git branch -vv` is right there).
- `fetch = ^refs/heads/x` beside an exact `+refs/heads/x:…`: git names no upstream, rifty does.
- `status u/ u/x`: git `u/`, rifty `u/x`, and what else is in `u`. `status new/x/`, `new/x` an untracked file: git warns `could not
  open directory 'new/x/': Not a directory`, rifty is silent.
- A repository git has just staged (`git add sub`): git `A  sub`, rifty nothing.
- A merge or rebase git has begun is not named in the long text.
- Names past U+FFFF sort before U+E000–U+FFFF: rifty compares UTF-16 units, git bytes.
- `git update-index --assume-unchanged a` by another git, then an edit or `chmod +x a`: git reports nothing and `add -A`
  leaves `a`, rifty reports ` M a` and stages it (`commit -a` passes over it).
- `git init`: `link/../new` goes to `new`, git follows the link first. In a `config` that is there,
  with `HEAD` or without, git sets `core.repositoryformatversion`, `core.filemode`, `core.bare` and, where unset,
  `core.logallrefupdates`, and stops (128) at a format past 1 or a value it cannot read; rifty leaves the file as it
  is, status 0 (so a `filemode = false` of an init that an earlier rifty left half made stays). `-b HEAD`, `-b @` are refused,
  git takes them. Onto a file: status 1 and other words.
- Detached: git names what was checked out (`HEAD detached at v1`, `from …`), rifty the commit HEAD is
  at. Needs a reflog.
- A directory called `.git/config.worktree`: git 128, rifty takes it for no file.

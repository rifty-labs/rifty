---
area: shell
status: draft
title: git status and git init answer in the rarer forms as git
created: 2026-12-24
why: status can miss type changes and nested repositories and refuses porcelain v2
sources: [packages/shell/tests/git-status.integration.test.ts, simple-git 4.3.0 beside git 2.53.0]
code: [packages/shell/src/commands/_git-status.ts]
---

## Context

- Codex CLI rust-v0.180.0 (git-utils/src/info.rs, status.rs) uses `-c safe.bareRepository=explicit`
  before `status --porcelain=v2 --branch --no-ahead-behind --ignore-submodules=dirty`.
  First refusal `git.c.safe.barerepository`, then `git.status.porcelain=v2` without the overrides.
  Revisit for a guest program that actually needs them. Codex itself is native.

- Refused by name: `--porcelain=v2`, `--ignored`, `-v`, `--show-stash`, `--column`,
  `--find-renames`/`-M`, `--no-ahead-behind`, pathspec magic other than `glob`, `exclude` and `top`; also the harmless
  `--no-column`, `--no-verbose`, `--no-ignored`, `--no-show-stash`.
- Not read: `status.short`, `status.branch`, `status.relativePaths`,
  `advice.statusHints`.
- A repository inside is listed file by file under `-uall` (what simple-git asks); git names it `dir/`.
  With no file in it (`git init sub`) it is not shown at all, git `?? sub/`. The `readdir` of
  `statusMatrix` sees each `.git`: stop there and report the directory, unless the index has files
  under it.
- A file replaced by a link: git ` T a`, `typechange:`, rifty ` M a`, `modified:`. Where the file held just the link's
  target (`printf target > f`, `ln -s target f`), rifty shows nothing, and `git add -A` leaves it; `git diff` lists it.
- `status --long -z`: git refuses with 128, rifty prints the long text.
- A branch whose upstream stands in a file `.git/config` includes: git names the upstream, rifty says
  nothing of it (`git branch -vv` refuses).
- An upstream git itself does not write, a short `branch.x.merge` (`dev`): rifty says gone. A local upstream
  `up` beside `refs/remotes/up/HEAD`: git `up`, rifty `heads/up` (`git branch -vv` is right there).
- `fetch = ^refs/heads/x` beside an exact `+refs/heads/x:…`: git names no upstream, rifty does.
- `status u/ u/x`: git `u/`, rifty `u/x`, and what else is in `u`. `status new/x/`, `new/x` an untracked file: git warns `could not
  open directory 'new/x/': Not a directory`, rifty is silent.
- A repository git has just staged (`git add sub`): git `A  sub`, rifty nothing.
- A rebase, cherry-pick or revert git has begun is not named in the long text; git leaves out the `restore --staged` hint there.
- A bad `diff.renames`, `status.renameLimit` or `diff.renameLimit` stops git with 128 also where nothing was staged; rifty
  reads them only with a deletion beside an addition. `-c status.renames=…` is refused by name.
- git's similarity can count different lines as one (64 `x` and 64 `y`: `R100`), rifty: `D` and `A`. `diff` has it too.
- A tracked file deleted on disk beside a conflicted file of the same content: git does not show the deletion, rifty ` D a`.
- Names past U+FFFF sort before U+E000–U+FFFF: rifty compares UTF-16 units, git bytes.
- `git update-index --assume-unchanged a` by another git, then an edit or `chmod +x a`: git reports nothing and `add -A`
  leaves `a`, rifty reports ` M a` and stages it (`commit -a` passes over it).
- `git init`: `link/../new` goes to `new`, git follows the link first. A repository without
  `.git/config` gets a new HEAD; one without HEAD does not get it back. `-b HEAD`, `-b @` are refused,
  git takes them. Onto a file: status 1 and other words.
- Detached: git names what was checked out (`HEAD detached at v1`, `from …`), rifty the commit HEAD is
  at. Needs a reflog.
- A bad line in `.git/config.worktree` stops the commands that ask for an upstream; `commit` goes on, git stops
  with 128. A directory of that name: git 128, rifty takes it for no file.

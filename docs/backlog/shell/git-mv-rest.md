---
area: shell
status: draft
title: git mv refuses or says otherwise in rare places
created: 2026-12-25
why: "`git mv` into `.git` and over a conflict is refused by name, and a few rare lines answer other than git"
sources: [git 2.53.0 beside rifty on the same repositories, "#1561"]
code: [packages/shell/src/commands/_git-mv.ts, packages/git/src/move-entry.ts, packages/shell/tests/git-mv-many.integration.test.ts]
---

## Context

Refused by name, nothing moves:

- `git.mv.into-git-dir`: a move into or out of `.git`, by any of its names (`.GIT`, `git~1`, `.git\k`) or through a link.
  git moves the files, says `error: invalid path '.git/k'` and leaves the index without them. With `lg -> .git` it writes
  over `lg/index` and `lg/HEAD` under `-f`, and refuses `lg/index.lock` for its own lock. With `core.protectNTFS=false`
  it takes `git~1`, `.git.` and `.git:x`.
- `git.mv.over-conflict`: `d/c` in conflict, `git mv b d` where `d` is gone, `git mv b d/c` where `d/c` is a directory now.
  git keeps the stages of `d/c` beside the new entry.

Other than git:

- `git mv l .gitmodules` with a link `l` (also `.GITMODULES`, `gitmod~1`, `gi7eba~1`), and `.g<U+200C>it` with
  `core.protectHFS=true`: git says `invalid path` and leaves it out of the index, rifty stages it.
- `d/c` in conflict, an empty directory in its place, `git mv -k d/c a s`: git moves `a`, rifty stops with 128
  (`Directory d/c is in index and no submodule?`).
- `-k`, and the disk refuses one move: git writes the new names into the index all the same, rifty leaves it alone.
- With `-k` the plan of writes (`gitMutationPlan`) names the sources that are passed over too.
- `git mv -k / a s`: git passes over `/`, rifty refuses the line.
- `git update-index --assume-unchanged a`, edit `a`, `git status -s`: git says nothing, rifty ` M a`; `git mv` keeps the mark.

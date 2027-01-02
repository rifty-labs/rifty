---
area: shell
status: draft
title: Git add differs on replacement writes, submodules and ignored operands
created: 2026-12-17
why: A failed add can expose a partial replacement. A submodule that changed is not staged.
sources: [Git 2.43.0 on Linux, Node 24.16.0, main 9bb064a60, "#867", docs/public/compat/git.md, "audit 2026-12-29 A10", docs/backlog/shell/reference/git-audit-2026-12-29/a10.mts]
code: [packages/shell/src/commands/git.ts, packages/git/src/add.ts, packages/git/src/git.ts, packages/shell/tests/git-cli.test.ts, packages/shell/src/commands/_git-pathspec.ts]
---

## Context

Compared the shell builtin over Memory VFS on main (`9bb064a60`) and #867 with Git 2.43.0.
Start each case with committed `src/a` and an empty tracked `.gitignore`.

- `unlink src/a && mkdir src/a && printf child > src/a/b`. Both stage
  only the replacement with `git add src/a`. Count `writeFileSync` calls
  to `.git/index` versus Linux `IN_MOVED_TO` events for that file. Rifty
  writes twice (three times with `-f`), Git publishes once either way.
- With `src/` in `.gitignore`, edit `src/a`. Git stages it for both
  `git add src` and `git add src/a`, warns about `src` and exits 1.
  The builtin exits 0 silently on both revisions. Only #867 stages the edit.
- With `*.log` ignored and `ignored.log`
  present but untracked, `git add -uf ignored.log` is a silent no-op in Git.
  The builtin exits 128 with a pathspec error. [Git 2.56.1 in CI](https://github.com/rifty-labs/rifty/actions/runs/50038204588/job/154254614568)
  also exited 128 for both `-u` and `-uf` and gave different advice for ignored operands.
- `a` is a file in the index and a directory with `f` on the disk: a facade `add('a/f')` whose read of `a/f` fails has taken `a` out of the index.
- With `core.ignorecase = maybe` git exits 128 on everything. The builtin refuses only where it asks the
  rules: `git add -Af`, and `add` and `status` without an untracked path, go on.
- With `core.quotePath = wat` git exits 128 on everything. The builtin's `status` and `commit` refuse, `add` stages.
- `git add build/x build/y` with `build/` ignored: git names `build` once and adds how to turn the hint
  off. The builtin names both files.
- An index with an add/add conflict (a repository from outside), our version on the disk: `git add a` leaves
  stages 2 and 3, so `commit` says there is nothing and `checkout` that `a` needs a merge.
- A submodule in the index, its directory gone or a file: `git add .` leaves the entry, git stages the change.
- A refused `git commit -a` (nothing to commit) leaves what it staged in the index. Git restores it.
- A repository inside: git stages it as one entry, or exits 128 if it has no commit. The builtin stages its files.
- `git add -A` or `git commit -a` after 1000 files are deleted writes the index 1000 times: isomorphic-git takes them out one by one.
- A file that cannot be read among many, is gone or became a directory since the command began: git exits 128 and adds none, the builtin exits 1 and keeps the batches before it.
- Two adds at once in a repository without an index yet: the entries of one are lost.
- `d` is a file in the index and an ignored directory on the disk (rule `d/`): `git add d/a` exits 0 and adds nothing. The builtin exits 1 and calls `d/a` ignored.
- `a` is a file in HEAD and a submodule in the index: `git restore --staged a/`, `git reset -- a/` and `git restore -S -W a/` take the entry out of the index, the builtin puts HEAD's file there. The files on the disk stay in both.
- `s/t` is in conflict and HEAD has a submodule `s`: after `git restore -S -W s` git's index has `s` and the stages of `s/t`, the builtin's `s` alone. The files stay in both. `git checkout <commit> -- s` does the same.
- `git log -- a/` where `a` is a file: git shows nothing, the builtin the commits of `a`.
- `git reset l/` where `l` is a link: git exits 0, the builtin 128.
- `e/f` is committed, then `e` is a link to itself. `git commit -a`: git keeps `e/f`, the builtin takes it out of the index.
- `s` is in conflict, a file on our side and a submodule on theirs: `git add s/f` exits 128 (`is in submodule 's'`), the builtin replaces both stages by `s/f`. So do `git add f` and `git add .` run in `s`, which git refuses (`in unpopulated submodule 's'`).
- `git add l/f ../o`, `l` a link: git names `l/f`, the first in the order typed, the builtin `../o`, outside the repository. Both exit 128.
- `checkout`, `restore` and `rm` name an unknown pathspec from the root (`nope`), git as typed (`./nope`). `add` does as git.
- In a repository at `/r`: `git add ../r/n` exits 128 (outside the repository), the builtin stages `n`. With `/to-r` a link to `/r`, `git add /to-r/n` stages `n`, the builtin exits 128 (outside).
- `a` is a file in the index and a directory with only an ignored file on the disk: `git add a/` leaves `a`, the builtin takes it out of the index.
- `app/s/page.tsx` moved to `app/[slug]/page.tsx` (`git mv`, or `mv` and `git rm --cached`) and edited, then
  `git add -- 'app/[slug]/page.tsx'`: git 2.53.0 stages it; the builtin refuses, `Not implemented: git.add.glob-pathspec
  (app/[slug]/page.tsx is also app/s/page.tsx)`, 128, and the index keeps what it had (`AM` after `git mv`). Loud.
  So from `app/u`; from `app/blog` as git. `git add .` stages it. `git log` beside `app/s`: `shell/git-log-other-forms`.
  Audit 2026-12-29 A10, S4. `reference/git-audit-2026-12-29/a10.mts`, output `a10.txt`. Where: `packages/shell/src/commands/_git-pathspec.ts`.

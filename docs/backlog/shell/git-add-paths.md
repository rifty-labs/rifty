---
area: shell
status: draft
title: Git add differs on replacement writes, parent links and ignored operands
created: 2026-12-17
why: A failed add can expose a partial replacement. Adding through a parent link can stage an unintended deletion.
sources: [Git 2.43.0 on Linux, Node 24.16.0, main 9bb064a60, "#867", docs/public/compat/git.md]
code: [packages/shell/src/commands/git.ts, packages/git/src/add.ts, packages/git/src/git.ts, packages/shell/tests/git-cli.test.ts]
---

## Context

Compared the shell builtin over Memory VFS on main (`9bb064a60`) and #867 with Git 2.43.0.
Start each case with committed `src/a` and an empty tracked `.gitignore`.

- `unlink src/a && mkdir src/a && printf child > src/a/b`. Both stage
  only the replacement with `git add src/a`. Count `writeFileSync` calls
  to `.git/index` versus Linux `IN_MOVED_TO` events for that file. Rifty
  writes twice (three times with `-f`), Git publishes once either way.
- Rename `src` to `target`, make `src` a symlink to `target` and edit `target/a`.
  Git rejects `git add src/a` with exit 128, beyond a symbolic link.
  The builtin exits 0 and drops the indexed leaf on both revisions.
  Direct facade add stages the target bytes on main and rejects the path in #867.
  With `src` in `.gitignore` the builtin exits 1, calls `src/a` ignored and adds the other operands.
- With `src/` in `.gitignore`, edit `src/a`. Git stages it for both
  `git add src` and `git add src/a`, warns about `src` and exits 1.
  The builtin exits 0 silently on both revisions. Only #867 stages the edit.
- With `*.log` ignored and `ignored.log`
  present but untracked, `git add -uf ignored.log` is a silent no-op in Git.
  The builtin exits 128 with a pathspec error. [Git 2.56.1 in CI](https://github.com/rifty-labs/rifty/actions/runs/50038204588/job/154254614568)
  also exited 128 for both `-u` and `-uf` and gave different advice for ignored operands.
- Commit a submodule at `d` and run `git add -f d/g`. Git exits 128 (`Pathspec 'd/g' is in submodule 'd'`).
  The builtin exits 0 and puts `d/g` in the index in place of the submodule.
- Stage an edit of `a`, replace `a` by a directory with `f`, make `d` a symlink to `a` and run
  `git add -f a/f d/f`. Git exits 128 and the index keeps the staged `a`. The builtin fails too, after `a/f`
  has replaced it. So does a facade `add('a/f')` whose read of `a/f` fails.
- With `core.ignorecase = maybe` git exits 128 on everything. The builtin refuses only where it asks the
  rules: `git add -Af`, and `add` and `status` without an untracked path, go on.
- With `core.quotePath = wat` git exits 128 on everything. The builtin's `status` and `commit` refuse, `add` stages.
- `git add build/x build/y` with `build/` ignored: git names `build` once and adds how to turn the hint
  off. The builtin names both files. From a subdirectory git names an unknown pathspec as typed, the
  builtin from the root (`src/missing`).
- An index with an add/add conflict (a repository from outside), our version on the disk: `git add a` leaves
  stages 2 and 3, so `commit` says there is nothing and `checkout` that `a` needs a merge.
- A submodule in the index, its directory gone or a file: `git add .` leaves the entry, git stages the change.
- A refused `git commit -a` (nothing to commit) leaves what it staged in the index. Git restores it.
- `core.fileMode = false`, `a` edited and `chmod 755 a`: `git add a` stages `100755`, git and `git commit -a` keep `100644`.
- `chmod +x a && git add -A`. Git stages the mode, the builtin does not: status has no mode change.
- A repository inside: git stages it as one entry, or exits 128 if it has no commit. The builtin stages its files.
- `git add -A` or `git commit -a` after 1000 files are deleted writes the index 1000 times: isomorphic-git takes them out one by one.
- A file that cannot be read among many, is gone or became a directory since the command began: git exits 128 and adds none, the builtin exits 1 and keeps the batches before it.
- Two adds at once in a repository without an index yet: the entries of one are lost.
- `d` is a file in the index and an ignored directory on the disk (rule `d/`): `git add d/a` exits 0 and adds nothing. The builtin exits 1 and calls `d/a` ignored.
- `a` is a file in HEAD and a submodule in the index: `git restore --staged a/`, `git reset -- a/` and `git restore -S -W a/` take the entry out of the index, the builtin puts HEAD's file there. The files on the disk stay in both.
- A modify/delete conflict, deleted in HEAD: in the conflict table of `packages/shell/tests/git-work-kept.test.ts`
  add `['restore --staged gone-here d/ f']`. Git 2.53.0 exits 1 (`error: path 'gone-here' is unmerged`),
  conflicts intact. The builtin at `6de7527b8` exits 0, drops `gone-here` and resolves `d/e` and `f` to HEAD.
- `s/t` is in conflict and HEAD has a submodule `s`: after `git restore -S -W s` git's index has `s` and the stages of `s/t`, the builtin's `s` alone. The files stay in both. `git checkout <commit> -- s` does the same.
- `git log -- a/` where `a` is a file: git shows nothing, the builtin the commits of `a`.
- `git add l/` where `l` is a link: git says `pathspec 'l/' is beyond a symbolic link`, the builtin `did not match any files`. Both exit 128. `git reset l/`: git exits 0, the builtin 128.
- `e/f` is committed, then `e` is a link to itself. `git commit -a`: git keeps `e/f`, the builtin takes it out of the index.
  `git add e/g`: git exits 128 (`beyond a symbolic link`), the builtin 1 (`ELOOP`).

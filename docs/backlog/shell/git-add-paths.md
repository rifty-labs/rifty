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
- With `src/` in `.gitignore`, edit `src/a`. Git stages it for both
  `git add src` and `git add src/a`, warns about `src` and exits 1.
  The builtin exits 0 silently on both revisions. Only #867 stages the edit.
- With `*.log` ignored and `ignored.log`
  present but untracked, `git add -uf ignored.log` is a silent no-op in Git.
  The builtin exits 128 with a pathspec error. [Git 2.56.1 in CI](https://github.com/rifty-labs/rifty/actions/runs/50038204588/job/154254614568)
  also exited 128 for both `-u` and `-uf` and gave different advice for ignored operands.
- `git add -A` or `git commit -a` after 1000 files are deleted writes the index 1000 times: isomorphic-git takes them out one by one.
- A file that cannot be read among many: git exits 128 and adds none, the builtin keeps the batches before it.

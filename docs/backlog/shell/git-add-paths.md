---
area: shell
status: draft
title: Git add differs on replacement writes, parent links and ignored operands
created: 2026-12-17
why: A failed add can expose a partial replacement or stage bytes from the wrong path.
sources: [Git 2.43.0 on Linux, Node 24.16.0, main 9bb064a60, docs/public/compat/git.md]
code: [packages/shell/src/commands/git.ts, packages/git/src/git.ts, packages/shell/tests/git-cli.test.ts]
---

## Context

On `9bb064a60`, compare the shell builtin over Memory VFS with Git 2.43.0.
Start each case with committed `src/a` and an empty tracked `.gitignore`.

- `unlink src/a && mkdir src/a && printf child > src/a/b`. Both stage
  only the replacement with `git add src/a`. Count `writeFileSync` calls
  to `.git/index` versus Linux `IN_MOVED_TO` events for that file. Rifty
  writes twice (three times with `-f`), Git publishes once either way.
- Rename `src` to `target`, make `src` a symlink to `target` and edit `target/a`.
  Git rejects `git add src/a` with exit 128, beyond a symbolic link.
  The builtin exits 0 and drops the indexed leaf. Direct facade add
  follows the link and stages the target bytes.
- With `src/` in `.gitignore`, edit `src/a`. Git stages it for both
  `git add src` and `git add src/a`, warns about `src` and exits 1.
  The builtin exits 0 silently. With `*.log` ignored and `ignored.log`
  present but untracked, `git add -uf ignored.log` is a silent no-op in Git.
  The builtin exits 128 with a pathspec error.

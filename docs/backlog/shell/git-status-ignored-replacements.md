---
area: shell
status: draft
title: Git status lists ignored untracked replacements of indexed paths
created: 2026-12-17
why: Status shows a spurious untracked row beside a real deletion.
sources: [Git 2.43.0 on Linux, Node 24.16.0, ADR-0284, docs/public/compat/git.md]
code: [packages/git/src/status.ts, packages/git/tests/status-skips.test.ts, packages/shell/tests/git-tracked-ignore.test.ts]
---

## Context

In a fresh temporary repository with author identity set, compare Git with
the shell builtin over Memory VFS on `b48da9e2a` and `6bf7b495e`.

```sh
git init -q
mkdir src
printf 'src\n' > .gitignore
printf old > src/a
git add -f .gitignore src/a
git commit -qm base
git rm --cached src/a
printf new > src/a
git status --porcelain
git add .
git status --porcelain
git ls-files
```

Use `g.remove('src/a')` for the index removal. Git reports only `D  src/a`;
Rifty also reports `?? src/a` with either original or edited bytes.
Instead of removing from the index and editing, run
`unlink src/a && rmdir src && printf new > src`. Git reports ` D src/a`
then `D  src/a`. Rifty also reports `?? src`. In both cases both indexes
end with only `.gitignore`. Nonignored recreations legitimately produce
two rows (ADR-0284, 110/120).

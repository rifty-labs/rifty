---
area: shell
status: draft
title: Git status lists a negated child of an excluded directory
created: 2026-12-17
why: Git status shows an ignored build artifact as untracked.
sources: [Git 2.43.0 on Linux, Node 24.16.0, PR 856, PR 867, docs/public/compat/git.md]
code: [packages/git/src/status.ts, packages/git/src/fs-adapter.ts, packages/git/tests/ignore-sources.test.ts]
---

## Context

Reproduced on `fe4c5439d` and `b48da9e2a`. In a fresh temporary directory
with no global excludes, run the same steps via `makeGit` over
`vfsToGitFs(linkView(new MemoryFsSync()))` as in `ignore-sources.test.ts`.

```sh
git init -q nested && (
  cd nested && mkdir build
  printf 'build/' > .gitignore
  printf '!x\n' > build/.gitignore
  printf x > build/x
  git status --porcelain=v1 -uall
  git add .
  git status --porcelain=v1 -uall
)
```

Git shows only `?? .gitignore`, then `A  .gitignore`. On #856, Rifty also
lists `build/x` at `020`, then `022` after `g.add('.')`. On #867, staging
keeps it out of the index but `g.status()` still lists it at `020` both
before and after the add. Git never
consults rules inside an excluded parent. Moving the root rule to
`.git/info/exclude` with an empty root `.gitignore` gives the same results.

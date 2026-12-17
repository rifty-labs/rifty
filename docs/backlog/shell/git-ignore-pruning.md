---
area: shell
status: draft
title: Git status and add disagree with Git on nested ignore negations
created: 2026-12-17
why: Status lists an ignored build artifact and add misses a re-included file.
sources: [Git 2.43.0 on Linux, Node 24.16.0, PR 856, PR 867, docs/public/compat/git.md]
code: [packages/git/src/status.ts, packages/git/src/add.ts, packages/git/src/fs-adapter.ts, packages/git/tests/ignore-sources.test.ts]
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

A separate staging case on both #856 and #867 uses a negation *above*
the excluded directory. In a fresh repository with no global excludes,

```sh
mkdir -p src/keep.log
printf '*.log/\n' > .gitignore
printf '!keep.log/\n' > src/.gitignore
printf 1 > src/keep.log/visible
git add .
git ls-files
```

Git 2.43.0 stages both ignore files and `src/keep.log/visible`. The same
files with `g.add('.')` and `g.listFiles()` yield only the two ignore files.

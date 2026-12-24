---
area: shell
status: draft
title: A file name with a backslash fails status and add
created: 2026-12-24
why: One ignored file named so stops every status and add of the repository, also of other files.
sources: [host git 2.53.0 beside rifty, isomorphic-git 1.38.5 and 1.45.16 join and statusMatrix]
code: [packages/git/src/status.ts, packages/git/src/add.ts]
---

## Context

```sh
git init && printf '*.tmp\n' > .gitignore && printf a > a && printf q > 'q\b.tmp'
git status --porcelain
git add a
```

git shows `?? .gitignore`, `?? a` and stages `a`. rifty: `ENOENT: no such file or directory, lstat
'q/b.tmp'` from `status()` and `add('.')`. isomorphic-git's `join` turns `\` into `/`, so it asks for a
file in a directory `q`.

| `q\b.tmp` | isomorphic-git 1.38.5 | 1.45.16 |
|---|---|---|
| ignored | works | fails |
| not ignored | fails | fails |

1.45 asks for the file before the ignore rules, 1.38.5 asked the rules first. A walk of rifty's own
that leaves ignored files out before the library sees them brings the first row back.

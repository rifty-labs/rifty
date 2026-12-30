---
area: shell
status: draft
title: git diff against the working tree, what Changesets, Storybook and agents still miss
created: 2026-12-29
why: "`git diff --name-only <rev>` says nothing of a submodule that was added or moved, with status 0"
sources: [review of PR 2029 beside git 2.56.1, "@changesets/cli 3.2.0", the git commands of storybook 11.1.2]
code: [packages/git/src/git.ts, packages/git/src/staged-names.ts, packages/shell/src/commands/_git-stat.ts]
---

## Context

- Plain `git diff` still uses `renderDiffEntries` like `show`. The worktree patch writer used for
  `--binary` preserves both blob IDs and final line endings. Without `--binary`, `--patch` of a text with
  `-diff` prints its lines, git `Binary files … differ`. `-U3` is refused.
- Among equal lines git may mark another one as changed (about 2% of patches of random texts with many equal
  lines). After a formatter `apply` then can put such a line elsewhere: 12 of 15,540, all of that kind.
- Refused before lint-staged hides an edit, git goes on: `eol=crlf`, `ident`, `filter`; CRLF under `text`.
- `.gitattributes`: a line over 2048 bytes or with a NUL is read otherwise than git reads it; `.git/info/attributes` through a link is
  not read; `crlf` and `-crlf` are refused. `git add 'p/[x].js'` with `p/x.js` alone there answers 128, git adds it.

Same repository, git 2.56.1 and rifty's shell (`session()` of `packages/shell/tests/_host-git.ts`).

- Submodule `sub` just added (`git add sub`), or its HEAD moved: `git diff --name-only HEAD` and `--name-status HEAD` print
  `sub` in git, nothing in rifty, both 0. The walk against the working tree takes only blobs.
- `diff.renames=copies`, `a` edited and `n` added: `--name-status HEAD` and `--name-only --diff-filter=d HEAD` answer in git,
  rifty refuses (`git.diff.copies`, 128). Changesets does not look at the status of the second one: `changeset status
  --since=main` says that no changesets were found, status 1; with git the plan and 0.
- Time of a patch over 1000 edited files. `diffPairs` reads one file at a time; before PR 2029 the walk against the working tree
  read them at once. Node 24, memory files, loaded machine, medians of 24 to 40 runs, ms:

  | Objects | Command | before | PR 2029 | `Promise.all` in `diffPairs` |
  |---|---|---|---|---|
  | loose | `git diff` | 174 | 246 | 167 |
  | loose | `git diff HEAD` | 205 | 244 | 207 |
  | packed | `git diff` | 536 | 193 | 169 |
  | packed | `git diff HEAD` | 190 | 253 | 231 |
  | packed | `git diff HEAD~ HEAD` | not run, same code as PR 2029 | 327 | 410 |

  Same output in all.

- Storybook 11.1.2 (change detection) asks `status --porcelain`: after `git mv a b` git `R  a -> b`, rifty `D  a` and `A  b`
  (`shell/git-status-other-forms`). A file another git took with `add -N` makes an index of version 3: `diff`, `ls-files --others`
  and `status` refuse (`git.index.version-3`, 128). rifty's own `add -N` refuses (`git.add.N`).
- `git diff --name-only --diff-filter=U` in a conflict another git left (rifty's `merge` refuses before one): git `a`, rifty
  refuses (`git.diff.unmerged`, 128), with `--cached` too. Tools and agents ask it to list what to resolve.

## Question

Whether 40 to 70 ms per 1000 edited files matters to anyone, in which form a submodule's own changes are looked at,
and which of the refused answers comes first.

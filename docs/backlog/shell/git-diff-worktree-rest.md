---
area: shell
status: draft
title: git diff against the working tree, what Changesets, Storybook and agents still miss
created: 2026-12-29
why: "`git diff --name-only <rev>` says nothing of a submodule that was added or moved, with status 0"
sources: [review of PR 2029 beside git 2.56.1, "@changesets/cli 3.2.0", the git commands of storybook 11.1.2, "audit 2026-12-29 A27 A28", docs/backlog/shell/reference/git-audit-2026-12-29-b/a27.mts]
code: [packages/git/src/git.ts, packages/git/src/staged-names.ts, packages/shell/src/commands/_git-stat.ts, packages/git/src/worktree-pairs.ts]
---

## Context

Same repository, git 2.56.1 and rifty's shell (`session()` of `packages/shell/tests/_host-git.ts`).

- Submodule `sub` just added (`git add sub`), or its HEAD moved: `git diff --name-only HEAD` and `--name-status HEAD` print
  `sub` in git, nothing in rifty, both 0. The walk against the working tree takes only blobs.
- `diff.renames=copies`, `a` edited and `n` added: `--name-status HEAD` and `--name-only --diff-filter=d HEAD` answer in git,
  rifty refuses (`git.diff.copies`, 128). Changesets does not look at the status of the second one: `changeset status
  --since=main` says that no changesets were found, status 1; with git the plan and 0.
- Audit 2026-12-29 beside git 2.53.0, main `4622f9a03d`: `reference/git-audit-2026-12-29-b/a27.mts`, output `a27.txt`.
  - A27, S4, silent through Changesets. `diff.renames=copies`; a branch adds `.changeset/calm-pens.md` and edits
    `package.json` outside the packages. `diff --name-only --diff-filter=d --no-relative main`: git both paths, rifty
    `Not implemented: git.diff.copies`, 128, stdout empty. Without `--diff-filter`, and with `true` or no setting: as git.
    `getChangedChangesetFilesSinceRef` of `@changesets/git` 4.0.2 reads that stdout and not the exit code (read in its
    `dist/index.mjs`): no note. `changeset status --since=main` (CLI 3.2.0 on host Node, its `git` rifty's): an empty
    release plan, 0; with host git `lib-a` is in it. `changesets.mts`, output `changesets.txt`, same folder.
  - A28, S4, silent. Only the gitlink `packages/a/sub` moved on `topic` (both commits by the host's git: rifty has no
    `submodule` or `update-index`), an empty `packages/a/sub/` on the disk. `diff --name-only|--name-status|--stat main`:
    git `packages/a/sub`, rifty nothing, 0. `main topic`, `main...topic`, `--cached main`, `status`: as git.
    `getChangedPackagesSinceRef` asks the first form (read): `changeset status --since=main` exits 0, with host git 1, `Some
    packages have been changed but no changesets were found` (same run). Where: `packages/git/src/worktree-pairs.ts`.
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

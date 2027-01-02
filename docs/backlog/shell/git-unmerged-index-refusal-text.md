---
area: shell
status: draft
title: "git revert, cherry-pick and merge over an unmerged index refuse in git's words, not isomorphic-git's"
created: 2027-01-02
why: "the refusal reads `… unmerged files: function toString() { [native code] }. …` — the source of a JavaScript function where the files should be"
sources: [docs/backlog/shell/reference/git-records-2027-01-02.mts, docs/backlog/shell/reference/git-records-2027-01-02.txt, docs/backlog/shell/git-revert-refusal-after-write.md]
code: [packages/shell/src/commands/git.ts, packages/shell/src/commands/_git-merge.ts, packages/shell/src/commands/_git-commit.ts]
---

## Context

Found by the review of #2290. The index holds a conflict (`AA n`, the host's `git stash pop`; rifty makes no such
index itself). git 2.53.0 against rifty main `bbd24cd9be`, exit 128 in both:

| | git 2.53.0 stderr | rifty stderr |
|---|---|---|
| `revert HEAD` | `error: Reverting is not possible because you have unmerged files.` | `fatal: Modifying the index is not possible because you have unmerged files: function toString() { [native code] }. Fix them up in the work tree, and then use 'git add/rm as appropriate to mark resolution and make a commit.` |
| `cherry-pick side` | `error: Cherry-picking is not possible because you have unmerged files.` | the same as for revert |
| `merge side`, `merge --no-ff side` | `error: Merging is not possible because you have unmerged files.` | the same as for revert |
| `commit -m x` | `error: Committing is not possible because you have unmerged files.` | as git, `U<TAB>n` on stdout too (`_git-commit.ts:228`) |

git follows each `error:` with `hint: Fix them up in the work tree, and then use 'git add/rm <file>'`, `hint: as
appropriate to mark resolution and make a commit.` and `fatal: revert failed` (`cherry-pick failed`; merge `fatal:
Exiting because of an unresolved conflict.`).

The text is isomorphic-git 1.45.16's `UnmergedPathsError` (`${filepaths.toString}`, not called), thrown where its
`commit`, `merge` or `cherryPick` takes the index with `allowUnmerged: false`; `doRevert` (`git.ts:941`) and
`renderMergeError` (`_git-merge.ts:76`, merge and cherry-pick) print its `message`. Cherry-pick and merge write
nothing; revert has written and staged `f` before it (`git-revert-refusal-after-write`). `pull` over such an index: `git-merge-result`.

## Fix

Ask `unmergedPaths()` before each of the three, as `commit` does, and refuse with git's lines, 128. One refusal
function with the verb's word (`Reverting`, `Cherry-picking`, `Merging`; git's `error_resolve_conflict`,
`advice.c`). Red rows first beside git 2.53.

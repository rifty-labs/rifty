---
area: shell
status: draft
title: git revert refused over an add/add conflict has already written and staged the reverted file
created: 2027-01-01
why: "the refused revert leaves `f` reverted and staged (`M  f`), and the next commit takes it in; git 2.53.0 changes nothing"
sources: ["audit 2026-12-29 A25", docs/backlog/shell/reference/git-audit-2026-12-29-b/a25.mts, docs/public/compat/git.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Audit 2026-12-29 A25, S4. Loud refusal, with a change beside it. HEAD changes `f` (its text, or its mode 755 → 644); the
index holds an add/add conflict on `n` (stages 2 and 3 only). rifty's `stash pop` does not make it
(`git.stash.conflict`), nor `stash pop --index` (`n: already exists in index`), so the index and the marked `n` are the
host's after its `git stash pop`. `git revert --no-edit HEAD` on the host, `git revert HEAD` in rifty:

| | git 2.53.0 | rifty |
|---|---|---|
| exit, text | 128, `error: Reverting is not possible because you have unmerged files.` | 128, `fatal: Modifying the index is not possible because you have unmerged files: function toString() { [native code] }. …` |
| `f` afterwards | as in HEAD | as before the commit, staged: `M  f` (text `v1`, or mode 755) |
| `add n`, `commit` afterwards | — | 0; the commit holds `f` and `n` |

Beside it: `status --porcelain` with that index, git `AA n`, rifty ` M n`. The text, also of `cherry-pick` and
`merge`: `git-unmerged-index-refusal-text`.

Other conflicts, of the host's `git merge`, same script. Renamed here and deleted there (`status`: git `UD`, rifty
nothing), and add/add with our `n` on the disk (git `AA`, rifty nothing): `revert HEAD` writes and stages `f` too.
Deleted here and changed there (git `DU`, rifty `AM`): `git.revert.dirty-worktree`, `f` unchanged.

DD, AU, UA, UD, DU, AA, UU × the file on the disk, 32 rows, `rows-conflict.mts`, output `rows-conflict.txt`, same folder:
`status` shows the lowest stage as if it were the index entry; `f` is written before the refusal in the 10 rows where
that stage is what HEAD has (AU, AA, UD with one text in both stages), in none of the other 22. git writes in none.

Control, same script: `stash pop --index` over a stashed edit of `n` that the branch has moved on leaves `MM n`
(`Index was not unstashed.`); `revert HEAD` then refuses `git.revert.dirty-worktree`, `f` unchanged.

`reference/git-audit-2026-12-29-b/a25.mts`, output `a25.txt` (git 2.53.0, Node v24.16.0, main `4622f9a03d`). Where:
`planCleanRevert` / `doRevert`, `packages/shell/src/commands/git.ts` (the `checkout` of the paths runs before the
`commit` that refuses).

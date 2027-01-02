---
area: shell
status: draft
title: Merge settings and forms that git refuses go through with exit 0
created: 2026-12-24
why: "Found in the review of #1453, on main before it too: `cherry-pick` of what is already there, `pull.rebase`, `pull.ff`, `merge.ff`, merge attributes and `pull` without a branch end with 0 where git stops or does something else"
sources: [host git 2.53.0 beside rifty, docs/public/compat/git.md, "audit 2026-12-29 A06", docs/backlog/shell/reference/git-audit-2026-12-29/a06.mts, docs/backlog/shell/reference/git-audit-2026-12-29/a06b.mts]
code: [packages/git/src/merge.ts, packages/git/src/git.ts, packages/git/src/three-way.ts, packages/shell/src/commands/git.ts]
---

## Context

Each row: rifty exits 0. Uncommitted work is not touched by any of them.

| Case | git 2.53.0 | rifty |
|---|---|---|
| `merge.ff=only` or `pull.rebase=true` in `~/.gitconfig` or an `[include]`d file | as in `.git/config` | not read |
| `merge.ff` twice, the last of no known value: `only`, then `often` | the last known one, 128 | as without it |
| `branch.<name>.mergeoptions = --no-ff` | a merge commit | passed over |
| `rebase.autostash = often` beside a good `pull.autostash`; `merge.autostash = often` and `pull` | 128, bad value | passed over |
| `pull --rebase` after the remote branch was moved back, nothing new on it | drops the commits taken back, by its reflog | they stay under yours |
| a path with `-merge`, `-text` or `binary` in `.gitattributes` | 1 | merged line by line |
| `MERGE_HEAD` left by git | 128 | merges |
| `pull` on a branch that follows nothing; `pull up` when the branch follows `origin` | 1 | merges the remote's branch of that name |
| `pull <url>` | leaves `refs/remotes/origin/*` | moves them to the other repository's branches |
| `pull --prune-tags` | 129, no such option | deletes local tags the remote has not |
| `remote.origin.fetch` that writes the current branch, then `pull` | 0, files follow | the branch moves, the files do not |

`MERGE_HEAD` left by git (audit 2026-12-29 A06, S4, silent): with `.git/MERGE_HEAD` there, `merge other` fast-forwards,
`merge --no-ff other` makes a merge commit, and over HTTP `fetch origin main` then `merge FETCH_HEAD` fast-forwards and a
later `pull` takes the next commit of the server: each exits 0, the branch and the files move, `MERGE_HEAD` stays. git 2.53.0 refuses `merge`
(`fatal: You have not concluded your merge (MERGE_HEAD exists).`, 128; `a` stays as it was) and `pull --no-rebase . other`
(`Exiting because of unfinished merge.`, 128). rifty makes no such state itself (`merge --no-commit` →
`git.merge.no-commit`); after it `commit` → `git.commit.MERGE_HEAD` and `status` says nothing of the merge.
`reference/git-audit-2026-12-29/a06.mts`, both sides (git's `FETCH_HEAD` by `fetch .`, which rifty refuses), and `a06b.mts`,
rifty over the host's `git http-backend`; outputs `a06.txt`, `a06b.txt`. Where: `packages/git/src/merge.ts` reads no `MERGE_HEAD`. Open PR #2100 (not merged) is about
finishing such a merge.

Refused, where git goes on; nothing lost:

- two best common ancestors that conflict: git goes on with the markers in the files; more than two;
- `merge FETCH_HEAD` with several branches for a merge in it (`git fetch origin side third` of the host's git): an octopus;
- `cherry-pick` onto an unborn branch;
- a `pull` that needs a rebase; `pull.autostash` or `rebase.autostash` over an edit when `pull` is to rebase. When it
  merges, they and `merge.autostash` are passed over: an edit in the way refuses the merge;
- `pull --rebase=<value>` other than `true`, `false`, `merges`, `interactive` (`no`, `1`, `m`), as `git.pull.rebase`;
- `pull` with `pull.rebase` or `--rebase`, over an edit of a file marked `--assume-unchanged` or a submodule only staged;
- `pull <url>` without a remote `origin`; `pull origin +topic`.

A tree that records a directory with nothing but empty directories in it: git leaves it out of the merge, rifty keeps
it. `git mktree` can write such a tree, `git add` and `git commit` do not. A recorded empty directory in a directory the
merge does not change: git keeps it after `reset --hard` and drops it after `clone`, by what its index has cached; rifty
always keeps it.

The message of `merge side~1`: git says `Merge branch 'side' (early part)`, rifty `Merge commit 'side~1'`.

Renames: `shell/git-merge-renames`. Conflict state itself (markers, `MERGE_HEAD`, `--abort`, `--continue`):
`shell/git-state-workflows-reflog-conflicts-patches`.

A boolean setting written `0x0` or `0k` (`core.warnAmbiguousRefs`, `checkout.guess`) is refused as a bad value; git takes it.

`checkout -b` and `switch -c` with a start: a disk that fails midway leaves a new branch, and the error does not say so
(`git branch` does; seen with the judge of `git-branch.fault.test.ts`).

`@` for `HEAD` is unknown in
any revision. `git-push.ts` and `switch-ref.ts` still ask `git.resolveRef`, which takes the target of a symbolic ref for a
short name (`follow` in `refs.ts` does not).

`merge` before the first commit, refused over a file in the way: git says `fatal: read-tree failed`, 128; rifty as for a
fast-forward, `Aborting`, 1. `pull origin` on a detached HEAD: git fetches, then stops with 1 and advice; rifty without the advice, 128.

`pull` over an index with unmerged entries (left by the host's git): git stops before the fetch, `Pulling is not possible
because you have unmerged files`, 128; rifty in other words, 128 or 2, without a rebase after the fetch.
`pull origin v2`, a tag of a file or a directory: git says there are no candidates, 1; rifty names the object, 128.
`pull --rebase` of a branch that follows nothing: git asks for a branch `to rebase against`, rifty `to merge with`; before
the first commit with a staged file git says `Updating an unborn branch`, rifty `cannot pull with rebase`, both 128.
`pull up` on a detached HEAD, `up` without `remote.up.fetch`: git merges its HEAD, rifty refuses (`You are not currently on
a branch.`), 128.

An edit on the disk of a file the merge changes, beside a conflict elsewhere: git names the edit, rifty the conflict.

On a branch that is a symbolic ref to itself `status`, and `reset` with a name that could be a file, end with
isomorphic-git's `InternalError`, nothing written. `reset <file>` there takes the file out of the index, as git does, and
then ends with that error, 128; git with 0. A bare `reset` does the same to the whole index. `reset <commit>` with `HEAD`
behind more than five symbolic refs: git moves the last one, rifty refuses, 128 (`your current branch appears to be broken`).

`.git/HEAD` written by hand, with several blanks after `ref:` or an id in capitals: `reset HEAD` ends with isomorphic-git's
`NotFoundError`, the index stays; git resets.

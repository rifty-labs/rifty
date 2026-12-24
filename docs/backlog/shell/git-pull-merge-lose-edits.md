---
area: shell
status: draft
title: git pull and git merge overwrite uncommitted edits and untracked files
created: 2026-12-24
why: work that was never committed is gone, status 0 and not a word
sources: [host git 2.53.0 beside rifty, review of PR 1490]
code: [packages/git/src/git.ts, packages/git/src/switch-tree.ts]
---

## Context

Upstream changes `a` and adds `new`; measured in an ordinary clone.

| Here, not committed | git 2.53.0 | rifty `pull` | rifty `merge` |
|---|---|---|---|
| `a` edited and staged | 1, nothing moves | 0, the edit is gone | 0, the edit is gone |
| `a` edited | 1, nothing moves | 128, the file stays, HEAD and the index have moved | 0, the edit is gone |
| a file `new` of one's own | 1, nothing moves | 128, the file stays, HEAD and the index have moved | 0, the file is gone |
| another file staged | 0, it stays staged | 0, the edit is gone | not measured |

Also `git pull origin side` merges into `side`, or fails without a local `side`; git merges into the
current branch.

To do: `merge` with `noUpdateBranch` for the commit, then `switchTree` from HEAD to it (it refuses
what would be lost, as `checkout` does), then the ref. The first pull into an unborn branch goes this
way already. The same for `merge`.

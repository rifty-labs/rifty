---
area: shell
status: draft
title: git stash push drops a file saved while it runs, as git does, and keeps an edit of a clean file git resets
created: 2027-01-01
why: "an edit saved to a stashed file after the stash is recorded and before the worktree is reset is in neither the stash nor the disk, exit 0"
sources: ["audit 2026-12-29 A19", docs/backlog/shell/reference/git-audit-2026-12-29-b/a19.mts]
code: [packages/git/src/git-stash.ts, packages/git/src/worktree-entry.ts]
---

## Context

Audit 2026-12-29 A19, S4. Silent. `f` and `clean` committed, `f` edited to `edit 1`, `git stash`; another writer acts
after the stash is recorded and before the reset. rifty: the write runs from the Memory VFS write of
`.git/logs/refs/stash`; git 2.53.0: from a `reference-transaction` hook on `committed` of `refs/stash`. Both exit 0.

| writer | git 2.53.0 | rifty |
|---|---|---|
| none (control) | `f` = `base`, `stash:f` = `edit 1` | same |
| saves `edit 2` over `f` | `f` = `base`, `stash:f` = `edit 1`: `edit 2` gone | same |
| puts a directory `f` with `f/notes` | `f` = `base`, `f/notes` gone | same |
| saves `clean edit` over the clean `clean` | `clean` = `clean base`: the edit gone | `clean` = `clean edit` kept |

How wide the window is in a browser tab: not measured. Reachable there (Playground, an editor saving during `git stash`):
not checked.

`reference/git-audit-2026-12-29-b/a19.mts`, output `a19.txt` (git 2.53.0, Node v24.16.0, main `4622f9a03d`). Where:
`packages/git/src/git-stash.ts` (the file read for the stash, then the reset of the worktree after `logStash`),
`removeFile` / `placeEntry` in `packages/git/src/worktree-entry.ts`.

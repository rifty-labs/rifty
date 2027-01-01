---
area: shell
status: draft
title: Two makeGit clients over one repository lose a setting or a stash
created: 2027-01-01
why: "two `addRemote` calls of two clients at once both resolve and one remote is written; a `stash push` during another client's `stash drop` of the last entry is left without a ref"
sources: ["audit 2026-12-29 A12", "audit 2026-12-29 A13", docs/backlog/shell/reference/git-audit-2026-12-29/a12.mts, docs/backlog/shell/reference/git-audit-2026-12-29/a13.mts]
code: [packages/git/src/repo-config.ts, packages/git/src/stash-log.ts]
---

## Context

Two `makeGit({ fs: vfsToGitFs(…), dir: '/r' })` over one VFS. Silent, both. In `a12.mts` three shell commands at once
(`remote add one`, `remote add two`, `config t.x 1`) keep all three, and one client's own two `addRemote` calls keep
both. The shell's `stash` beside another client: not checked (the audit read it as out of reach).

- `addRemote('one', 'url1')` of one client and `addRemote('two', 'url2')` of the other at once: both fulfilled,
  `remote -v` lists `two` alone. Audit 2026-12-29 A12, S4. Beside it, `.git/config.lock`
  left there: git 2.53.0 `remote add one url1` → `could not lock config file .git/config: File exists`, 128, nothing
  written; rifty's `git remote add` writes, 0 (compat «Two writers at once»; for an upstream `shell/git-branch-other-forms`). Where: `writeSetting`,
  `packages/git/src/repo-config.ts`.
- `stash('drop')` of the only entry by client A, held by the script at its unlink of `logs/refs/stash`; client B's
  `stash('push')` completes meanwhile (its list shows two). Then A resolves; the list is empty, neither `refs/stash` nor
  `logs/refs/stash` is there, B's push has reset the worktree; its commit is read by its id (`log -1 <id>`), no ref names it. Audit
  2026-12-29 A13, S4. git: not checked. Where: `dropStash`, `publish`, `packages/git/src/stash-log.ts`.

`reference/git-audit-2026-12-29/a12.mts`, `a13.mts`, outputs `a12.txt`, `a13.txt` (git 2.53.0, Node v24.16.0, main
`45f45b5e25`).

---
area: playground
status: draft
title: SCM skips a new untracked file when an index name contains a literal backslash
created: 2026-12-16
why: The Git panel misses an untracked file until another change triggers a refresh.
sources: [PR #793 review, ADR-0599]
code: [packages/git/src/status.ts, packages/workbench/src/workers/scm-revision-reach.ts, packages/workbench/src/workers/playground-session-tools-owner-reach.contract.test.ts]
---

## Context

Reproduced on main `650a7269c` with the owner reach contract's `session()`
(Node 24.16.0, Memory VFS, real Git adapter). Its `.gitignore` includes `dist`.
Run `await s.quiesce()` after each step.

1. Write `dist/f`.
2. `await s.git.add('dist\\f', { force: true })` (one literal backslash in the index).
3. Remove the `dist` directory recursively.
4. Write a regular file named `dist`.

Step 4 gives zero automatic refreshes. The panel retains only the staged and
working `AD` rows for `/dist\f`. An explicit refresh also shows `?? /dist`.
In `statusSkips`, the index check for `dist` or a `dist/` prefix misses this spelling.
Separate from following a linked `.gitignore` (backlog `shell/git-gitignore-link-followed`).

Without an intervening explicit refresh, writing an unrelated visible
`neighbor` and settling repairs the omission on main.

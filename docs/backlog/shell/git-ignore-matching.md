---
area: shell
status: draft
title: Ignore rules are not matched as git matches them
created: 2026-12-24
why: "`git stash pop` overwrites an untracked file git keeps; a switch refuses every ignored file in the way, because the matcher cannot be trusted to say which ones git may overwrite"
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-switch-generated.integration.test.ts, docs/public/compat/git.md]
code: [packages/git/src/git-stash.ts, packages/git/src/status.ts, packages/git/src/add.ts, packages/git/src/switch-tree.ts, packages/shell/tests/git-switch-tree.integration.test.ts, packages/workbench/src/workers/workbench-project-vfs.test.ts, packages/workbench/src/workers/playground-session-tools-owner-reach.contract.test.ts]
---

## Context

Rules go through the `ignore` package (7.0.5, and isomorphic-git's own copy). Reproduced
differences from git 2.53.0:

| Rules | Path | git | `ignore` |
|---|---|---|---|
| `[!g]one`, `[^g]one` | `gone` | not ignored | ignored |
| `gone`, then `!gone/` | `gone/f` | not ignored | ignored |
| `?` | `é` (two bytes) | not ignored | ignored |

Callers:

- `git-stash.ts` `ignoredCollision`: **loses a file on main.** `git add gone; git stash push`, then
  the rule `[!g]one` in `.git/info/exclude`, `echo mine > gone; git stash pop`: git exits 1 and keeps
  `gone`; rifty exits 0 and `mine` is gone. The same with `apply`, `[^g]one`, and `?` over `é`.
- `status.ts` `statusSkips` and isomorphic-git's `status`, `statusMatrix`, `add`: a file is hidden or
  not staged; nothing is deleted.
- `switch-tree.ts` asks no matcher: any untracked file in the way is refused. Before that it lost
  files by the first two rows.
- `git clean` and `git stash -u` do not exist (loud errors); written later, they ask the same matcher.

Related: `shell/git-ignore-pruning` (nested negations in status and add),
`shell/git-status-ignored-replacements`.

## Direction

git's own matching (`dir.c`, `wildmatch.c`) for every caller above, compared with
`git check-ignore` over generated patterns and paths. It ends by removing the refusal: a switch
overwrites an ignored file as git does. These must return to git's result:

- the node_modules row in `workbench-project-vfs.test.ts` (`checkout old`, `checkout -b n old`);
- "branch switch to a branch tracking a file in an ignored dir" in
  `playground-session-tools-owner-reach.contract.test.ts`: the plain switch passes, no `force`;
- `IGNORED` in `git-switch-tree.integration.test.ts`, `ignoredInTheWay` in the generator, the ⚠️ in
  compat.

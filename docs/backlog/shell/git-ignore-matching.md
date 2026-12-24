---
area: shell
status: draft
title: Ignore rules are not matched as git matches them
created: 2026-12-24
why: a switch refuses every ignored file in the way, where git overwrites it; status and add hide or stage other files than git
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-switch-generated.integration.test.ts, docs/public/compat/git.md]
code: [packages/git/src/ignore-rules.ts, packages/git/src/status.ts, packages/git/src/add.ts, packages/git/src/switch-tree.ts, packages/shell/tests/git-switch-tree.integration.test.ts, packages/workbench/src/workers/workbench-project-vfs.test.ts, packages/workbench/src/workers/playground-session-tools-owner-reach.contract.test.ts]
---

## Context

`git stash` asks `ignore-rules.ts`, compared with `git check-ignore` over random rules and trees. The
other callers go through isomorphic-git's `isIgnored`, over the `ignore` package. Reproduced
differences from git 2.53.0:

| Rules | Path | git | `isIgnored` |
|---|---|---|---|
| `[!g]one`, `[^g]one` | `gone` | not ignored | ignored |
| `gone`, then `!gone/` | `gone/f` | not ignored | ignored |
| `?` | `é` (two bytes) | not ignored | ignored |

Callers:

- `status.ts` `statusSkips` and isomorphic-git's `status`, `statusMatrix`, `add`: a file is hidden or
  not staged; nothing is deleted.
- `switch-tree.ts` asks no matcher: any untracked file in the way is refused. Before that it lost
  files by the first two rows.
- `git clean` and `git stash -u` do not exist (loud errors); written later, they ask the same matcher.

`core.ignorecase` is read from `.git/config` alone: with `[include]` of a file that turns it on, the
rules `*` and `!GONE` cover `gone` for rifty, and `stash pop` overwrites it where git refuses.

Related: `shell/git-ignore-pruning` (nested negations in status and add),
`shell/git-status-ignored-replacements`.

## Direction

`ignore-rules.ts` for every caller above. It ends by removing the refusal: a switch
overwrites an ignored file as git does. These must return to git's result:

- the node_modules row in `workbench-project-vfs.test.ts` (`checkout old`, `checkout -b n old`);
- "branch switch to a branch tracking a file in an ignored dir" in
  `playground-session-tools-owner-reach.contract.test.ts`: the plain switch passes, no `force`;
- `IGNORED` in `git-switch-tree.integration.test.ts`, `ignoredInTheWay` in the generator, the ⚠️ in
  compat.

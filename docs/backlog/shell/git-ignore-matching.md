---
area: shell
status: draft
title: A switch refuses an ignored file in its way, where git overwrites it
created: 2026-12-24
why: a commit that tracks `dist/` or `node_modules/`, ignored now, cannot be entered without `-f` or moving the files
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-switch-generated.integration.test.ts, docs/public/compat/git.md, "#1442"]
code: [packages/git/src/switch-tree.ts, packages/git/src/ignore-rules.ts, packages/shell/src/commands/git.ts, packages/shell/src/commands/_git-restore.ts, packages/shell/src/commands/_git-switch.ts, packages/shell/tests/git-switch-tree.integration.test.ts, packages/workbench/src/workers/workbench-project-vfs.test.ts, packages/workbench/src/workers/playground-session-tools-owner-reach.contract.test.ts]
---

## Context

`stash`, `status` and `add` read the rules as git does (`ignore-rules.ts`). `switch-tree.ts` asks no rules:
any untracked file in the way is refused.

Overwriting an ignored file is safe only if it is not in the index because the user left it out. Some
shell commands leave another index than git. With `dist` ignored here and tracked by the target, git 2.53.0
refuses the switch after each of these, and a switch that overwrites ignored files loses `dist`:

- edit `src`, `git mv src dist`: `dist` is not in the index;
- stage `dist`, edit it, `git rm --cached dist`: git refuses the `rm`;
- commit `dist`, `git rm --cached dist`, then `git reset -- .` or `git restore --staged .`: the entry does
  not come back;
- `git switch` in the middle of a merge: git refuses any switch.

`core.ignorecase` is read from `.git/config` alone: with `[include]` of a file that turns it on, the
rules `*` and `!GONE` cover `gone` for rifty, and `stash pop` overwrites it where git refuses.

`git clean` and `git stash -u` do not exist (loud errors); written later, they ask the same matcher.

## Direction

First the shell's commands leave git's index, compared with git after every step of random command
sequences. Then the refusal goes. These return to git's result:

- the node_modules row in `workbench-project-vfs.test.ts` (`checkout old`, `checkout -b n old`);
- "branch switch to a branch tracking a file in an ignored dir" in
  `playground-session-tools-owner-reach.contract.test.ts`: the plain switch passes, no `force`;
- `IGNORED` in `git-switch-tree.integration.test.ts`, `ignoredInTheWay` in the generator, the ⚠️ in
  compat.

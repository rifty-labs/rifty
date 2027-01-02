---
area: playground
status: draft
title: The starter commit commits a branch without commits beside no commit but its own, and rebuilds the index
created: 2027-01-02
why: at the next open such a branch gets a root "Initial commit" of the working tree and the index is rebuilt from it; git commits nothing by itself, and what the user staged is lost
user_story: As a developer who started history over (`rm -rf .git && git init`) and staged only some files, I want my repository left as I made it, but today the next reload commits every file as rifty's "Initial commit".
sources: [packages/workbench/src/glue/git-initial-baseline.contract.test.ts, docs/backlog/playground/reference/h61-unborn-commands-probe.json, H61 (fix manager 2, 2027-01-02)]
code: [packages/workbench/src/glue/git-initial-baseline.ts, packages/workbench/src/workers/workbench-owner-runtime.ts]
---

## Context

Declared since H61 (`docs/public/compat/git.md`, row "Playground starter commit"). By code and the
contract rows under "declared:" in `git-initial-baseline.contract.test.ts` (they call
`ensureStarterInitialCommit` directly):

- A repository the user made with no commit (`rm -rf .git && git init`, `git add package.json`): the
  starter commit (every open) finds HEAD on a branch that never got a ref and no commit but its own,
  deletes `.git/index` and commits the working tree (ignored paths and `node_modules` left out) as
  `Initial commit`, author `rifty <rifty@localhost>`. The H61 step-1 probe saw the same after `git
  switch -c x` in such a repository, the root on `x` (`reference/h61-unborn-commands-probe.json`, row
  "no commits yet: switch -c").
- A starter whose branch ref the user removed, beside the starter commit alone: a new root of the
  working tree, edits since the first one included. A tag or a remote-tracking ref beside it does not
  hold it back, and keeps its commit.
- The same where the one commit is the user's own but equal to the starter's: a root `Initial commit`
  made with no `user.name` and `user.email` set (rifty's default is `rifty <rifty@localhost>`), then the
  ref removed. That commit stays in `.git/objects`, named by nothing (probed, as on main).
- What is lost: the staged selection, and staged content that differs from the working tree (its
  blob stays, named by nothing).
- The returned oid is recorded for the first install of the open (`starterInitialOids`,
  `workbench-owner-runtime.ts`), so that install may amend its `package-lock.json` into this root
  (read from code, not run).

git 2.53 leaves both: `No commits yet`, the index as it was.

On disk these are the states an interrupted starter leaves (the first open ended between `git init`
and its commit), which the starter must finish. Nothing tells them apart today.

## Question

Whether the starter commit should run only when it made `.git` in the same call (variant of the H61
author): an open that ended before its commit would then be left with no commit, as a user's `git
init`, unless the starter's own states are recognised (no marker exists; a new one is a new
mechanism, not taken in H61). This would also change the removed-ref row above. Dedup:
`starter-initial-commit-git-refusal-keeps-project-closed.md` (same baseline: broken and missing refs,
HEAD and `config` at open); `create-scratch-clean-same-starter-rematerializes.md` is about reseeding.

---
area: shell
status: draft
title: "`git commit -a`, `-i`, `<path>` and other verbs run the hooks of the repository"
created: 2026-12-23
why: husky's checks are skipped by `git commit -am`
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/_git-hooks.ts, packages/shell/src/commands/git.ts]
---

## Context

`git commit` of what is staged runs its four hooks (`_git-commit-turn.ts`: a hook can run git, so the
repository turn and the owner's queue are free then, and HEAD is checked after). What is left:

**`git commit -a`, `-i`, `-o`, `<path>`, `--amend --only`** (git 2.53, 2026-12-27). No hook runs, the
commit names them. git gives these hooks an index of their own: `.git/index.lock` for `-a` and `-i`,
`.git/next-index-<pid>.lock` for the others, by its absolute path in `GIT_INDEX_FILE`. What a hook adds
there is in the commit; the index of the repository changes only when the commit is made. Meanwhile
`index.lock` stands, so another commit gets 128 before its own `pre-commit` and before it writes
`COMMIT_EDITMSG`; one started by the hook, with that `GIT_INDEX_FILE`, goes on. Two traps of a first try
(3a136ab90d, in the history of #1710):

- Two takes of one Web Lock in one turn: Chromium gives a freed lock out only in a later task, so a commit
  with `commit-msg` and no `pre-commit` refused itself, 128. Node gives it at once: only a browser shows it.
- The question asked only before the message was written: the other commit's `pre-commit` had staged its
  fix by then, and both commits ended with 128. git: the first is made, `pre-commit` runs once.

**The rest.** Other verbs with hooks (`merge`, `checkout`, `pull`) say nothing. `post-index-change`,
`reference-transaction` and `post-rewrite` on amend get a warning only. Silent: a commit from the Source
Control panel (`playground-session-tools-owner.ts`), and a `core.hooksPath` set in `~/.gitconfig` or an
`[include]`d file. And a `pre-push` that appears while a push without one reads the remote's refs: git 2.53
runs it. In Workbench the owner's queue puts that write after the push; without a queue (`createSandbox`
no-COI, a bare `Shell`) the push goes unchecked, if the program writes the hook beside its own push.
A `pre-push` that makes a repository of the caller's directory (`git init` there): git sends, rifty refuses, 128.

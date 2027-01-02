---
area: playground
status: draft
title: The starter initial commit takes a damaged HEAD or branch ref for an unborn one — drops the index, then locks the project or starts a new history
created: 2027-01-02
why: At open, a HEAD that resolves to no commit counts as a fresh starter. The user's .git/index (staged content) is deleted first; then either git refuses and the project stays closed, or a new root commit goes on the branch and the earlier history is reachable from nothing
user_story: As a developer whose .git/HEAD, branch ref or config got damaged, I want the project to open with my index and history as they were so I can repair the file in the terminal, but today a reload deletes the index and either does not open the project or replaces the branch's history with a new Initial commit.
sources: [docs/backlog/playground/reference/h60-failed-reopen-evidence.md, H60 (fix manager 2, 2027-01-02)]
code: [packages/workbench/src/workers/workbench-owner-runtime.ts, packages/workbench/src/glue/git-initial-baseline.ts]
---

## Context

Observed 2027-01-02 on the H60 fix (`4ea4e02f34`), Chromium, Playground with COI: terminal
`rm .git/refs/heads/main` (HEAD unborn), `echo '[broken' >> .git/config`, Cmd-S, reload →
launcher, toast `Project reopen failed: Playground project session-tools construction and cleanup
failed`. Evidence: `reference/h60-failed-reopen-evidence.md` (toast and launcher only; no owner
log for this row).

Chain, read from code: `workbench-owner-runtime.ts` (Playground branch of project creation) runs
`ensureStarterInitialCommit` inside the same `try` as session tools. With HEAD unborn
`headCommitOid` is null → `resetInterruptedStarterIndex` deletes `.git/index` →
`stageInitialTree` → `status()`, which throws `NotImplementedError('git.config', 'bad config
line …')` on such a file (`config-text.ts`). The `catch` closes runtime and project VFS; the open
fails. H60 guards only the panel's first read (`playground-scm.ts`).

**User data first.** `resetInterruptedStarterIndex` runs before git's refusal of a damaged HEAD,
ref or config (a link loop fails earlier and keeps the index): every such open, failed or not, has
deleted `.git/index`; content staged but not in the worktree stays only as an unnamed blob. After a
failed open HEAD stays without a commit, so the next open repeats the same steps.

States that reach it (2027-01-02, real facade + owner VFS, main `a2e57ba5bf`; three commits, one
staged edit, then the damage):

| State | Open |
|---|---|
| branch ref garbage, empty (with no line in `packed-refs`), cut short, a directory or gone (`main` or another branch); `refs/` gone; `packed-refs` garbage with no loose ref; HEAD names a branch with no commit | index dropped, **new root `Initial commit` on the branch**; the old commits are in `.git/objects`, no ref or log names them |
| `.git/HEAD` garbage, empty, a directory or gone | index dropped, `NotFoundError`, project closed |
| no commit + `.git/config` git refuses | index dropped, `NotImplementedError`, project closed |
| link loop in `HEAD`, the ref, `refs`, `packed-refs` or `.git`; `.git` file with no or a missing `gitdir:` | index kept, `VfsError` / `EINVAL`, project closed |
| detached HEAD; ref only in `packed-refs`; ref or HEAD naming a missing object | untouched |

git 2.53 on a garbage or empty ref: `log` → `fatal: your current branch appears to be broken`,
`commit` → `fatal: cannot lock ref 'HEAD': … reference broken`; it starts no new history there.

## Since H61

The starter commit commits only what a starter leaves: no HEAD yet or HEAD on a branch, no branch
ref, no object of others (`packages/workbench/src/glue/git-initial-baseline.contract.test.ts`; "stops
there" = returns before the index, no error). By row:

- 1 and 2: stops there. Left: a removed ref beside the starter commit alone is still committed
  (declared: `starter-commit-user-repository-without-commits.md`); beside it a `HEAD` naming a branch git
  refuses (`ref: refs/heads/a..b`): index rebuilt, project closed, as before; text refs in a circle
  (`HEAD` holding `ref: HEAD`): index kept, project closed, as before.
- 3: stops there beside commits of the user's; the project opens and Source Control shows git's refusal
  (H60; browser row in `tests/e2e/starter-commit-keeps-broken-branch.spec.ts`). Left: beside no commit
  but the starter's own (ref of a starter removed, `config` broken) index dropped, project closed.
- 4: a loop in `HEAD` or `.git` and every `.git` file: stops there. Left: a loop in the branch ref,
  `refs` or `packed-refs`, as in the table, and one in place of an object under a removed ref.

## Question

What the baseline does when git refuses the repository at open beside no commit but its own: fail
the open (today), skip the baseline and leave the project open, or something else; the same for a
link loop under the branch ref; and, separately, whether a failing disk (ADR-0357's exact `VfsError`
with a storage code, which still fails the open for the panel after H60) keeps failing it here. Dedup: no item on the starter baseline at open (searched `ensureStarterInitialCommit`,
`unborn`, `initial commit` in `docs/backlog/`, traps, §Declined).

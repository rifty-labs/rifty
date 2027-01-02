---
area: playground
status: draft
title: A repository git refuses keeps a Playground project with an unborn HEAD closed at open
created: 2027-01-02
why: With HEAD naming no commit, the starter initial commit runs status() at open; a .git/config git refuses there fails the open as H60 fixed for the Source Control panel, with the terminal that could repair the file
user_story: As a developer whose branch has no commit yet, I want a bad line in .git/config to leave the project open so I can fix it in the terminal, but today the project does not reopen after a reload.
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

Also from code: every such failed open has already deleted the user's `.git/index` (staged
state) before `status()` throws, and records no initial OID, so the next open repeats the same
steps.

## Question

What the baseline does when git refuses the repository at open: fail the open (today), skip the
baseline and leave the project open, or something else — and, separately, whether a failing disk
(ADR-0357's exact `VfsError`, which still fails the open for the panel after H60) keeps failing
it here. Dedup: no item on the starter baseline at open (searched `ensureStarterInitialCommit`,
`unborn`, `initial commit` in `docs/backlog/`, traps, §Declined).

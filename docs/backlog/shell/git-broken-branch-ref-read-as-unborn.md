---
area: shell
status: draft
title: git status, log and branch do not say a broken branch ref is broken
created: 2027-01-02
why: on a ref file that is no oid git 2.53 says the branch is broken; rifty's status and log say it has no commits yet and branch lists it (or prints nothing), so the terminal hides that the history is still there
sources: [docs/backlog/shell/reference/git-broken-branch-ref-git-2.53.txt, docs/backlog/shell/reference/git-broken-branch-ref-rifty.txt, packages/shell/tests/git-commit.integration.test.ts, H61 (fix manager 2, 2027-01-02)]
code: [packages/shell/src/commands/_git-status.ts, packages/shell/src/commands/_git-log.ts, packages/shell/src/commands/_git-branch.ts, packages/git/src/commit-tree.ts, packages/git/src/refs.ts]
---

## Context

Observed 2027-01-02: one commit, then `.git/refs/heads/main` made garbage, empty, or its oid cut at
20 characters. git 2.53.0 on the host, rifty's shell on the memory VFS; commands and outputs in the
two reference files:

| Command | git 2.53 (all three states) | rifty |
|---|---|---|
| `git status` | no `On branch` line, `No commits yet`, exit 0 | `On branch main`, `No commits yet`, exit 0 |
| `git status --short --branch` | `## ` with no newline, exit 0 | `## No commits yet on main`, exit 0 |
| `git log` | `fatal: your current branch appears to be broken`, 128 | `fatal: your current branch 'main' does not have any commits yet`, 128 |
| `git branch` | `fatal: failed to resolve HEAD as a valid ref`, 128 | `* main` (garbage, cut) or nothing (empty), exit 0 |
| `git commit` | `cannot lock ref 'HEAD': … reference broken`, 128 | the same for garbage and empty (parity rows in `git-commit.integration.test.ts`); cut not run |

A removed ref is a branch without commits in both, all four answers alike.

The facade already tells a broken ref from a missing one: `commit` refuses in `assertUnborn`
(`packages/git/src/commit-tree.ts`, `BrokenBranchError`), `reset`/`merge`/`switch` read HEAD through
`readHead` (`refs.ts`); `_git-status.ts` and `_git-log.ts` read HEAD as absent on either.
Since H61 the Playground starter commit leaves such a branch as it is, so a user meets these answers
after a reload.

Dedup: `git-status-other-forms.md`, `git-log-other-forms.md`, `git-branch-other-forms.md` list
other forms; `git-merge-result.md` (a HEAD chain past five symbolic refs) already prints `appears to
be broken`; PR #2353's `playground/starter-initial-commit-git-refusal-keeps-project-closed.md`
records git's `log`/`commit` answers on a broken ref for the starter commit, not the terminal; none
in traps or §Declined.

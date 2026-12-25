---
area: shell
status: draft
title: git checkout / git switch do not say where the branch stands to its upstream
created: 2026-12-24
why: after a clone git tells on every switch whether there is something to push or pull; rifty is silent
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-switch-tree.integration.test.ts]
code: [packages/git/src/switch-ref.ts, packages/git/src/left-behind.ts, packages/shell/src/commands/_git-checkout.ts]
---

## Context

`git checkout main`, `main` following `origin/main`; git 2.53.0 on stdout:

| State | git | rifty |
|---|---|---|
| equal | `Your branch is up to date with 'origin/main'.` | nothing |
| ahead | `Your branch is ahead of 'origin/main' by 1 commit.` + `  (use "git push" to publish your local commits)` | nothing |
| behind | `Your branch is behind 'origin/main' by 1 commit, and can be fast-forwarded.` + `  (use "git pull" to update your local branch)` | nothing |
| upstream deleted | `Your branch is based on 'origin/main', but the upstream is gone.` + `  (use "git branch --unset-upstream" to fixup)` | nothing |
| a carried-over file that became a link / got only another mode / has a non-ASCII name | `T`, `M`, the name quoted | `M`, no line, the name as is |
| `git reset` lists a file that became a link / a directory | `T` | `M` / `D` |
| leaving loose commits with `advice.detachedHead=false` / `core.abbrev=12` | no advice on `git branch`, 12 characters | the advice, 7 characters |
| a new branch with `branch.autoSetupRebase=always` | `… by rebasing.`, `branch.<name>.rebase=true` | neither |
| a new branch with `branch.autoSetupMerge=inherit` | stderr: `warning: asked to inherit tracking from …` | no warning; no upstream, as in git |
| `checkout <name>` with a name isomorphic-git cannot write (`v2./x`, `a"b` with an upstream) | makes the branch | refused, nothing changes |
| a followed branch `main.merge` beside `main` | keys of its own | written under `branch.main` (isomorphic-git reads the name as section and key) |
| a remote with a `^refs/heads/<name>` fetch line | makes `<name>` without an upstream | `Not implemented: git.fetch.negative-refspec`, nothing changes |
| `switch <name> --` | switches | `Not implemented: git.switch.` |
| `checkout -f` on an unborn branch | `fatal: You are on a branch yet to be born` | `fatal: Could not find refs/heads/<name>.` |
| two changed files `d/x`, `d/y` in a directory that becomes the file `d` | refusal names `d/x` | names both |
| `d/x` there staged, then edited again | one block of local changes | the block twice |
| `git rm --cached d/x`, then the untracked file `d` in place of the directory | `d` would be overwritten | overwritten, and once more as removed |
| `submodule.recurse=true` in `~/.gitconfig` (no global config is read), a changed submodule in a directory that becomes a file | refused, the change stays | switches, the change is gone |
| `submodule.recurse = " 0"` or an empty directory alone in that submodule | switches | `git.submodule.recurse` |
| `submodule.recurse` in a `config.worktree` without `extensions.worktreeConfig`, which git does not read | switches | `git.submodule.recurse` |
| `submodule.recurse=true`, `reset --hard`, a changed and staged file in a submodule | puts the submodule's files back too | leaves the submodule alone, 0 |

`git status` has the upstream lines too. Contract sketch: one count of commits on each side for both
commands; RED rows go into the table test beside git.

---
area: shell
status: draft
title: git config reports different values, origins and errors on unusual input
created: 2026-12-29
why: a script can split one value into two, write to a different subsection or overwrite a locked config
sources: [review of PR 2059, Git 2.53.0 and 2.56.1]
code: [packages/git/src/config-text.ts, packages/git/src/repo-config.ts, packages/shell/src/commands/_git-config.ts]
---

## Context

Shell, when extending [git config](../../public/compat/git.md). Run in a fresh
repository with only the given text in `.git/config`. Both Git versions agree.

| Input or command | Git | rifty |
|---|---|---|
| `[a]` then `x = A<NUL>B`, `config --list -z` | `a.x\nA\0` | `a.x\nA\0B\0` |
| `git -C .git config --show-origin a.x` for an existing key | `file:config` | `file:.git/config` |
| `git config -- --list` | lists | invalid key, exit 1 |
| `git config --get-regexp '{1'` | invalid key pattern, 6 | silent 1 |
| `git config --get-regexp '(a)\1'` on `a.x` alone | no match, 1 | `shell.grep.back-reference`, 128 |
| `[branch.Main]` then `merge = old`, `config branch.Main.merge new` | appends in the old section, both values under `branch.main.merge` | adds `[branch "Main"]` |
| UTF-8 BOM then `[a] #` and byte FF on line 1, `config --list` | reads | bad line 1, 128 |
| `[a]\n  x = old\n[z]\n b = keep` without final LF, `config a.x new` | tab before x, no final LF | keeps two spaces, adds final LF |
| `x = val` before any header, `config --local --list` | lists and reports missing section on stderr | lists silently |
| Existing `.git/config.lock`, `config a.x new` | file exists, 255, unchanged | writes, 0 |

User files, from the review of PR 2076, both Git versions:

| `~/.gitconfig` or command | Git | rifty |
|---|---|---|
| `include.path` to a file with `user.name` and `commit.gpgsign = true`, then `commit` | that name, signing | the name of the including file, unsigned, 0 |
| `core.ignorecase = true`, then `init`, `.gitignore` with `token`, `add .` | leaves `TOKEN` out | adds it: `init` writes a local `false` |
| `core.filemode = broken`, `checkout -- f` | bad boolean, 128 | restores `f`, 0 |
| `core.abbrev = nope`, `status`, `log`, `commit` | 128, names the file | 0, 128, 1, names `.git/config` |
| `[remote "origin"] fetch = +refs/pull/*/head:refs/remotes/origin/pr/*`, `clone` | clones with `origin/pr/7` | `Invalid refspec` of isomorphic-git, 128. In `.git/config` the same for `fetch` and `pull` |
| Existing `~/.gitconfig.lock`, `config --global a.x new` | 255, unchanged | writes, 0 |
| `GIT_CONFIG_GLOBAL=name` in a subdirectory | from the root of the repository | from the current directory |
| `GIT_CONFIG_GLOBAL=/dev/null git config --global --list` | empty, 0 | 128 |
| `GIT_CONFIG_GLOBAL` names a directory, `status` | 128 | 0 |
| `init.defaultBranch = trunk`, clone of an empty repository that does not name its branch | `trunk` | `main` |
| `fetch.prune`, `clone.defaultRemoteName`, `branch.autoSetupMerge = always`, `status.short`, `status.branch`, `color.ui = always`, `diff.noprefix`, `user.useConfigOnly` | act | ignored |

In Workbench a bad `.git/config` in a repository without a commit still keeps the project from opening
(`ensureStarterInitialCommit`, before the panel). A `~/.gitconfig` that links to itself is named in the
panel by its internal path.

Natural next step: read the files `include.path` and `includeIf` name. Refusing a commit instead would
stop everyone whose `~/.gitconfig` has one.

Other readers of the same files in [git-config-isomorphic-readers](git-config-isomorphic-readers.md).
The upstream writer with a pre-existing lock is in [git-branch-other-forms](git-branch-other-forms.md).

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

Other readers of the same files in [git-config-isomorphic-readers](git-config-isomorphic-readers.md).
The upstream writer with a pre-existing lock is in [git-branch-other-forms](git-branch-other-forms.md).

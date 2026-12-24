---
area: shell
status: draft
title: git branch refuses the forms that set an upstream, copy, filter by history or format
created: 2026-12-24
why: `git push -u` sets an upstream, but nothing in rifty changes or removes one; scripts read `--format` and `--merged`
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-branch.integration.test.ts]
code: [packages/shell/src/commands/_git-branch.ts, packages/git/src/branch.ts, packages/git/src/switch-ref.ts]
---

## Context

Each is refused by name, exit 128, nothing changes: `-u`/`--set-upstream-to`, `--unset-upstream`,
`-t`/`--track`, `--no-track`, `-c`/`-C`, `--merged`/`--no-merged`, `--contains`, `--points-at`,
`--format`, `--sort` by anything but `refname` (and `--sort refname` as two words), `-i`, `--color`, `--column`, `--edit-description`,
one name twice after `-d`.

Smaller differences, same table:

| Case | git 2.53.0 | rifty |
|---|---|---|
| a name that two refs answer to, where git goes on | `warning: refname '<x>' is ambiguous.` | no warning |
| `-d -m`, `-d -l` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
| `--list '[[:alpha:]]*'`, `--list '[z-a]'` | matches by class; matches nothing | `Not implemented: git.branch.pattern` |
| `--list '?'` beside a branch `é` | goes by bytes: no match | a match |
| `-v` with names in wide characters (`新`) | columns by display width | by characters |
| a branch another worktree is on | listed with `+`, `-vv` gives the path | listed as any other |
| `branch.autoSetupMerge=inherit`, `branch.autoSetupRebase`, `branch.sort`, `column.ui`, `color.ui=always`, `advice.forceDeleteBranch=false` | followed | not read |
| `branch new HEAD` with `branch.autoSetupMerge=always` | follows the current branch | follows none |
| `@`, `:/two` as a start | HEAD, the commit found | `not a valid object name` |
| `v2^{}`, `v2^{commit}`, `@{u}` as a start | the commit | `Not implemented: git.revspec.…` |
| `branch new HEAD:f` | `not a valid branch point`, with a line on the blob | `not a valid object name` |
| `branch -m a..b new` | `invalid branch name: 'a..b'` | `no branch named 'a..b'` |
| `branch a b c` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
| `-dr origin/HEAD`, the branch it names is gone | deleted | `remote-tracking branch 'origin/HEAD' not found` |
| `-D a b`, the ref `b` cannot be deleted | neither goes, exit 1 | `a` goes and is said to, an error on `b`, exit 1 |
| a `.lock` of a ref left by another git | `cannot lock ref` | not looked at |
| a branch in the way of a new one | `cannot lock ref` is said over a loose branch, not over a packed one | always said |
| a new upstream for a branch that `-M` left with two (`branch.<x>.remote`, `.merge`) | warns and leaves them | replaces the last of each, no warning |

## Left from `git checkout` (PR #1417)

| Case | git 2.53.0 | rifty |
|---|---|---|
| `git checkout HEAD:f f`, a file named `HEAD:f` in the tree (also `:f`) | restores both files | takes `HEAD:f` for a revision and restores `f`: its edits are gone. The same before #1417 |
| a tag of a file as `<tree-ish>` | `fatal: unable to read tree (<oid>)` | other words, exit 128 too |
| a fetch line with `@` as its source (`+@:refs/remotes/origin/x`) | valid | the guess refuses by name |
| `a.lock./b` in a fetch line | valid | the guess refuses by name |
| a branch or remote branch with `"` in its name, with an upstream | written escaped | `Not implemented: git.config.quote` |

| `git branch` with a line on a branch or a remote in an unusual form: a tab beside `=`, a comment or a key after `[…]`, `\` at the end, `\"` in a name, `[branch.x]` | read | `Not implemented: git.config`, nothing changes |
| `git branch -d`, `-v` with `[include]` in `.git/config` | read | the same |

The last five come from reading `.git/config` without git's grammar.

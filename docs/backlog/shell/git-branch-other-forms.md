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
`--format`, `--sort` by anything but `refname`, `-i`, `--color`, `--column`, `--edit-description`,
one name twice after `-d`.

Smaller differences, same table:

| Case | git 2.53.0 | rifty |
|---|---|---|
| a name that two refs answer to, where git goes on | `warning: refname '<x>' is ambiguous.` | no warning |
| `-d -m`, `-d -l` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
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

The last three come from reading `.git/config` without git's grammar.

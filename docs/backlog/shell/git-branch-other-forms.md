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

`branch -m a a/b` and back is refused by name too (`git.branch.nested-rename`), with the two commands
that do it through a third name. To do: as git. The old ref must go before the new one can be written,
so a storage that fails between the two leaves the commit without a name: putting the old ref back
needs reads and writes of the same failing storage, and `git.ts` raises a failed read over the error
that would give the hash. git keeps the refs under lock files and moves the reflog through
`logs/refs/.tmp-renamed-log`.

Smaller differences, same table:

| Case | git 2.53.0 | rifty |
|---|---|---|
| a name that two refs answer to, where git goes on | `warning: refname '<x>' is ambiguous.` | no warning |
| `-d -m`, `-d -l` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
| `--list '[[:alpha:]]*'`, `'[a\-c]'`, `'[z-a]'` | matches by class, by the letters; matches nothing | `Not implemented: git.branch.pattern` |
| `--list '?'` beside a branch `é` | goes by bytes: no match | a match |
| `-v` with names in wide characters (`新`) | columns by display width | by characters |
| a branch another worktree is on | listed with `+`, `-vv` gives the path | listed as any other |
| `branch.autoSetupMerge=inherit`, `branch.autoSetupRebase`, `branch.sort`, `column.ui`, `color.ui=always`, `advice.forceDeleteBranch=false` | followed | not read |
| `branch new HEAD` with `branch.autoSetupMerge=always` | follows the current branch | follows none |
| `@`, `:/two` as a start | HEAD, the commit found | `not a valid object name` |
| `v2^{}`, `v2^{commit}`, `@{u}` as a start | the commit | `Not implemented: git.revspec.…` |
| `branch new HEAD:f` | `not a valid branch point`, with a line on the blob | `not a valid object name` |
| `branch -m a..b new` | `invalid branch name: 'a..b'` | `no branch named 'a..b'` |
| a new branch with a blank git allows at an end of its name (U+00A0) | made | `Not implemented: git.branch.name`: isomorphic-git reads refs without it |
| on such a branch git made (`side` and the blank, with a branch `side` beside it): `--show-current`; `commit`; `checkout -b new`; `checkout side` | its name; goes to it; starts from it; switches | `side`; goes to `side`; starts from `side`, exit 0; `Already on 'side'`, exit 0, the files stay |
| beside a branch called `HEAD` (`update-ref refs/heads/HEAD side`): `restore --staged [--worktree] f`, `checkout HEAD -- f` | `f` from that branch, with a warning | `f` from the commit checked out; where it has none, `restore --staged --worktree f` deletes `f`, exit 0 |
| a link to a directory under `.git/refs` | its refs are read | every command that lists refs stops: `ENOTDIR` |
| a branch `main.remote` or `main.merge`, in any case of the last word, beside a branch `main` (or any branch whose section reads as a key: `sort` with `branch.sort`), the second of them with a new upstream | both keep theirs | `Not implemented: git.config`; where git wrote both, `-d main`, `-vv` find no upstream of `main` |
| `-vv` where the commit of one branch is lost | lists the others, exit 0 | `Could not find <oid>`, exit 128 |
| `-d l`, `branch n l` where the commit of `l` is lost | `couldn't look up commit object for 'refs/heads/l'`, exit 1; `not a valid branch point: 'l'` | `Could not find <oid>`, exit 128; `not a valid object name: 'l'` |
| `-m l m` where the commit of `l` is lost | exit 128, both names are gone | renamed, exit 0 |
| in a linked worktree (`.git` is a file) inside the main one | works on the worktree | every git command works on the outer repository: `--show-current` and `-m` take its branch. `docs/public/compat/git.md` says worktrees are refused |
| `git switch side` with a link to nothing or to a directory under `.git/refs/heads` | switches | `a branch is expected, got commit 'side'`, exit 128: `listBranches` of the facade |
| `branch stale` where `.git/refs/heads/stale` is a link to nothing | makes `stale` | makes the file it leads to as well |
| `branch a b c` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
| `-dr origin/HEAD`, the branch it names is gone | deleted | `remote-tracking branch 'origin/HEAD' not found` |
| `-D a b`, the storage fails at `b` | neither goes, exit 1 | `a` goes and is said to, an error on `b`, exit 1 |
| a `.lock` of a ref left by another git | `cannot lock ref` | looked at by `-d` only, in other words |
| `-d`, `-vv` where a commit is dated much later than its children | goes by the graph | may say `not fully merged`, `ahead 1`: the walk stops by date |
| `-D`, `-m`, `-f` of a branch git is rebasing or bisecting | refused | done |
| `-m` of a branch that is a symbolic ref | refused | it becomes an ordinary branch |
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

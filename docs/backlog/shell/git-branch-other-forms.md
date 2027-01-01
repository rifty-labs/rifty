---
area: shell
status: draft
title: git branch refuses the forms that unset an upstream, copy, filter by merge or sort
created: 2026-12-24
why: nothing in rifty removes an upstream; a person cleaning up branches types `--merged`
sources: [host git 2.53.0 beside rifty, packages/shell/tests/git-branch.integration.test.ts, "audit 2026-12-29 A05", docs/backlog/shell/reference/git-audit-2026-12-29/a05.mts]
code: [packages/shell/src/commands/_git-branch.ts, packages/git/src/branch.ts, packages/git/src/switch-ref.ts]
---

## Context

Each is refused by name, exit 128, nothing changes: `--unset-upstream`, `--no-track`,
`--track=direct`/`=inherit`, `-c`/`-C`, `--merged`/`--no-merged`, `--no-contains`, `--points-at`,
`--sort` by anything but `refname` (and `--sort refname` as two words), `-i`, `--color`, `--column`,
`--edit-description`, one name twice after `-d`; in `--format` any field but `%(refname)` with
`:short`, `:lstrip=N`/`:strip=N` and `%(upstream)`, and a byte above `%7f`.

Of the sources read (117 npm packages, gh, codex, lazygit) lazygit alone calls any of these:
`--unset-upstream <branch>`; `--points-at=HEAD` with `%(HEAD)`, `%(objectname)`, `%(contents:subject)`.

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
| `-d -m`, `-d -l`, `-d --contains x`, `-u x --list` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
| `--list '[[:alpha:]]*'`, `'[a\-c]'`, `'[z-a]'` | matches by class, by the letters; matches nothing | `Not implemented: git.branch.pattern` |
| `--list '?'` beside a branch `é` | goes by bytes: no match | a match |
| `-v` with names in wide characters (`新`) | columns by display width | by characters |
| a branch another worktree is on | listed with `+`, `-vv` gives the path | listed as any other |
| `branch.autoSetupMerge=inherit`, `branch.autoSetupRebase`, `branch.sort`, `column.ui`, `color.ui=always`, `advice.forceDeleteBranch=false` | followed | not read |
| an upstream of a ref that two remotes fetch | the error, hints that name the remotes; `branch new <start>` leaves `new` made | the error alone, no branch |
| an upstream of a ref whose first fetch line has a source outside `refs/heads` (`+refs/pull/*/head:refs/remotes/origin/pr/*`) | `branch.<x>.merge` is `refs/pull/42/head` | with `-u`, `--track`: `is not a branch`, exit 128; without them the new branch follows none |
| an upstream by a branch that is a symbolic ref to another symbolic ref | the last of them | the one in the middle |
| `%(refname:short)` of a branch named as a file in `.git` (`ORIG_HEAD`); with `core.warnAmbiguousRefs=false` | `heads/ORIG_HEAD`; as short as can be | `ORIG_HEAD`; not read |
| `advice.setUpstreamFailure=false`; `branch.autoSetupMerge=bogus` with `-u`, `--track` | no hint; `bad boolean config value`, exit 128 | the hint; the upstream is set |
| `branch.<x>.merge=main` (no `refs/heads/`) with remote `.`: `%(upstream)` | `refs/heads/main` | `main` |
| `-u old side` where the commit of `old` is lost; `-u HEAD:f`; `--contains HEAD:f` | `not a valid branch point`; `is not a branch`; `is a blob, not a commit` | that it does not exist, twice; `malformed object name` |
| `.git/HEAD` is a link to `refs/heads/main` (an old form) | the link gives way | `git checkout side`, `checkout -b` write into `main`: its commit loses the name |
| `@`, `:/two` as a start | HEAD, the commit found | `not a valid object name` |
| `v2^{}`, `v2^{commit}`, `@{u}` as a start | the commit | `Not implemented: git.revspec.…` |
| `branch new HEAD:f` | `not a valid branch point`, with a line on the blob | `not a valid object name` |
| `branch -m a..b new` | `invalid branch name: 'a..b'` | `no branch named 'a..b'` |
| a new branch with a blank git allows at an end of its name (U+00A0) | made | `Not implemented: git.branch.name`: isomorphic-git reads refs without it |
| on such a branch git made (`side` and the blank, with a branch `side` beside it): `--show-current`; `commit`; `checkout -b new`; `checkout side` | its name; goes to it; starts from it; switches | `side`; goes to `side`; starts from `side`, exit 0; `Already on 'side'`, exit 0, the files stay |
| beside a branch called `HEAD` (`update-ref refs/heads/HEAD side`): `restore --staged [--worktree] f`, `checkout HEAD -- f` | `f` from that branch, with a warning | `f` from the commit checked out; where it has none, `restore --staged --worktree f` deletes `f`, exit 0 |
| a link to a directory under `.git/refs` | its refs are read | every command that lists refs stops: `ENOTDIR` |
| `-u` for a branch with several `merge` lines | adds one more | writes over the last |
| `-vv`, `--contains` where the commit of one branch is lost | lists the others, exit 0 | `Could not find <oid>`, exit 128 |
| `-d l`, `branch n l` where the commit of `l` is lost | `couldn't look up commit object for 'refs/heads/l'`, exit 1; `not a valid branch point: 'l'` | `Could not find <oid>`, exit 128; `not a valid object name: 'l'` |
| `-m l m` where the commit of `l` is lost | exit 128, both names are gone | renamed, exit 0 |
| in a linked worktree (`.git` is a file) inside the main one | works on the worktree | `Not implemented: git.gitfile`, exit 128 (`shell/git-gitfile`) |
| `git switch side` with a link to nothing or to a directory under `.git/refs/heads` | switches | `a branch is expected, got commit 'side'`, exit 128: `listBranches` of the facade |
| a branch made, forced or renamed to where `.git/refs/heads/<x>` is a link (to nothing too; `checkout -b`, `-B`, `switch -c` as well) | the link gives way; `-f` and `-B` over one to a file that is no ref: `reference broken`, exit 128 | `Not implemented: git.refs.link`, nothing changes |
| `-m`, `-M` to a branch whose reflog is a link | the link gives way | the same refusal |
| `-m`, `-M` of a branch whose reflog is a link | `reflog for refs/heads/<x> is a symlink`, exit 128 | the same refusal; `-m x x`: exit 0, nothing changes |
| `--contains <commit>` where a commit on the way is lost | 2.53: a list and errors, exit 0; 2.56: `failed to check reachability`, exit 128 | the list where the walk does not need it, else `Could not find <oid>`, exit 128 |
| `--contains <name>` where the commit named is lost | `no such commit <name>`, exit 129 | `main~1`: `Could not find <oid>`, exit 128; `old`: `malformed object name old`, exit 129 |
| an object that `git replace` changes: `git log`, `show`, `diff`, `merge`, a start point `main~1` and the others that do not refuse `git.history` (`branch -d`, `-vv`, `--contains`, `checkout` away from a detached HEAD do) | by the replacement | by what is stored |
| `-rv` with a remote branch that holds an annotated tag | the subject of the tag | of its commit |
| `git commit`, `git reset` on a branch that is a link | the link gives way; where it leads to no ref, an error (`commit` 128, `reset` 1) | written through the link into the file it leads to |
| `branch a b c` | usage, exit 129 | `Not implemented: git.branch.args`, exit 128 |
| `-dr origin/HEAD`, the branch it names is gone | deleted | `remote-tracking branch 'origin/HEAD' not found` |
| `-D a b`, the storage fails at `b` | neither goes, exit 1 | `a` goes and is said to, an error on `b`, exit 1 |
| a `.lock` of a ref left by another git | `cannot lock ref` | looked at by `-d` only, in other words |
| `.git/config.lock` left by another git, a new upstream (`checkout -b` too) | `could not lock config file`, exit 1; a new branch is made, without it | written |
| `-D`, `-m`, `-f` of a branch git is rebasing or bisecting | refused | done |
| `-m` of a branch that is a symbolic ref | refused | it becomes an ordinary branch |
| `-f`, `checkout -B` on a branch that is a symbolic ref | the branch it names moves | it becomes an ordinary branch, the one it names stays |
| a branch in the way of a new one | `cannot lock ref` is said over a loose branch, not over a packed one | always said |
| a new upstream for a branch that `-M` left with two (`branch.<x>.remote`, `.merge`) | warns and leaves them | replaces the last of each, no warning |

`-d side` where `side` follows `side` of `origin` (`branch.side.remote`, `.merge`), is not merged to HEAD and `refs/remotes/origin/side` holds it, with both fetch lines
`refs/heads/side:refs/remotes/origin/side` and `^refs/heads/side`: git 2.53.0 refuses (`the branch 'side' is not fully
merged`, exit 1); rifty takes `origin/side` for it, warns `deleting branch 'side' that
has been merged to 'refs/remotes/origin/side', but not yet merged to HEAD`, deletes, exit 0. Loud: the warning and
`Deleted branch side (was <sha>)` are printed, the commits stay under `origin/side`. With `+refs/heads/*:refs/remotes/origin/*`
beside `^refs/heads/side`, and without the `^` line, git deletes as rifty does. Audit 2026-12-29 A05, S4.
`reference/git-audit-2026-12-29/a05.mts`, output `a05.txt`. Where: `upstreamOf`, `packages/git/src/branch.ts`. The same fetch lines in `status`:
`shell/git-status-other-forms`.

## Left from `git checkout` (PR #1417)

| Case | git 2.53.0 | rifty |
|---|---|---|
| `git checkout HEAD:f f`, a file named `HEAD:f` in the tree (also `:f`) | restores both files | takes `HEAD:f` for a revision and restores `f`: its edits are gone. The same before #1417 |
| a tag of a file as `<tree-ish>` | `fatal: unable to read tree (<oid>)` | other words, exit 128 too |
| a fetch line with `@` as its source (`+@:refs/remotes/origin/x`) | valid | the guess refuses by name |
| `a.lock./b` in a fetch line | valid | the guess refuses by name |
| `git branch -d`, `-v`, `-u`, `--track` with `[include]` in `.git/config` | read | `Not implemented: git.config`, nothing changes |
| `git branch new <start>` with `[include]` in `.git/config` | read: a remote there counts | as if the file were not there |
| `git switch -c l`, `checkout -b l` without a start, `branch.autoSetupMerge=always` | `l` follows the current branch | follows nothing (`git branch l` is right) |
| `-a` beside a tag called `origin/main` | `remotes/origin/HEAD -> remotes/origin/main` | `-> origin/main` |
| `-vv`, `status -sb`: `merge = refs/remotes/origin/HEAD` with `remote = .` | `origin/main`, where it leads | `origin` |

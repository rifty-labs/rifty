---
area: shell
status: draft
title: "git answers the verbs and flags simple-git and lint-staged call"
created: 2026-12-23
why: some answers are wrong with status 0, and a tool trusts them; `hash-object`, `cat-file`, `update-index` and others are missing, and a hook's `$(…)` check on one can pass
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md, "audit 2026-12-29 A17", docs/backlog/shell/reference/git-audit-2026-12-29/a17.mts]
code: [packages/shell/src/commands/git.ts, packages/shell/src/commands/_git-verbs.ts, packages/shell/src/commands/_git-settings.ts]
---

## Context

Evidence §git verbs. A flag git has and rifty lacks must refuse by name, in every verb.
`rev-parse --abbrev-ref heads/main` and `tags/v1` keep the prefix git drops; with a tag named as the
branch git answers `heads/main` for `HEAD`, rifty `main` (PR #1226 review). Then the missing verbs.
In `git-rev-parse.test.ts` with both dates `1798510219 +0000`, tag `v1` starts with `cafe2472`. For `git rev-parse --abbrev-ref HEAD cafe`, Git 2.56.1 warns `warning: refname 'cafe' is ambiguous.` and rifty omits the warning (#2022).

An option git itself does not have is answered with git's words and 129 in `status`, `init`,
`commit`, `tag`, `mv`, `clone`, `push` and before the verb (`_git-options.ts`); the other verbs
refuse it by name with 128.

`git rm -q g`: git 2.53.0 exits 0, silent; rifty 128, `Not implemented: git.rm.q` (`reference/git-audit-2026-12-29-b/other-forms.mts`).
`git checkout -q`, before a branch, `-b x` or `-- f`: git 2.53.0 exits 0, silent; rifty 128, `Not implemented: git.checkout.q` (same run).

Missing verbs (A15, git 2.53): `symbolic-ref` reads, `rev-list` takes `A`, `^A`, `A..B`, `-n`, `--grep`,
`--count`; their other forms are refused by name. Every other verb of `git --list-cmds=main` rifty lacks answers
`git: '<verb>' is not implemented in rifty`, 128. A hook that reads one, or a refused form
(`rev-list … --not --remotes=origin`), with `$(…)` and no `set -e` gets empty output
and goes on: a check that stops on output passes where git's stops.
git's own `pre-push.sample` builds its zero id so and needs `tr` too (`shell/stdin-filter-modes-for-builtins`):
on a new branch or tag its WIP check passes. Named in the hook's stderr; compat ❌ row «Other verbs git 2.53 runs».
A word git has no verb for: rifty prints `git: 'nope' is not a git command`, git adds
`. See 'git --help'.` and, from its list of verbs, `The most similar command is` (`git foo` → `hook`).

git is no file on `PATH`, so a tool that looks for the file first misses it: `npm version patch`
bumps the version, commits nothing and warns `the git command was not found` (Workbench, 2026-12-23).

Settings git stops at and rifty passes: a bad `core.abbrev` in `.git/config` under a good one of `-c`; a bad
`-c diff.renameLimit` or `diff.renames` for a `commit`. A hook that sets `core.abbrev` changes the summary of its own commit.

`-c submodule.recurse` stays refused until lint-staged 16 and 17 can recover both files and index after `reset --hard`.
Both need staged raw diff, stash store, apply --index and quiet drop.
17 passes NUL paths on stdin to add/restore and reads both intent-to-add lists.
Partial staging needs `diff --binary --output`, apply and its three-way retry. 17 also saves the index
with write-tree, then restores selected entries. With no HEAD both versions warn and skip backup, even on git.

Git 2.53 and 2.56.1, `foo.js` and `page.tsx` tracked in `app/[slug]/`, only `foo.js` edited and staged:
`git diff --cached --name-status -- ':!app/[slug]/*'` gives `A foo.js` and `A page.tsx`, though `page.tsx` is as in `HEAD`;
with nothing staged in that directory it gives neither. rifty gives `A foo.js`. The bracket pattern leaves out files of the
commit, not of the index; the name alone, `:!app/[slug]`, leaves out both.

Names too many, none too few (#1853 review, git 2.53 and 2.56.1): a tracked directory `d` replaced by a link to another
with the same files, `ls-files -m` and `-d` list `d/e` and `d/f`, git neither. `diff.relative=true` is not read: from `pkg`
`diff --name-only` gives `pkg/other.js` and `root.js`, git `other.js`. An edited file under `--assume-unchanged` is in
`git diff`, not in git's.

`GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=core.autocrlf`, `GIT_CONFIG_VALUE_0=input` in the environment, `core.hooksPath=.custom`
in the repository: `git config --local core.hooksPath` and `status` exit 128 (`Not implemented: git.c.core.autocrlf`), git
2.53.0 answers `.custom` and runs. With `core.autocrlf=false` or `user.name=X` there: `.custom`. rifty's git refuses by name; the audit counts it silent, the
installer catching the error.
simple-git-hooks 2.14.0 is not run under it (not checked): the audit reads that it catches the error, installs in
`.git/hooks` and removes an unlisted `pre-push` there; compat `config` says the same of another refusal of that call.
Audit 2026-12-29 A17, S4. `reference/git-audit-2026-12-29/a17.mts`, output `a17.txt`. Where: `commandSettings`,
`packages/shell/src/commands/_git-settings.ts`; `-c core.autocrlf` other than `false`: `shell/git-autocrlf`.

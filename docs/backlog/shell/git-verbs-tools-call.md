---
area: shell
status: draft
title: "git answers the verbs and flags simple-git and lint-staged call"
created: 2026-12-23
why: some answers are wrong with status 0, and a tool trusts them; `ls-files`, `rev-list` and others are missing
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/shell/src/commands/git.ts]
---

## Context

Evidence §git verbs. A flag git has and rifty lacks must refuse by name, in every verb.
`rev-parse --abbrev-ref heads/main` and `tags/v1` keep the prefix git drops; with a tag named as the
branch git answers `heads/main` for `HEAD`, rifty `main` (PR #1226 review). Then the missing verbs.
In `git-rev-parse.test.ts` with both dates `1798510219 +0000`, tag `v1` starts with `cafe2472`. For `git rev-parse --abbrev-ref HEAD cafe`, Git 2.56.1 warns `warning: refname 'cafe' is ambiguous.` and rifty omits the warning (#2022).

An option git itself does not have is answered with git's words and 129 in `status`, `init`,
`commit`, `tag`, `mv`, `clone`, `push` and before the verb (`_git-options.ts`); the other verbs
refuse it by name with 128.

git is no file on `PATH`, so a tool that looks for the file first misses it: `npm version patch`
bumps the version, commits nothing and warns `the git command was not found` (Workbench, 2026-12-23).

`jest --watch` and `jest -o` (jest-changed-files 30.5.2) stop at `git ls-files --other --modified --exclude-standard -- .`.

Hooks written by hand call `git diff --cached --name-only --diff-filter=ACM -- "*.js" | xargs …`. The pattern is refused
(`git.diff.glob-pathspec`), `xargs` gets an empty list and the commit goes through unchecked. `ls-files` needs the same
patterns: one matcher for both.

Settings git stops at and rifty passes: a bad `core.abbrev` in `.git/config` under a good one of `-c`; a bad
`-c diff.renameLimit` or `diff.renames` for a `commit`. A hook that sets `core.abbrev` changes the summary of its own commit.

`-c submodule.recurse` stays refused until lint-staged 16 and 17 can recover both files and index after `reset --hard`.
Both need `ls-files` with config globs, staged raw diff, stash store, apply --index and quiet drop.
16 also reads `ls-files --deleted`. 17 passes NUL paths on stdin to add/restore and reads both intent-to-add lists.
Partial staging needs `diff --binary --output`, apply and its three-way retry. 17 also saves the index
with write-tree, then restores selected entries. With no HEAD both versions warn and skip backup, even on git.

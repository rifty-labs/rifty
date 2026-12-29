---
area: shell
status: draft
title: "git answers the verbs and flags simple-git and lint-staged call"
created: 2026-12-23
why: some answers are wrong with status 0, and a tool trusts them; `rev-list` and others are missing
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

Settings git stops at and rifty passes: a bad `core.abbrev` in `.git/config` under a good one of `-c`; a bad
`-c diff.renameLimit` or `diff.renames` for a `commit`. A hook that sets `core.abbrev` changes the summary of its own commit.

lint-staged 16 and 17 retry a failed patch with `apply --3way`. 17 also saves the index with
`write-tree`, compares it with `diff --cached --name-only --no-renames -z <tree> --` and restores
selected entries with `--literal-pathspecs restore --staged --source=<tree>`. Without this retry a
nearby edit can stop the commit and restore the original staged and unstaged versions.
With no HEAD both versions warn and skip backup, even on git.
Also with them, each stops with the edits back in place: a name with a space and a date (`report 2025-01-01.js`, `git.apply.path`);
an unstaged change of a link or of a file into one (`git.apply.symlink`, `git.apply.mode`); a binary delta in git's own patch.
`--hide-unstaged` needs `stash --keep-index`. lint-staged 16 goes on to `checkout --force` when the patch could not be written, with
git too: the unstaged lines are lost (17 stops).

Git 2.53 and 2.56.1, `foo.js` and `page.tsx` tracked in `app/[slug]/`, only `foo.js` edited and staged:
`git diff --cached --name-status -- ':!app/[slug]/*'` gives `A foo.js` and `A page.tsx`, though `page.tsx` is as in `HEAD`;
with nothing staged in that directory it gives neither. rifty gives `A foo.js`. The bracket pattern leaves out files of the
commit, not of the index; the name alone, `:!app/[slug]`, leaves out both.

Names too many, none too few (#1853 review, git 2.53 and 2.56.1): a tracked directory `d` replaced by a link to another
with the same files, `ls-files -m` and `-d` list `d/e` and `d/f`, git neither. `diff.relative=true` is not read: from `pkg`
`diff --name-only` gives `pkg/other.js` and `root.js`, git `other.js`. An edited file under `--assume-unchanged` is in
`git diff`, not in git's.

---
area: shell
status: draft
title: isomorphic-git reads some settings from .git/config by its own rules
created: 2026-12-24
why: a setting git reads can be missed, so a file is staged with other line ends or modes than git's
sources: [isomorphic-git 1.x index.cjs, review of PR 1440]
code: [packages/git/src/config-text.ts, packages/git/src/repo-config.ts, packages/git/src/switch-tree.ts, packages/git/src/add.ts]
---

## Context

`config-text.ts` reads and writes `.git/config` by git's grammar. isomorphic-git's own reader skips a
line with a tab before `=`, a section header with a comment, a key with a digit, and takes a value
that goes on over two lines for its first line. So `git config` over a value that stands under
`[core] # mine` changes it for git and for rifty's reader, not for these. isomorphic-git still reads by itself (found by reading its code):

- `core.autocrlf` in `add` and the tree walk;
- `core.filemode` in the tree walk, and in `switch-tree.ts` through `git.getConfig`;
- `credential.<url>.username` in fetch and push;
- `remote.*`, `branch.*` and `http.corsProxy` in fetch, pull and push;
- the author in `stash()` of the package: a `\` in `user.name` is doubled (the shell passes it).

It also writes by itself in `clone`, `remote add` (a `"` in a name or url makes the config unreadable)
and `remote remove`, which takes a section it does not recognise (`[core] # mine`) for a part of the
remote above it and deletes both. The author of a commit, merge, cherry-pick and tag is passed.

Rare, found in review: `branch.autoSetupMerge =` (empty) is `false` for git and sets tracking here;
an invalid boolean (`core.autocrlf = x`) makes git refuse every command and passes here.

## Direction

Values reach isomorphic-git from `getSetting`, or its config read is given the text in the form it
understands. Reproduce each beside git first.

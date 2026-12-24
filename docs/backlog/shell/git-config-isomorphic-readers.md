---
area: shell
status: draft
title: isomorphic-git reads some settings from .git/config by its own rules
created: 2026-12-24
why: a setting git reads can be missed, so a file is staged with other line ends or modes than git's
sources: [isomorphic-git 1.x index.cjs, review of PR 1440]
code: [packages/git/src/config-text.ts, packages/git/src/repo-config.ts, packages/git/src/switch-tree.ts, packages/git/src/switch-ref.ts, packages/git/src/add.ts]
---

## Context

`config-text.ts` reads and writes `.git/config` by git's grammar. isomorphic-git's own reader skips a
line with a tab before `=`, a section header with a comment, a key with a digit, and takes a value
that goes on over two lines for its first line. Beside such a header `git config` gives the
setting a section of its own, so both read it. isomorphic-git still reads by itself (found by reading its code):

- `core.autocrlf` in `add` and the tree walk;
- `core.filemode` in the tree walk, and in `switch-tree.ts` through `git.getConfig`;
- `branch.autoSetupMerge`, `checkout.guess`, `checkout.defaultRemote` and `remote.<name>.fetch` in
  `switch-ref.ts`;
- `credential.<url>.username` in fetch and push;
- `remote.*`, `branch.*` and `http.corsProxy` in fetch and pull;
- the author in `stash()` of the package: a `\` in `user.name` is doubled (the shell passes it).

`.git/config.worktree` (`extensions.worktreeConfig`, `git sparse-checkout` turns it on) is read for the upstream in
`status`, `branch -vv` and `branch -d` alone: `fetch`, `pull`, `push`, `git config` and the settings above pass over it.

It also writes by itself in `clone` and `remote add` (a `"` in a name or url makes the config
unreadable). An upstream is written by git's grammar, but refused for a branch with a `"` in its name,
and for `main.merge` beside `main`: isomorphic-git would not read it back. The author of a commit, merge, cherry-pick and tag is passed.

Rare, found in review: `branch.autoSetupMerge =` (empty) is `false` for git and sets tracking here;
an invalid boolean (`core.autocrlf = x`) makes git refuse every command and passes here,
`core.filemode = 1` or `0` is good for git and stops `add` and `status` here; a section
added to a file that ends in `\` goes into the value before it. `remote remove` leaves
`branch.<x>.remote`, `remote.pushDefault` and `refs/remotes/<name>`, which git removes.

## Direction

Values reach isomorphic-git from `getSetting`, or its config read is given the text in the form it
understands. Reproduce each beside git first.

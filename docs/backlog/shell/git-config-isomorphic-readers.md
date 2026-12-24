---
area: shell
status: draft
title: a few settings of .git/config still count otherwise than in git
created: 2026-12-24
why: an invalid boolean or a second url passes without a word where git refuses or uses both
sources: [review of PR 1440]
code: [packages/git/src/config-text.ts, packages/git/src/repo-config.ts, packages/git/src/isomorphic-config.ts, packages/git/src/switch-ref.ts]
---

## Context

Rare, found in review, each beside git:

- `branch.autoSetupMerge =` (empty) is `false` for git and sets tracking here;
- an invalid boolean (`core.autocrlf = x`) makes git refuse every command and passes here;
- of several urls of a remote git fetches from the first, pushes to all and lists each; here the last is used;
- `remote remove` leaves `branch.<x>.remote`, `remote.pushDefault` and `refs/remotes/<name>`, which git removes;
- an escape git does not know (`\d`) makes git refuse the file; here it is taken as written, since rifty wrote
  such values before;
- with `core.filemode = false`, `git add` takes the executable bit from the disk, git from the index; an empty value
  is `false` for git, and `switch` takes it for `true`;
- a url without a value makes git refuse every command and is shown empty here; `remote -v` does not show `pushurl`;
- git takes `a.` for a remote's name; here it is refused;
- a section added to a file that ends in `\` goes into the value before it.

## Direction

Read booleans through one function that refuses as git does. A push to several urls: do it, or refuse.

---
area: shell
status: draft
title: core.autocrlf converts one way only
created: 2026-12-24
why: `git stash` gives a CRLF file back with LF, so with `core.autocrlf` set files change without a word
sources: [review of PR 1440, reviews of PR 1463]
code: [packages/git/src/isomorphic-config.ts, packages/git/src/git-stash.ts, packages/shell/src/commands/git.ts]
---

## Context

isomorphic-git takes the CR out on `add` with `core.autocrlf = true`, of a binary file too when its bytes are
UTF-8, and puts none back. `input` it does not know. So `git stash push` and `pop` turn a CRLF file into an LF one. It obeys the setting only where its own
reader finds it: written by hand under a header with a comment (`[core] # mine`), it does nothing. `git config
core.autocrlf` puts it under a header of its own, in sight.

## Direction

Convert at the one place the worktree is read and written, by git's `convert.c`. A first attempt is commit
7952eac1d (`line-ends.ts`), taken back from PR 1463. Both its reviews, beside git, ask for:

- a path whose blob in the index has CRLF is left as it is (`has_crlf_in_index`): else a clean tree counts as
  changed, `checkout`, `stash pop` and `merge` refuse, `commit -a` rewrites the file;
- `.gitattributes` (`text`, `-text`, `binary`, `eol`) decides first: else `run.sh` with `eol=lf` gets CRLF;
- `git apply` and the Source Control panel read and write through the same place;
- a dirty file that differs in line ends alone is not overwritten without force: git compares its size with the index;
- `core.safecrlf = true` refuses a conversion that cannot be undone;
- `autocrlf` without a value is `true`, so is a number other than 0;
- the setting is read once per command, not per file.

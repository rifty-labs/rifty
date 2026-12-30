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

isomorphic-git takes the CR out on `add` with `core.autocrlf = true`, not of a binary file nor of one whose
blob has it already, and puts none back; `input` it takes for `true`. So `git stash push` and `pop`, `restore`
and `switch` leave LF where git writes CRLF, and a file with LF in the index and CRLF on the disk counts as
unchanged, where git says ` M`: `git rm` takes it out, git refuses.
`commit -a` and `commit <path>` rewrite a file whose blob has CRLF (git keeps it); so `-c core.autocrlf` takes `false` only.

`.gitattributes` alone does it too: under `* text=auto eol=lf` a file written with CRLF is staged by `git add` with CRLF, by git with LF.

## Direction

Convert at the one place the worktree is read and written, by git's `convert.c`. A first attempt is commit
7952eac1d (`line-ends.ts`), taken back from PR 1463. Both its reviews, beside git, ask for:

- `.gitattributes` (`text`, `-text`, `binary`, `eol`) decides first: else `run.sh` with `eol=lf` gets CRLF;
- `git apply` and the Source Control panel read and write through the same place;
- a dirty file that differs in line ends alone is not overwritten without force: git compares its size with the index;
- `core.safecrlf = true` refuses a conversion that cannot be undone;
- the setting is read once per command, not per file.

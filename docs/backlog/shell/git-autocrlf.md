---
area: shell
status: draft
title: Only stash writes files with the line ends git gives them
created: 2026-12-24
why: with `core.autocrlf`, `core.eol` or `.gitattributes` `text`/`eol`, `checkout`, `switch`, `reset --hard`, `merge`, `restore` and `clone` write LF where git writes CRLF
sources: [review of PR 1440, reviews of PR 1463, audit 2026-12-29 A11]
code: [packages/git/src/line-ends.ts, packages/git/src/attributes.ts, packages/git/src/switch-tree.ts, packages/git/src/git.ts, packages/git/src/clone.ts, packages/git/src/git-stash.ts]
---

## Context

`line-ends.ts` decides once per path from `core.autocrlf`, `core.eol` and the attributes `text`, `eol`, `crlf`
(`binary` included; `attributes.ts` reads `.gitattributes` and `info/attributes`). Every read of a worktree file
goes through it (`readsAsGit` over the file system of an operation: `add`, `commit`, `stash`, `status`, `diff`,
`ls-files -m`, `rm`, the check before a `switch` or `merge`), and the files `stash` writes. Compared with git 2.53
in `packages/shell/tests/git-line-ends.test.ts`, `git-line-ends-readers.test.ts`, `git-attributes.test.ts`. Still:

- `checkout`, `switch`, `reset --hard`, `merge`, `cherry-pick`, `revert`, `restore`, `pull` write the blob as it
  is (`switch-tree.ts`, `placeEntry` in `git.ts`), `clone` and `pop`/`apply` of an earlier isomorphic-git stash
  (`stash-WorkDir`) through isomorphic-git's own checkout, which converts nothing: a file with `autocrlf=true`,
  `eol=crlf` or `text eol=crlf` comes out LF, where git converts on write as on `add` (`git help gitattributes`).
- A file that differs from its blob in line ends alone counts as unchanged. git goes by the size in the index:
  ` M` with an empty diff, `rm` refuses, `stash push` saves it and writes it anew. `switch` and `merge` do go by
  the size and refuse to overwrite it.
- A committed CRLF blob under `text` or `eol`, its file as git would write it, counts as unchanged. git
  compares the content of a file written in the same second as the index (racy git), which is so after each
  `stash push`: ` M`, and `stash pop` refuses ("Your local changes … would be overwritten"). Here it pops.
- `filter` (clean/smudge, LFS), `ident` and `working-tree-encoding` are not run; the file goes in as it is.
- `core.safecrlf`: no refusal, and none of git's `CRLF will be replaced by LF` warnings on `add`.
- `core.attributesFile`, `~/.config/git/attributes` and the system file are not read, nor `core.ignorecase` for
  the patterns (`ignore-rules.ts` does); git's warning for an attribute line it refuses is not printed.

## Direction

Done when each verb above writes files as git 2.53 does on the same settings and attributes, shown by
a parity row per verb. `-c core.autocrlf` takes `false` only until then
(`packages/shell/src/commands/_git-settings.ts`). Their writes can take `LineEnds.toWorktree`, as `stash` does.

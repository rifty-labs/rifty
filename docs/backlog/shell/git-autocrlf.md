---
area: shell
status: draft
title: Line ends are converted in add and stash only
created: 2026-12-24
why: with `core.autocrlf`, `core.eol` or `.gitattributes` `text`/`eol`, `checkout`, `switch`, `reset --hard`, `merge`, `restore` and `clone` write LF where git writes CRLF, and `status` reads a file through `core.autocrlf` alone
sources: [review of PR 1440, reviews of PR 1463, audit 2026-12-29 A11]
code: [packages/git/src/line-ends.ts, packages/git/src/attributes.ts, packages/git/src/switch-tree.ts, packages/git/src/git.ts, packages/git/src/clone.ts, packages/git/src/git-stash.ts, packages/git/src/status.ts, packages/git/src/worktree-pairs.ts, packages/git/src/commit-tree.ts, packages/git/src/ls-files.ts]
---

## Context

`line-ends.ts` decides once per path from `core.autocrlf`, `core.eol` and the attributes `text`, `eol`, `crlf`
(`binary` included; `attributes.ts` reads `.gitattributes` and `info/attributes`). It converts in `git add` and
in `git stash push`/`pop`, reads and writes alike, compared with git 2.53 over setting × attribute × endings
(`packages/shell/tests/git-line-ends.test.ts`, `packages/shell/tests/git-attributes.test.ts`). Elsewhere, still:

- `checkout`, `switch`, `reset --hard`, `merge`, `cherry-pick`, `revert`, `restore`, `pull` write the blob as it
  is (`switch-tree.ts`, `placeEntry` in `git.ts`), `clone` and `pop`/`apply` of an earlier isomorphic-git stash
  (`stash-WorkDir`) through isomorphic-git's own checkout, which converts nothing: a file with `autocrlf=true`,
  `eol=crlf` or `text eol=crlf` comes out LF, where git converts on write as on `add` (`git help gitattributes`).
- `status`, `diff`, `commit -a`/`<path>`, `ls-files -m` and `rm` read files through isomorphic-git's own
  `core.autocrlf` conversion, which knows no attributes (`commit-tree.ts`, `ls-files.ts`, isomorphic-git's
  walker). From the code, not yet probed: with `-text` and `autocrlf=true` an edit in line ends alone would
  count as none; with `* text=auto eol=lf` a CRLF file `add` normalized would count as changed once its stat
  is stale; `commit -a` stages such a file without the attributes.
- `filter` (clean/smudge, LFS), `ident` and `working-tree-encoding` are not run; the file goes in as it is.
- `core.safecrlf`: no refusal, and none of git's `CRLF will be replaced by LF` warnings on `add`.
- `core.attributesFile`, `~/.config/git/attributes` and the system file are not read; git's warning for an
  attribute line it refuses is not printed (the line is passed over as in git).
- Not compared: a committed CRLF blob under `text` or `eol`. git 2.53 refused `stash pop` over such files in
  the matrix run ("Your local changes … would be overwritten"), which depends on the file's stat against the
  index's (racy git); the matrix keeps them LF.

## Direction

Done when each verb above reads and writes files as git 2.53 does on the same settings and attributes, shown by
a parity row per verb. `-c core.autocrlf` takes `false` only until then
(`packages/shell/src/commands/_git-settings.ts`). Open: whether those verbs share `line-ends.ts` or need more.

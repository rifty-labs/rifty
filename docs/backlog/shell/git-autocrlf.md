---
area: shell
status: draft
title: Line ends are converted under core.autocrlf alone, and only stash and apply write them
created: 2026-12-24
why: without `core.autocrlf` a `.gitattributes` with `text` or `eol` does nothing, where git normalizes on `add` and writes CRLF for `eol=crlf`; with it `checkout`, `switch`, `reset --hard`, `merge`, `restore` and `clone` write LF where git writes CRLF
sources: [review of PR 1440, reviews of PR 1463, audit 2026-12-29 A11]
code: [packages/git/src/line-ends.ts, packages/git/src/attributes.ts, packages/git/src/switch-tree.ts, packages/git/src/git.ts, packages/git/src/clone.ts, packages/git/src/git-stash.ts]
---

## Context

Where `core.autocrlf` is `true` or `input`, `line-ends.ts` decides once per path from it and the attributes
`text`, `eol`, `crlf` (`binary` included; `attributes.ts` reads `.gitattributes` and `info/attributes`). Every read
of a worktree file goes through it (`readsAsGit` over the file system of an operation): for the blob in `add`,
`commit` and `diff`, elsewhere to tell whether the file is changed, where a file with CRLF of another size than
the index has is a change, as in git. So do the files `stash` and `git apply` write. Compared with git 2.53 in
`packages/shell/tests/git-line-ends.test.ts`, `git-line-ends-readers.test.ts`, `git-attributes.test.ts`.

Without `core.autocrlf` (`LineEnds.open` gives nothing) no attribute is looked for and `core.eol` is not read: a file
is its blob, byte for byte (`git-line-ends-off.test.ts`). git converts there too: `* text=auto` or `text` stages LF
for a CRLF file, `eol=crlf` writes CRLF. An earlier head of the A11 branch did it for every repository with
attributes (72a1b94d20, PR 2149). Taken back: what git knows by the stat of a file is not all here (below), and edits
`main` kept were overwritten.

With it, still:

- `checkout`, `switch`, `reset --hard`, `merge`, `cherry-pick`, `revert`, `restore`, `pull` write the blob as it
  is (`switch-tree.ts`, `placeEntry` in `git.ts`), `clone` and `pop`/`apply` of an earlier isomorphic-git stash
  (`stash-WorkDir`) through isomorphic-git's own checkout, which converts nothing: a file with `autocrlf=true`,
  `eol=crlf` or `text eol=crlf` comes out LF, where git converts on write as on `add` (`git help gitattributes`).
- An edit from CRLF to LF alone counts as unchanged: the file has the bytes of its blob, and a file without CRLF
  is not looked up, so LF files cost nothing. git goes by the size in the index: `status`
  has ` M`, `rm`, `switch` and `merge` refuse, `stash push` saves. Here `status` is clean, `rm` removes the file,
  `switch` and `merge` overwrite it, `stash push` has "No local changes to save", `add` leaves the size in the index.
- With `input`, or with `true` under `eol=lf`: `restore <file>` and `checkout -- <file>` from the index do not put
  the stat of the file they write into it. Where it has the size of the CRLF file added before, the same text saved
  with CRLF again counts as unchanged, and `switch` or `merge` overwrites it; git shows ` M` and refuses. The same
  after a `reset`, `restore --staged` or `stash pop --index` that changes the entry of an LF file: the index has no
  stat of it (`NO_FILE`), git takes a new one. The line ends are lost, no text.
- `switch`, `merge` and `cherry-pick` read a file whose stat the index knows, too: CRLF added, and `-text` given to it
  afterwards, they refuse where git goes on (`holds` in `switch-tree.ts`).
- `.gitattributes` deleted from the disk and still in the index decides in `commit -a` and `stash push`; git takes
  the deletion first. A CRLF file it gave `-text` is stored with CRLF, where git stores LF, unless its blob had CRLF before.
- `add` reads a file that git passes over by its stat. CRLF added (the blob has LF), and `-text` given to the file
  afterwards: while it is staged and not committed, `add <file>`, `add .`, `add -A`, `add -u` and `add -f` stage it
  anew with CRLF; once committed only `add -f` does. git leaves the LF blob in each case. No text is lost.
- `commit <file>` of such a file, staged and not committed: git reads it anew and commits CRLF (its index keeps LF),
  here the commit has LF. `commit`, `commit -a` and a file committed before `-text` came: LF in both.
- `stash push` converts twice (`git-stash.ts` over `toCompare`) a file under `text` with `\r\r\n` in the edit and the size
  the index has: `a\r\r\n` is `a\r\n` in git's stash, `a\n` here. `add` and `commit` convert it once.
- A file with the CRLF of its committed blob, under `text` or `eol`, counts as unchanged. git compares the
  content of a file written in the same second as the index (racy git), which is so after each `stash push`:
  ` M`, and `stash pop` refuses ("Your local changes … would be overwritten"). Here it pops. `add` of such a file
  once touched stages LF in git, and keeps the CRLF here.
- `filter` (clean/smudge, LFS), `ident` and `working-tree-encoding` are not run; the file goes in as it is.
- `core.safecrlf`: no refusal, and none of git's `CRLF will be replaced by LF` warnings on `add`.
- `core.attributesFile`, `~/.config/git/attributes` and the system file are not read, nor `core.ignorecase` for
  the patterns (`ignore-rules.ts` does); git's warning for an attribute line it refuses is not printed.

## Direction

Done when each verb above writes files as git 2.53 does on the same settings and attributes, shown by
a parity row per verb. `-c core.autocrlf` takes `false` only until then
(`packages/shell/src/commands/_git-settings.ts`). Their writes can take `LineEnds.toWorktree`, as `stash` does.

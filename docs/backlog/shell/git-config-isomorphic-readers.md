---
area: shell
status: draft
title: a few settings of .git/config still count otherwise than in git
created: 2026-12-24
why: an invalid boolean or a second url passes without a word where git refuses or uses both
sources: [review of PR 1440, "audit 2026-12-29 A14", "audit 2026-12-29 A16", docs/backlog/shell/reference/git-audit-2026-12-29/a14.mts, docs/backlog/shell/reference/git-audit-2026-12-29/a16.mts, docs/backlog/shell/reference/git-records-2027-01-02.mts]
code: [packages/git/src/config-text.ts, packages/git/src/repo-config.ts, packages/git/src/isomorphic-config.ts, packages/git/src/switch-ref.ts, packages/shell/src/commands/_git-settings.ts, packages/shell/src/commands/git.ts, packages/git/src/git-push.ts]
---

## Context

Rare, found in review, each beside git:

- an invalid boolean (`core.autocrlf = x`) makes git refuse every command and passes here;
- of several urls of a remote git pushes to all and lists each; here a push is refused (`git.push.remote.urls`) and
  `remote -v` lists the first, from which both fetch;
- of several `branch.<name>.merge` git pulls all the server has at once; here the last is pulled, without a word;
- `core.repositoryformatversion` above 1 or no number stops git; here it passes;
- `remote remove` leaves `branch.<x>.remote`, `remote.pushDefault` and `refs/remotes/<name>`, which git removes;
- an escape git does not know (`\d`) makes git refuse the file; here it is taken as written, since rifty wrote
  such values before;
- `core.fileMode = invalid` in the file: git refuses `restore`, `checkout -- f` and `reset --hard` (128), here they run and
  the edit is gone; `status` refuses in other words;
- `-c push.default=invalid`: git refuses `restore a`, `checkout -- a` and `reset --hard` (128), here they run and the
  edit of `a` is gone, as the command asked; so with `-c checkout.guess=invalid` and `restore a`, and with
  `push.default = invalid` in the file and `restore a`; `status` with it: git 128, here 0. `-c diff.renameLimit=oops` or
  `-c diff.renames=oops` with `commit`: git 128, here the commit is made (also `shell/git-verbs-tools-call`). Silent. Audit 2026-12-29 A16, S4; `reference/git-audit-2026-12-29/a16.mts`, output `a16.txt`. Where, for `-c`: `commandSettings`,
  `packages/shell/src/commands/_git-settings.ts`;
- lines with UTF-8 and a byte outside it, `[remote "café"] # x` and `name = Zoë # x`, each followed by 0xFF: here
  `git remote` gives `caf` and two U+FFFD; `remote add café <url>` passes, exit 0, where git says `remote café already exists` (3), and
  `--get-all remote.café.url` gives the new url alone; a commit with the name from the file has the author `Zo` and two
  U+FFFD (git `Zoë`). `git config user.name` gives the right bytes. The byte in a comment on a line of its own, or a comment in
  UTF-8: as git. Silent. Audit 2026-12-29 A14, S4; `reference/git-audit-2026-12-29/a14.mts`, output `a14.txt`.
  Where: `configFile`, `packages/git/src/repo-config.ts`;
- `remote`, `merge`, `fetch` or `url` without a value stops the commands that read it; in git `switch` too, after
  it has switched;
- `remote -v` lists the `url` for `(push)` where a `pushurl` is set; `push` goes to the `pushurl` (`git-push.ts:125`).
  `remote.origin.url = …/a.git`, `pushurl = …/b.git`: git 2.53.0 `…/b.git (push)`, rifty `…/a.git (push)`; git
  lists each of several `pushurl`s. Silent, S4; `reference/git-records-2027-01-02.mts`. Where: `doRemote`,
  `packages/shell/src/commands/git.ts:662`. Found by the review of #2320, the same before it;
- newer git (2.53, not 2.43) refuses `remote add o/x` beside `o`;
- `remote remove` takes out a remote whose header has a `]` in the name and a comment, where git refuses;
- `clone` of a remote whose HEAD is a commit that a branch names too stands on the branch, git on the commit;
- a remote `origin.fetch` beside `origin` is refused (`git.remote.name`), so are fetch and pull where git wrote it:
  isomorphic-git takes the header for a `fetch` line;
- `clone` of a remote with a tag of its default branch's name stands on the tag, git on the branch;
- a remote branch `a./b`, a name git takes, stops `clone` and `fetch` with isomorphic-git's `InvalidRefNameError`;
- a section added to a file that ends in `\` goes into the value before it.

`.git/config.worktree` (`extensions.worktreeConfig`, `git sparse-checkout` turns it on) is read after `.git/config`
but for `core.ignorecase` (`ignore-rules.ts`), which skips it. What is wrong with a value of it is said of
`.git/config`.

## Direction

Read booleans through one function that refuses as git does.

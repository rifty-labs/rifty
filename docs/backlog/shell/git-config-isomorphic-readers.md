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
- `remote`, `merge`, `fetch` or `url` without a value stops the commands that read it; in git `switch` too, after
  it has switched; `remote -v` does not show `pushurl`;
- newer git (2.53, not 2.43) refuses `remote add o/x` beside `o`;
- `remote remove` takes out a remote whose header has a `]` in the name and a comment, where git refuses;
- `clone` of a remote whose HEAD is a commit that a branch names too stands on the branch, git on the commit;
- a remote `origin.fetch` beside `origin` is refused (`git.remote.name`), so are fetch and pull where git wrote it:
  isomorphic-git takes the header for a `fetch` line;
- `clone` of a remote with a tag of its default branch's name stands on the tag, git on the branch;
- a remote branch `a./b`, a name git takes, stops `clone` and `fetch` with isomorphic-git's `InvalidRefNameError`;
- a section added to a file that ends in `\` goes into the value before it.

`.git/config.worktree` (`extensions.worktreeConfig`, `git sparse-checkout` turns it on) is read after `.git/config`
but for `core.ignorecase` (`ignore-rules.ts`) and what isomorphic-git reads itself (`isomorphic-config.ts`:
`core.autocrlf` in `add`, `status`, `diff`, `stash`, `reset`, `rm`), which skip it. What is wrong with a value of it is said of `.git/config`.

## Direction

Read booleans through one function that refuses as git does.

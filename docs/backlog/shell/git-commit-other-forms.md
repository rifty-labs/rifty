---
area: shell
status: draft
title: git commit names renames in its summary and takes the options it refuses by name today
created: 2026-12-24
why: after `git mv a b` the summary says one file deleted and one created; `-s`, `--date`, `--fixup`, `--dry-run` and others end with 128
sources: [packages/shell/tests/git-commit.integration.test.ts, git 2.56.1, PR #1508 review]
code: [packages/shell/src/commands/_git-commit.ts, packages/git/src/commit-tree.ts]
---

## Context

- `git mv a b && git commit -m x`: git ` rename a => b (100%)`, rifty ` delete mode 100644 a` and
  ` create mode 100644 b`. git also finds similar files, not only equal ones, and names a file with
  little left ` rewrite f (90%)`. The same search serves `status` and `diff`.
- Refused by name: `--dry-run`, `-s`, `--date`, `-c`/`-C`, `--fixup`, `--squash`, `--reset-author`, `--trailer`, `-v`, `-p`,
  `--short`, `--porcelain`, `--pathspec-from-file`, pathspecs with globs or magic,
  `--author` with a name to look for in the history, `-e`, `commit.cleanup` `strip` and `verbatim`,
  `--cleanup`, `--allow-empty-message`, `-u`, `--status`, `--no-status`, `--no-verbose`, `--no-signoff`, `--end-of-options` (as unknown); a message, an amended commit or an `i18n.commitEncoding` that is not
  UTF-8: git writes or keeps its `encoding`; an index or a tree with a file name that is not UTF-8 (`shell/git-isomorphic-bytes-as-text`).
- With nothing to commit git prints its whole `status`, rifty the last line of it; `--dry-run` needs the same text.
  With `-a` or a path that line is of the files before `pre-commit`: the hook `echo new >c; git add c` in a clean
  repository, git `nothing added to commit but untracked files present`, rifty `nothing to commit, working tree clean`.
- `git merge`, `pull`, `cherry-pick`, `revert`, `switch -C x`, `stash pop` beside a commit whose hook runs: refused with the
  text of `index.lock` before their own reason, also where git finds nothing to do (`merge` of HEAD, `switch -C new`, `stash create` in a clean tree).
- `status.showUntrackedFiles` is not read: with a word git does not know git ends with 128 and rifty commits; with `no` the last line
  of a commit with nothing in it still speaks of untracked files. `git status` reads it (`untrackedMode` in `_git-status.ts`).
- A commit that ends a `merge` or a `cherry-pick` (`MERGE_HEAD`, `CHERRY_PICK_HEAD`, left there by another git) is refused
  by name. While one file has a conflict git commits another by its path; rifty refuses as without the path.
- A commit does not see a submodule at another commit, or one that is gone (`-a` leaves it, its path is unknown): `status` lists none.
  With a file or link in its place `commit sub` says `did not match any file(s)`, 1; git commits it. After `git add sub` they agree.
- An index of version 3 or 4 (`git add -N`, skip-worktree) is refused by name by every verb that reads it (a sparse checkout
  too); one split in two files (`git update-index --split-index`) by `commit` alone, the other verbs read half of it.
- A lone CR in a message is lost. A blob the index names and the repository lacks is committed; git refuses.
- No editor: a commit without `-m` or `-F` ends with 1, `--amend` keeps the message. `--no-edit` after a
  `merge --squash` or a `revert -n` of another git does not take the message git left in `.git`: `empty commit message`.
- No identity anywhere: git ends with 128 where the host gives none, rifty commits as `rifty@localhost`.
- An ambiguous `commit --ver`, `commit --no` or `mv --no` is refused, but git names another pair (`--verbose or --no-no-verify`),
  and repeats a value given with it (`al=x`).
- `git rm --cached d` of an ignored file, then `commit d` with nothing to commit: refused as in git, with another reason in the last line.
- The source control panel makes the author the committer too, with one date, and does not read `author.*`, `committer.*`:
  `owner-git-commit-identity.ts` beside `_git-identity.ts` of the shell.
- Found in review, rare: `--amend` drops headers rifty does not know (`change-id` of jj); a date in `--author 'A <a@b> 1500000000 +0000'`
  is not taken; `--amend` of a commit with an empty author name passes, git refuses; `.git/index.lock` of another git
  is not looked at; the answers git keeps for a conflict already resolved (`git checkout -m`) are gone from the index;
  where the branch is a symbolic ref to another one, rifty writes over it and git moves the other;
  with `core.symlinks` `false` a file in place of a link is committed as a file (isomorphic-git writes that `false`
  in `init`, and nothing here reads it);
  a new branch `feat` beside a left directory `.git/refs/heads/feat` is taken for a broken one;
  a fast-forward `merge` with a bad `GIT_AUTHOR_DATE` is refused, though it needs none;
  `git commit d a`, `d` a file staged in place of a directory and gone from the disk: git finds nothing to commit.

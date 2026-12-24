---
area: shell
status: draft
title: git commit names renames in its summary and takes the options it refuses by name today
created: 2026-12-24
why: after `git mv a b` the summary says one file deleted and one created; `-s`, `--date`, `--fixup`, `--dry-run` and others end with 128
sources: [packages/shell/tests/git-commit.integration.test.ts, git 2.56.1, PR #1508 review]
code: [packages/shell/src/commands/_git-commit.ts, packages/git/src/commit-tree.ts, packages/git/src/line-count.ts]
---

## Context

- `git mv a b && git commit -m x`: git ` rename a => b (100%)`, rifty ` delete mode 100644 a` and
  ` create mode 100644 b`. git also finds similar files, not only equal ones, and names a file with
  little left ` rewrite f (90%)`. The same search serves `status` and `diff`.
- Line counts: git's own diff gives up on lines that repeat often and counts more than a shortest edit:
  45 of 5000 changed files of this repository, by 1 to 18 lines a side in those looked at.
- Counting is slow where many lines repeat and the first and the last ones differ: JSON of 100 000 lines 2.3 s,
  300 000 lines 21 s (git 0.15 s); the commit is made by then, `-q` counts nothing.
  PR #1464 replaces the comparison (150 000 lines in 0.2 s): `line-count.ts` goes with it.
- Refused by name: `--dry-run`, `-s`, `--date`, `-c`/`-C`, `--fixup`, `--squash`, `--reset-author`, `--trailer`, `-v`, `-p`,
  `--short`, `--porcelain`, `--pathspec-from-file`, pathspecs with globs or magic,
  `--author` with a name to look for in the history, `-e`, `commit.cleanup` `strip` and `verbatim`,
  a message (or an amended commit) that is not UTF-8: git turns it into UTF-8 or keeps its `encoding`.
- With nothing to commit git prints its whole `status`, rifty the last line of it; `--dry-run` needs the same text.
- A commit that ends a `merge` or a `cherry-pick` (`MERGE_HEAD`, `CHERRY_PICK_HEAD`, left there by another git) is refused
  by name. While one file has a conflict git commits another by its path; rifty refuses as without the path.
- A commit does not see a submodule at another commit (`-a` leaves it, its path is unknown): `status` lists none.
- An index of version 3 or 4 (`git add -N`, skip-worktree) is refused in isomorphic-git's words; one split in two
  files (`git update-index --split-index`) by `commit` alone, the other verbs read half of it.
- A lone CR in a message is lost. Names past U+FFFF beside ones from U+E000 are sorted otherwise than in git
  (isomorphic-git, every tree). A blob the index names and the repository lacks is committed; git refuses.
- No editor: a commit without `-m` or `-F` ends with 1, `--amend` keeps the message.

---
area: shell
status: draft
title: git log selects by date, author and message, shows patches and renames, and draws the graph
created: 2026-12-24
why: changelog tools and people call `git log --since`, `--grep`, `-p`, `--graph`; each ends with 128
sources: [packages/shell/tests/git-log.integration.test.ts, git 2.53.0]
code: [packages/shell/src/commands/_git-log.ts, packages/shell/src/commands/_git-pretty.ts, packages/git/src/history.ts]
---

## Context

- Refused by name: the list `LACKING` in `_git-log.ts`, `%<`, `%>`, `%w`, `%(…)`, `%N`, `%G?`,
  `--pretty=email`, `--date=format:…`, `--date=human`, `%ah`, `%ch`, pathspecs with globs or magic, `--branches=<pattern>` and its like.
- Renames: git finds them in every list of files (` a => b | 0`, `R100`), also of similar files; here only staged name lists do, and `log` with `--diff-filter` or `--follow`.
  Ties may differ. `diff.renames=copies` is refused there if a copy could show. A score can be a few percent off git's. Share the search with the other lists of `log`, `status` and the summary of `commit`.
- `--follow` of a copy with an edit: a symbolic link takes one of git's four places, here none. Files `p`, `q` unlike it, `s1`,
  the link `s2`, `s3` equal to `s1`: git `C099 s3 new`, rifty `C099 s1 new`.
- `--follow` beside 100 or more byte-identical files: `c/a000.md` to `c/a099.md` and `c/y.md` alike, `git mv c/y.md c/z.md`;
  git `C100 c/a000.md c/z.md`, rifty `R100 c/y.md c/z.md`. Measured: with 99 before it by path both say `R100`, with 100 not.
  Declared: rifty's answer leads to the commit that added the file.
- `--follow --no-renames`, also by `diff.renames=false`: `diff.renameLimit` is not heeded, the limit is 1000.
- `--no-rename-empty`: an added empty file counts towards `diff.renameLimit`; in git it does not.
- A binary file that became text (`\0foo\n` to `foo\n`): git `R080`, rifty `A`.
- `--follow -- sub/` of a submodule prints `sub/`, git `sub`; `--diff-filter=D --numstat -- sub/` of one that became a file
  counts the file's lines too.
- `git log main...<a file>`: git's line `error: object … is a blob, not a commit` and `Invalid symmetric difference
  expression`, rifty one `fatal:` line with the first text.
- `git stash list` takes the options of `git log`, but no path and no name of a stash.
- `refs/replace` and `.git/info/grafts` are not read: `git log` lists the history as it was committed. `%x80` to `%xff`
  are refused by name.
- `git log --first-parent a..b -- <path>`, also with `a...b`: rifty lists a merge whose parents `a` reaches, git does not.
- `checkout`, `branch -v`, `push`, `reset`, `tag -d`, `stash` print short names of 7 digits, git as many as
  `shortIds` in `packages/git/src/short-ids.ts` gives.
- `git log --not a...b`: refused by name.
- `[include]` in a configuration is not followed: `log.date` or `core.abbrev` in such a file has no effect.
- A pack index of version 1 (`pack.indexVersion=1`): refused by name; `main~1`, `show` and other commands end there
  with an error of isomorphic-git, and so they all do, where git goes on, with a broken `.idx` beside packed commits.
- An option after a path (`git log a -1`) is taken; git refuses most of them.
- `app/[slug]/page.tsx` is the file of that name. git lists `app/s/page.tsx` too, which fits the pattern: beside a directory
  `app/s` rifty refuses by name (`git.log.glob-pathspec`).
- Not as git: `--merges --no-merges` does not report a lost commit, `:/text --` and
  `a..:/text` are refused as unknown revisions.
- `git log main:a` lists nothing in git; rifty says the revision is unknown.
- `--pretty=r` is `raw`, whatever `pretty.r…` is configured.
- `:/text`, `a^!`, `a^@`, `a^-`: refused by name.
- `.mailmap` is not read: `%aN` is `%an`. `log.showSignature`, `log.mailmap`, `log.follow`,
  `log.excludeDecoration` neither.
- `git log --no-commit-id --name-only` prints the names before the text in git, after it here;
  `git log --first-parent --no-diff-merges --name-only` lists the files of a merge here, none in git.
- `git diff` with a conflict in the index: the lists and counts are refused by name (`git.diff.unmerged`), and the patch is
  one against a single side, git's is of both. rifty's own merge leaves no conflict in the index.
- `chmod +x` of a binary file, `git diff --stat`: git `f | Bin 3 -> 3 bytes`, rifty `f | Bin`, as git itself with `--cached`.
- `git diff`: `--diff-filter` and `-z` outside the staged name lists, `--exit-code`, `--quiet`, `--color=never`, patterns and `a...b` with several merge
  bases are refused by name; lint-staged calls the first two. So is `git show --stat` and its like.

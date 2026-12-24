---
area: shell
status: draft
title: "`find -delete` and `-exec` of a program that changes files are refused by name"
created: 2026-12-23
why: "A removal beyond GNU's takes a user's files, and each review of the first version found one more way to it."
user_story: As a coding agent, I want `find . -name node_modules -prune -exec rm -rf {} +` and `find . -name '*.log' -delete` to run as on Linux, but today they are refused by name.
sources: [PR #1043]
code: [packages/shell/src/commands/_find-expression.ts, packages/shell/src/commands/find.ts, packages/shell/src/commands/_fnmatch.ts]
---

## Context

`-exec` runs rifty's own readers only (`READS` in `find.ts`). A version with removal is in PR #1043 at
353fd9087: `-delete`, `execvp` shared with `env`, 9280 lists of removals and 352 rows of replaced
entries against GNU (`fixtures/find/removals.*`, `replaced.*`). What it removed and GNU 4.10 keeps:

- A directory's time or emptiness read after the walk had removed what was in it.
- An entry's kind from the directory's list, after an action put something else there:
  `\( -name '*.tmp' -o -type d -name '*.bak' \) -exec sh -c 'rm -rf {}.bak; mv {} {}.bak' \;`.
- A parent replaced during the walk. GNU keeps the directory open; a walk by path strings enters the
  new one, through a link even outside the tree.
- `-prune` on a file its own `-exec` made a directory.
- A pattern read otherwise than by glibc: `[![.]*` (it matches nothing there), `[а-я]`.
- An argument GNU rejects: `-type f,f`; still open, `-mtime +-99999999999999999999` (overflow).

Until then the way out is `find … -print0 | xargs -0r rm` (`rm -rf` for directories): the walk is over before anything goes.
`find … -exec sh -c '… "$1"' _ {} \;` names `xargs -0r sh …`, which is refused until parameters after `sh -c` land (#1322).

## Next

Back to it when all three hold:

1. Names and kinds come from the one source that plain search uses, and a pattern or an argument
   read otherwise than by GNU is refused or fixed there.
2. An action never enters a directory replaced during the walk: the VFS has a handle, or an identity
   to compare, for an open directory.
3. Random trees and lines, with actions that change the tree ahead of the walk, leave what GNU leaves
   in the same visit order. RED: the list above.

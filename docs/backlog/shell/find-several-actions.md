---
area: shell
status: draft
title: "`find` refuses a second `-exec` / `-delete` next to one that may change files"
created: 2026-12-23
why: "What a changed tree does to the rest of the line follows GNU's own order of reading it; a mistake removes a user's files."
user_story: As a coding agent, I want `find . -name '*.log' -exec grep -q ERR {} \; -delete` to run as on Linux, but today it is refused by name.
sources: [PR #1043]
code: [packages/shell/src/commands/_find-expression.ts, packages/shell/src/commands/find.ts]
---

## Context

GNU findutils 4.10, `d/a.tmp` (file), `d/a.tmp.bak/` (directory):

`find d -mindepth 1 -maxdepth 1 -name '*.tmp' -exec rm -rf {}.bak \; -exec mv {} {}.bak \; -o -type d -name '*.bak' -exec rm -rf {} \;`
leaves `d/a.tmp.bak`, by then a file. Our walk takes an entry's kind when it reads the directory, GNU
when it visits the entry. GNU also runs the actions for a directory that is gone by its visit.

`-name '[а-я]*'` with such an action is refused too: glibc in `C.UTF-8` takes nothing for the range.

## Next

First the readers before a removal (`-exec grep -q … \; -delete`): they change nothing. Then kind and
stat at the visit. RED: these lists in `fixtures/find/removals.mjs`.

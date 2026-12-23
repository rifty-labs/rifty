---
area: shell
status: draft
title: "`rm -r link/` keeps what GNU removes: the contents of the linked directory"
created: 2026-12-23
why: "`rm -rf link/` exits 0 and removes nothing; GNU empties the directory the link names"
user_story: As a user who clears a linked directory with `rm -rf dist/`, I want it empty as on Linux, but today the command succeeds and every file stays.
sources: [PR #1043]
code: [packages/shell/src/commands/rm.ts, packages/shell/tests/links-modes.test.ts]
---

## Context

GNU coreutils on Linux, `l -> a`, `a/b/f`, `a/g`:

- `rm -r l/`: `a` is emptied, then `rm: cannot remove 'l/': Not a directory`, status 1; `a` and `l` stay.
- `rm -rf l/`: the same, silent, status 0.

rifty prints the same message and status, but removes nothing (`planOne` answers for the operand
before it looks inside). Found by the table of `find` removals, whose lists leave this one out:
`find l/ -exec rm -rf {} \;` gives rm exactly `l/`. `find l/ -delete` is right.

## Next

RED: `links-modes.test.ts`, the tree after `rm -r d/ld/`. The host guard must name the entries under
the link's target, not the link.

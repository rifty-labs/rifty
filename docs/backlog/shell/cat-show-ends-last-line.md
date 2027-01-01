---
area: shell
status: draft
title: "`cat -A` / `cat -E` print `$` after a last line with no newline"
created: 2027-01-01
why: GNU marks only line ends that are there; a script or a diff of `cat -A` output sees a line end the file lacks
code: [packages/shell/src/commands/cat.ts]
---

## Context

Found in B42 (stdin readers), not of it: same answer from a pipe, `< f` and a host reader at every
read size, on `main` 2655630737 and the B42 branch.

GNU coreutils 9.4 (ubuntu 24.04, `od -c`): `printf 'abc\nxyz' | cat -A` → `abc$\nxyz`;
`cat -E` the same; `printf 'a\r\nb' | cat -A` → `a^M$\nb`.
rifty: `abc$\nxyz$`, `abc$\nxyz$`, `a^M$\nb$`.

Dedup: no backlog item names `cat.ts` `render` or show-ends (`terminal/reference/review-2026-06-07`'s
`cat -A` omitting `-v` is another, fixed); `stdin-readers.test.ts` (B42) reads `cat -v` for this.

## Next

Owner shell; RED first: the three rows above against GNU.

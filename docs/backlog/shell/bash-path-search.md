---
area: shell
status: draft
title: "Where a bash's search of PATH differs from bash: the hash, ~, interpreters, which of a builtin"
created: 2026-12-31
why: "`pick; cd sub; pick` runs another file than bash, and a file with `#!/bin/cat` is 126, not run."
sources: [docs/public/compat/shell.md, packages/shell/fixtures/bash/bash-path-interpreter-5.3.9.json]
code: [packages/shell/src/command-resolver.ts, packages/shell/src/sh-file.ts]
---

## Context

bash 5.3.9 beside rifty: rows `declared: …` of
`packages/shell/tests/bash-path-interpreter.test.ts`, `PATH=first:second:…` but for `~`. The hash and
`~` are measured with a broken and a good first file, the rest with the one file named.

- **The shell has no hash of the commands it found.** bash runs the pathname it found before; rifty
  searches again.

  | Line | bash | rifty, the new first broken | rifty, it good |
  |---|---|---|---|
  | `pick; cd sub; pick` | `sub/second/pick` | stops at `first/pick`, 126 | runs `sub/first/pick` |
  | `pick; chmod +x first/pick; pick` | `second/pick` | stops at `first/pick`, 126 | runs `first/pick` |

  A relative entry's broken file named again (`pick; pick`): bash's second message says `./first/pick`,
  rifty's `first/pick`, 126 both (probe 2027-01-01, no test row).

- **A literal `~` of `PATH`** (`PATH='~/bin':second:/bin`), `pick` in a directory named `~`: bash reads
  `HOME` there and runs `second/pick`; rifty stops at the broken `~/bin/pick`, 126, or runs the good
  one. The other half, a file in `$HOME/bin` not found: `path-tilde-search.md`.
- **`#!/work/interp` (a script of the project), `#!/bin/cat`, `#!/usr/bin/basename`**: Linux runs the
  interpreter; rifty says `bad interpreter: No such file or directory`, 126. Others are not measured.
- **`which` of `echo`, `printf`, `pwd`, `true`, `false`, `cd`, `kill`** with a broken file of that name in
  `first`: Linux's `which` prints `first/echo`, rifty's the name `echo`; `env which echo` the same.
- **An empty entry of `PATH` and one that ends with `/`** (`PATH=:/bin`, `PATH=first/:/bin`): bash names
  the file `./pick` and `first/pick` in `command -v` and `$0`, rifty `pick` and `first//pick`. Same
  file, same status (probe 2027-01-01, no test row). `bad interpreter` names it as bash.

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)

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

bash 5.3.9 beside rifty: rows `declared: …` and `a name with a slash` of
`packages/shell/tests/bash-path-interpreter.test.ts`, `PATH=first:second:…` but for `~`. The hash and
`~` are measured with a broken and a good first file, the rest with the one file named.

- **The shell has no hash of the commands it found.** bash runs the pathname it found before; rifty
  searches again.

  | Line | bash | rifty, the new first broken | rifty, it good |
  |---|---|---|---|
  | `pick; cd sub; pick` | `sub/second/pick` | stops at `first/pick`, 126 | runs `sub/first/pick` |
  | `pick; chmod +x first/pick; pick` | `second/pick` | stops at `first/pick`, 126 | runs `first/pick` |

- **A literal `~` of `PATH`** (`PATH='~/bin':second:/bin`), `pick` in a directory named `~`: bash reads
  `HOME` there and runs `second/pick`; rifty stops at the broken `~/bin/pick`, 126, or runs the good
  one. The other half, a file in `$HOME/bin` not found: `path-tilde-search` of #2238.
- **`#!/work/interp` (a script of the project), `#!/bin/cat`, `#!/usr/bin/basename`**: Linux runs the
  interpreter; rifty says `bad interpreter: No such file or directory`, 126. Others are not measured.
- **`which` of `echo`, `printf`, `pwd`, `true`, `false`, `cd`, `kill`** with a broken file of that name in
  `first`: Linux's `which` prints `first/echo`, rifty's the name `echo`; `env which echo` the same.
- **`bash -c './first/pick a'`, `#!/usr/bin/no-such-interp`**: bash says `bash: ./first/pick: … bad
  interpreter: …`, 126; rifty the same without `bash: `, 127. `#!/bin/bash` with CRLF: as bash. In a
  bash file it is not measured.

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)

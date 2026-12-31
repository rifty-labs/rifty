---
area: shell
status: draft
title: "A bash's search of PATH has no hash, no ~ and no interpreter but bash, sh, env and node"
created: 2026-12-31
why: "`pick; cd sub; pick` runs another file than bash, and a file with `#!/bin/cat` stops a bash script with 126."
sources: [docs/public/compat/shell.md, packages/shell/fixtures/bash/bash-path-interpreter-5.3.9.json]
code: [packages/shell/src/command-resolver.ts, packages/shell/src/sh-file.ts]
---

## Context

bash 5.3.9 beside rifty, `PATH=first:second:…`, `second/pick` good. Rows `declared: …` of
`packages/shell/tests/bash-path-interpreter.test.ts`, each with a broken and a good first file.

- **The shell has no hash of the commands it found.** bash runs the pathname it found before; rifty
  searches again.

  | Line | bash | rifty, the new first broken | rifty, it good |
  |---|---|---|---|
  | `pick; cd sub; pick` | `sub/second/pick` | stops at `first/pick`, 126 | runs `sub/first/pick` |
  | `pick; chmod +x first/pick; pick` | `second/pick` | stops at `first/pick`, 126 | runs `first/pick` |

- **A literal `~` of `PATH`** (`PATH='~/bin':second:/bin`), `pick` in a directory named `~`: bash reads
  `HOME` there and runs `second/pick`; rifty stops at the broken `~/bin/pick`, 126, or runs the good
  one. The other half, a file in `$HOME/bin` not found: `path-tilde-search` of #2238.
- **An interpreter that is a script of the project (`#!/work/interp`) or a command of rifty
  (`#!/bin/cat`, `#!/usr/bin/basename`)**: Linux runs it; rifty says `bad interpreter: No such file or
  directory`, 126.

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)

---
area: shell
status: draft
title: "Bash's search of PATH does not expand a literal ~"
created: 2026-12-31
why: "`PATH=\"~/bin:$PATH\"` keeps the `~`; bash still finds the file, rifty answers 127 or runs a later entry's file."
sources: [docs/public/compat/shell.md, bash 5.3.9]
code: [packages/shell/src/program-dirs.ts, packages/shell/src/bash-program.ts]
---

## Context

Quotes keep the `~` of `PATH="~/bin:…"`. bash 5.3.9 expands it when it searches; `spellings`
(`program-dirs.ts`) takes the entry as a relative path.

Rows of `packages/shell/tests/bash-program.test.ts` ("a gap with and without -l"), `foo` in `~/bin`:

| `PATH` | bash 5.3.9 | rifty |
|---|---|---|
| `"~/bin:$PATH"` | runs `~/bin/foo` | 127 |
| `"~/bin:$HOME/b:$PATH"`, `foo` in both | runs `~/bin/foo` | runs `$HOME/b/foo` |

The same for `bash foo` and, with `PATH` set by the login profile, `bash -l foo`. Before #2238 a login
bash did not see its profile's `PATH`: 127 in both.

A command by name (`bash -c foo`, `PATH` from the environment): bash runs `~/bin/foo`, rifty
`command not found` (127); probe 2026-12-31, no test row.

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)

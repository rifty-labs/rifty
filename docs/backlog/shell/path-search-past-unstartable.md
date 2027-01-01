---
area: shell
status: draft
title: "Past a file that does not start: dash's EACCES, an npm script's sh and rifty's npx answer otherwise"
created: 2027-01-01
why: "`npm run go` with a broken launcher first on PATH says `not found` where npm runs the next one; a directory as interpreter is 127 `not found`, dash 126 `Permission denied`"
sources: [packages/shell/fixtures/path-search-sweep/README.md, docs/backlog/shell/reference/path-search-past-unstartable]
code: [packages/shell/src/command-resolver.ts, packages/shell/src/commands/env.ts, packages/shell/src/shell.ts, packages/shell/src/commands/npx.ts]
---

## Context

The PATH-search sweep (`packages/shell/fixtures/path-search-sweep`, real tools pinned by its
`capture.sh`), main 8284d7c708, family `b39`: a first `pick` with its execute bit whose `#!`
interpreter does not start. Loud in every row (a status or a word), never another program run.

| | What differs | Rows wrong on main | Trial (`reference/`) | Stops on |
|---|---|---|---|---|
| C2 | Interpreter there but no program (a directory, no execute bit): dash remembers EACCES, 126 `Permission denied`; rifty 127 `not found` — `sh -c`, sh files, `env`, `xargs`, `timeout`, `spawn` (EACCES/ENOENT), `sh ./x`, `npm run` | 130/765 sh, 110/561 env/xargs, 20/102 env -i/timeout, 10/51 spawn, 30/102 `sh ./x`, 10+5 npm run | `c2-trial.patch`: 1256 mended, 60 wrong where main was right | dash's rule: the last error other than ENOENT wins (a second linked to itself: ELOOP, 127 `Too many levels…`) in every search (`resolveProgram`, `env.ts`, `shell.ts` resolve, a name with `/`) |
| C4 | An npm script's sh (`Shell({ shName: 'sh' })`, not `binSh`: Workbench, no-COI) takes the first file on PATH and, its interpreter absent, says `sh: 1: pick: not found` 127; dash goes on to the next (a parent's `.bin`) | 17/17 `npm run`, 17/17 `npm run` with `cd` | `c4-trial.patch`: 98 mended, 42 wrong where main was right | `vfs/mode-enforcement`: all 42 have a second without its execute bit, which dash passes over and rifty would run, as `sh -c` does today |
| C5 | rifty's `npx` starts the first upward `.bin` file itself: 126 `bad interpreter` where npm's sh runs the next one (17) or says `sh: 1: pick: not found` 127 (14) | 31/51 | none | as C4; `npx.ts:158-176` |

Reach: rifty's npm writes `.bin` targets 0o755 and takes the CR off `#!`; C4/C5 need a package bin
with an absolute `#!` to a program rifty lacks (python, perl, zsh) and a second bin of that name
further on PATH. C2 needs a directory or a file without its bit named as interpreter.

Kin: `sh-executor-dash-differences` («spawn's errors», a loop on `PATH` before a match) is the same
last-error rule.

## Reproduce

Sweep: `packages/shell/fixtures/path-search-sweep/README.md`. Trial patches are against
856ffb16fb (same shell code as 8284d7c708) and show the cause, not the fix.

## Challenge

challenge: 2027-01-01 — finding capture; no premise critic (README §Challenge)

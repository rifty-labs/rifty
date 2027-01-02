---
area: shell
status: draft
title: "Past a file that does not start: dash's EACCES, an npm script's sh and rifty's npx answer otherwise"
created: 2027-01-01
why: "`npm run go` with a broken launcher first on PATH says `not found` where npm runs the next one; a directory as interpreter is 127 `not found`, dash 126 `Permission denied`"
sources: [packages/shell/fixtures/path-search-sweep/README.md, docs/backlog/shell/reference/path-search-past-unstartable/repro.md, docs/public/compat/shell.md]
code: [packages/shell/src/command-resolver.ts, packages/shell/src/commands/env.ts, packages/shell/src/shell.ts, packages/shell/src/commands/npx.ts]
---

## Context

The PATH-search sweep (`packages/shell/fixtures/path-search-sweep`, real tools by its `capture.sh`),
on 746e7d5b3d (main 8284d7c708 + B39's C3), family `b39`: a first `pick` with its execute bit whose
`#!` interpreter does not start. For these three every such row is loud (a status or a word), none
runs another program (the quiet ones of that family were `which` and `command -v` outside bash, mended
since: `which-by-mode.test.ts`). Declared: compat «Finding a command».

| | What differs | b39 rows wrong | Trial (`reference/`, on 746e7d5b3d, all families) | Stops on |
|---|---|---|---|---|
| C2 | The interpreter is there but no program (a directory, no execute bit): dash remembers EACCES and ends with 126 `Permission denied`; rifty 127 `not found` (env, xargs, timeout: `No such file or directory`; `spawn`: ENOENT for EACCES) | sh 130/765, `binSh` without `shName` 20/102, env/xargs 110/561, `env -i`/timeout 20/102, spawn 10/51, `sh ./x` 30/102, `npm run` 10/51, `npm run PATH=` 5/17 | `c2-trial.patch`: 1297 mended (210 b39); 60 wrong where the base was right: 40 a second linked to itself, 20 `binSh` without `shName` with a first without its bit | 40: dash's rule, the last error other than ENOENT wins (ELOOP, 127 `Too many levels…`), in every search (`resolveProgram`, `env.ts`, `shell.ts` resolve, a name with `/`); 20: `vfs/mode-enforcement` |
| C4 | An npm script's sh (`Shell({ shName: 'sh' })`, not `binSh`: Workbench, no-COI) takes the first file on PATH and, its interpreter absent, says `sh: 1: pick: not found` 127; dash goes on to the next (a parent's `.bin`) | `npm run` 17/51, `npm run` with `cd` 17/17 | `c4-trial.patch`: 98 mended (34 b39); 42 wrong where the base was right, all with a second without its execute bit, all quiet; 70 more rows wrong before turn quiet, 17 of them b39 with `script-shell=/bin/bash` (bash 126, the trial runs the second) | `vfs/mode-enforcement` (dash passes a file without its bit over; rifty runs it, as `sh -c` does today); `npm run` does not read `script-shell` (`npx-child-status`) |
| C5 | rifty's `npx` starts the first upward `.bin` file itself (`npx.ts:158-176`), npm through its sh: second good → npm runs it, rifty 127 `bad interpreter` (126 with CR) — 17; no good second → npm's dash 126 `Permission denied` (C2's interpreters) or 127 `not found`, rifty 127 / 126 `bad interpreter` — 14 | 31/51 | none | the same cause as `npx-child-status` (npx without npm's sh); whether C2 and mode-enforcement bind it as C4 is open (no trial) |

Reach: rifty's npm writes `.bin` targets 0o755 and takes the CR off `#!` (ADR-0596 §7); C4 and C5
need a package bin with an absolute `#!` to a program rifty lacks (python, perl, zsh) and a second
bin of that name further on PATH. C2 needs a directory or a file without its bit named as interpreter.

Kin: `sh-executor-dash-differences` («spawn's errors», a loop on `PATH` before a match): the same
last-error rule. `npx-child-status`: npx without npm's sh.

## Question

Does C5 follow C4 (npx through an npm-like sh search), and does that need `vfs/mode-enforcement`
first, as C4's trial does? No trial yet.

## Reproduce

`reference/path-search-past-unstartable/repro.md`: rows of the sweep and a tree per class. Trial
patches apply to 856ffb16fb, 8284d7c708 and 746e7d5b3d; they show the cause, not the fix.

## Challenge

challenge: 2027-01-01 — finding capture; no premise critic (README §Challenge)

---
area: shell
status: draft
title: Builtins a line still refuses (`source`, `eval`, `shift`, `trap` …) run as the shell's
created: 2026-12-09
why: "`. ./env.sh`, `eval`, `type`, `trap … EXIT`, `set -x` and `read -n 1` refuse the whole line by name where bash and dash run it"
sources: [docs/public/compat/shell.md, docs/backlog/shell/shell-script-support-surface.md]
code: [packages/shell/src/line-builtins.ts, packages/shell/src/builtin-options.ts, packages/shell/src/command-names.ts]
---

## Context

The names: `MISSING_BUILTIN_NAMES`; the options: `OPTIONS`, `SET_LACKS` in `builtin-options.ts`. A
refusal comes before the line runs, so `type x || b` never takes the wrong branch. Recorded agent
commands use `source` and `set -x` most. `return`, `local`, `shift` come with functions
(`shell/compound-commands-in-lines`).

Line builtins run before command lookup, so `hasCommand('[')`/`commandNames()` do not list them
(ADR-0362's one inventory: open).

`trap … INT`/`EXIT` with `$$` are one task, after the terminal's Ctrl+C reaches a whole job: pnpm
11.28.1 to 11.29.1 puts `trap '… kill -s INT $$ …' INT;` before every script it runs (5 of 98
repositories that pin pnpm; later and v10 releases do not).

Counted 2026-12-24 (uses of a construct, one per line):

| | npm scripts of 337 repositories (10 767) | agents' commands (10 098) | `.sh` files of those repositories (303) |
|---|---|---|---|
| `trap` | 0 | 11 | 97, most `EXIT`; 10 in files without docker, python and the like |
| `$$` | 0 | 6 | 34 |
| `$!` | 1 | 30 | 24 |
| `kill` | 2 | 68 | 20 |
| `wait` | 4 | 1 | 10 |
| `cmd &` | 7 | 97 | not counted |
| `pkill`, `pgrep`, `lsof` | not counted | 170 | not counted |
| `PPID` | not counted | not counted | 0 |

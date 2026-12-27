---
area: shell
status: draft
title: Builtins a line still refuses (`type`, `umask` …) run as the shell's
created: 2026-12-09
why: "`type` and `read -n 1` refuse the whole line by name where bash and dash run it"
sources: [docs/public/compat/shell.md, docs/backlog/shell/shell-script-support-surface.md]
code: [packages/shell/src/line-builtins.ts, packages/shell/src/builtin-options.ts, packages/shell/src/command-names.ts]
---

## Context

The names: `MISSING_BUILTIN_NAMES`; the options: `OPTIONS`, `SET_LACKS` in `builtin-options.ts`. A
refusal comes before the line runs, so `type x || b` never takes the wrong branch. Recorded agent
commands use `type` and `trap` most.

Line builtins run before command lookup, so `hasCommand('[')`/`commandNames()` do not list them
(ADR-0362's one inventory: open).

Remaining for `trap`: signals beyond INT and EXIT, full option handling.

Builtin help on a typed line (2026-12-27). `exit --help; echo after:$?` on GNU bash 5.3.9
prints help beginning with `exit: exit [n]`, then `after:2`, and ends with 0. In rifty's
`Shell.run`, `exit` in `line-builtins.ts` diagnoses `--help: numeric argument required` and
ends the line with 2. Outside EXIT, `exit x; echo after:$?` also ends the line with 2
where bash 5.3.9 diagnoses `x`, prints `after:2` and ends with 0.

Counted 2026-12-24 (uses of a construct, one per line):

| | npm scripts of 337 repositories (10 767) | agents' commands (10 098) | `.sh` files of those repositories (303) |
|---|---|---|---|
| `trap` | 0 | 11 | 97, most `EXIT`; 10 in files without docker, python and the like |
| `$$` | 0 | 6 | 34 |
| `$!` | 1 | 30 | 24 |
| `kill` | 2 | 68 | 20 |
| `wait` | 4 | 1 | 10 |
| `cmd &` | 7 | 97 | not counted |
| `PPID` | not counted | not counted | 0 |

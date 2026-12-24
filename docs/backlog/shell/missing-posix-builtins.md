---
area: shell
status: draft
title: Builtins a line still refuses (`exec`, `type`, `trap`, `wait` …) run as the shell's
created: 2026-12-09
why: "`exec`, `type`, `trap … EXIT`, `wait` and `read -n 1` refuse the whole line by name where bash and dash run it"
sources: [docs/public/compat/shell.md, docs/backlog/shell/shell-script-support-surface.md]
code: [packages/shell/src/line-builtins.ts, packages/shell/src/builtin-options.ts, packages/shell/src/command-names.ts]
---

## Context

The names: `MISSING_BUILTIN_NAMES`; the options: `OPTIONS`, `SET_LACKS` in `builtin-options.ts`. A
refusal comes before the line runs, so `type x || b` never takes the wrong branch. Recorded agent
commands use `wait` most.

Line builtins run before command lookup, so `hasCommand('[')`/`commandNames()` do not list them
(ADR-0362's one inventory: open).

---
area: shell
status: draft
title: Execute preflighted shell programs on both hosts
created: 2026-06-25
why: Backlog tracks shell primitives, but not the user-facing script workflows: `sh -c`, executable `.sh`, shebang shell scripts, and npm package scripts that are shell programs.
user_story: As a developer running package scripts in rifty, I want supported shell scripts to run faithfully and unsupported shell grammar to fail loudly, rather than a partial parser silently accepting script text it cannot execute like real shell.
sources: [Q-2026-06-25-shell-research, ADR-0146, ADR-0148, docs/public/compat/package-tooling.md, docs/backlog/shell/parameter-expansion.md]
code: [packages/shell/src/builtins.ts, packages/shell/src/tokenize.ts, apps/playground/src/workers/real-vite-bootstrap.ts, apps/playground/src/glue/npm-shell-command.ts]
---

## Remaining (ADR-0618)

File preflight shipped. Parsed scripts stop at `shell.script.execute`.
Run the same tree through terminal file lookup, `sh file args`, child_process
and bin callers. Preserve process identity, signals and stdio through `exec`.
Prove unmodified pnpm shims (run, exec, dlx, pnpx and Vite build) first in COI
Workbench, then no-COI. Remove the legacy child line path once files, `sh -c`
and npm scripts pass dash parity and existing line cases on both hosts.
Keep unsupported constructs loud before the chosen input's first effect.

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

The COI Workbench runs sh files: terminal, `sh -c`/`npm run` lines, `child_process`
(`sh-script-files.spec.ts`, unit `script-execution.test.ts` against live dash). Left:
- no-COI host: `shell.script.host`, `child_process.sh.script-file`.
- Routes not on the one sh entry yet: local `npx` of a sh file (still Node, even with an
  import in a comment), `env -S sh …`, the cut-`#!` fallback, the Node bin loader
  (`runtime-js.bin-launcher`), a `sh` shadowed on `PATH`.
- Executor forms refused by name: file redirects (`shell.script.redirect`), `cd`, `sed`
  beyond one `s` on stdin, `exec node <option>` (`child_process.sh.exec-node-option`).
- Vite build through unmodified pnpm launchers (`pnpm run build`).
- Remove the legacy child line path once files, `sh -c` and npm scripts pass dash parity
  and existing line cases on both hosts.
Keep unsupported constructs loud before the chosen input's first effect.

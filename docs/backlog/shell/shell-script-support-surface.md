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
- Programs before `exec` (2b): the script runs dash builtins only and refuses any other
  program when reached (`shell.script.external-command`). Bring them back with real fd-0
  inheritance: dash's children share fd 0 (the inherited stdin `process-stdin-reader`
  gives Worker children is the candidate).
- Executor forms refused by name: `printf`, `cd` and other dash builtins
  (`shell.script.builtin`), file redirects (`shell.script.redirect`), fds past 2
  (`shell.script.fd`), `sed` beyond one literal `s` on a pipe, `test` beyond the operator
  tables or past one `!`, `[ -s dir ]`, `exec node <option>`
  (`child_process.sh.exec-node-option`; pnpm writes it for a `#!/usr/bin/env -S node
  --no-warnings` bin), `exec` with redirects or of another program (`shell.script.exec`).
- Fidelity nits (R2): `$0` of a file found through a relative `PATH` entry, `..` after a
  symlink in a path, `IFS` from the environment, `command -v ./dir`, `exit +1`, the process
  name after `exec` (`ps`).
- Execute bit: a file without it starts (Linux: 126); `[ -x ]` reads it.
- Terminal: `/bin/sh` typed as a path (the shell's `sh` runs by name), a `chmod` command.
- Vite build through unmodified pnpm launchers (`pnpm run build`).
- Remove the legacy child line path once files, `sh -c` and npm scripts pass dash parity
  and existing line cases on both hosts.
Keep unsupported constructs loud before the chosen input's first effect.

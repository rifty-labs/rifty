---
area: shell
status: draft
title: Execute preflighted shell programs on both hosts
created: 2026-06-25
why: Backlog tracks shell primitives, but not the user-facing script workflows: `sh -c`, executable `.sh`, shebang shell scripts, and npm package scripts that are shell programs.
user_story: As a developer running package scripts in rifty, I want supported shell scripts to run faithfully and unsupported shell grammar to fail loudly, rather than a partial parser silently accepting script text it cannot execute like real shell.
sources: [Q-2026-06-25-shell-research, ADR-0146, ADR-0148, docs/public/compat/package-tooling.md, docs/backlog/shell/parameter-expansion.md]
code: [packages/shell/src/runner.ts, packages/shell/src/child-commands.ts, packages/workbench/src/workers/node-entry-sh.ts]
---

## Remaining (ADR-0618)

sh files run with the whole language of a `sh -c` line, on COI and no-COI hosts
(`sh-script-files.spec.ts`, `no-coi-child-process-commands.spec.ts`, unit `script-execution.test.ts`
against live dash). Left:
- `trap` beyond INT and EXIT, `cmd &`, `/dev/tty` (`pnpm run`'s own launcher).
- `sh` reading its commands from stdin (`curl … | sh`, `sh -s`): `child_process.sh.invocation`.
- Local `npx` of a sh file (still Node, even with an import in a comment) and the Node bin loader
  (`runtime-js.bin-launcher`); a `sh` shadowed on `PATH`.
- `spawnSync` / `execFileSync` of a sh file (`child_process.spawnSync`, COI Node programs only).
- `exec node -e` / `-v` in the process itself (now a child of it).
- `sed` past `p`, `d`, `q`, `s`; `awk`, `tr`, `cut`: commands, refused by name or `not found`.
- Execute bit: a file without it starts or is found on `PATH` (Linux: 126 / skipped).
  With `chmod +x` available, scripts can now opt in and the shell can enforce exit 126.
- The process name after `exec` (`ps`).

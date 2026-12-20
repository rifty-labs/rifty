---
area: shell
status: draft
title: Shell state and environment profile fidelity
created: 2026-06-25
why: cwd/env mutation is user-visible through owner-resident shell sessions, child processes, `npm run`, and PTY exit frames, but the model is spread across closures and snapshots.
user_story: As a developer running Node files and npm scripts in rifty, I want `PWD`, `OLDPWD`, `PATH`, `export`, `unset`, and npm lifecycle env to behave like a real shell/npm surface where supported, with explicit loud gaps where not supported.
sources: [Q-2026-06-25-shell-research, ADR-0146, ADR-0148, docs/public/compat/package-tooling.md]
code: [packages/shell/src/shell.ts, packages/shell/src/commands/cd.ts, packages/shell/src/commands/env.ts, apps/playground/src/workers/pty-server.ts, apps/playground/src/glue/npm-shell-command.ts, apps/playground/src/workers/real-vite-bootstrap.ts]
---

## Context

The owner-resident shell makes cwd/env durable session state. Today `cd` mutates
cwd through an injected closure, bare `KEY=value` can persist env, fresh owner
shells may start with little baseline env, and npm scripts do not yet have a
faithful npm lifecycle environment.

This item is about the real process-observable environment, not terminal UI
polish. Child programs observe `process.env`; package scripts branch on these
values.

Measured (PR t3/sh-line-exit review, dash 0.5.12, rifty `sh -c`), main's too for bare and
prefix assignments; `X=7 :` (special builtin, persists since that PR) follows them:

| line | dash | rifty |
|---|---|---|
| `X=7; sh -c 'echo "[$X]"'` (also `X=7 :; …`) | `[]` (not exported) | `[7]` (every shell variable is in the env) |
| `X=7 Y=$X env` / `X=7 Y=$X; echo $Y` | `Y=7` / `7` (left to right) | `Y=` / empty (each value expands before any assignment) |
| `< /missing X=7 echo hi` (also `< f X=7 exit 3`) | `X=7` is an assignment | `X=7` is the command name (`command not found`) |

## Options or Next

1. Introduce a `ShellState` module for cwd/env mutation and snapshots.
2. Decide and test `PWD`/`OLDPWD` behaviour for `cd`, failed `cd`, and restored
   sessions against real shell/npm observations where relevant.
3. Add `export` and `unset`, or loud `NotImplementedError` entries plus compat
   rows if not implemented in the milestone.
4. Define an owner-owned `EnvironmentProfile` baseline: `HOME`, `PWD`, `PATH`,
   and any browser-honest values needed by reachable programs. Done: login env
   (`RIFTY_LOGIN_ENV`) and a terminal session's `TERM`/`COLORTERM`/`LANG`
   (`RIFTY_TERMINAL_ENV`, ADR-0624); a bare `TERM=…` persists across reopen, as
   any changed login default (ADR-0531 §6).
5. Define npm-run overlays such as `.bin` PATH prefix, `INIT_CWD`, lifecycle
   event values, and package metadata env only where verified. Done: the
   built-in npm's script env (`npmScriptEnv`: npm's HOME rule; table vs npm
   11.21.3 in `workers/test-fixtures/npm-script-env-table.ts`). Pinned there: no
   `.bin` PATH prefix; `PATH= npm run x` runs the line where npm's own `sh` spawn
   fails (PATH = the prefix alone).
6. Add shell unit tests and playground owner tests proving env survives PTY runs
   and reaches `node <file>`/npm scripts.

## Reversibility

Potentially IRREVERSIBLE if public environment behaviour changes. Record any
chosen `PWD`/`OLDPWD`, `PATH`, or npm lifecycle contract through the decision
workflow before treating it as compatibility.

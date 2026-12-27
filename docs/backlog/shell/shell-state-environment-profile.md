---
area: shell
status: draft
title: Shell state and environment profile fidelity
created: 2026-06-25
why: cwd/env mutation is user-visible through owner-resident shell sessions, child processes, `npm run`, and PTY exit frames, but the model is spread across closures and snapshots.
user_story: As a developer running Node files and npm scripts in rifty, I want `PWD`, `OLDPWD`, `PATH` and npm lifecycle env to behave like a real shell/npm surface where supported, with explicit loud gaps where not supported.
sources: [Q-2026-06-25-shell-research, ADR-0146, ADR-0148, docs/public/compat/package-tooling.md]
code: [packages/shell/src/shell.ts, packages/shell/src/commands/cd.ts, packages/shell/src/commands/env.ts, apps/playground/src/workers/pty-server.ts, apps/playground/src/glue/npm-shell-command.ts, apps/playground/src/workers/real-vite-bootstrap.ts]
---

## Context

The owner-resident shell makes cwd/env durable session state. Today `cd` mutates
cwd through an injected closure, fresh owner
shells may start with little baseline env, and npm scripts do not yet have a
faithful npm lifecycle environment.

This item is about the real process-observable environment, not terminal UI
polish. Child programs observe `process.env`; package scripts branch on these
values.

`cd ..` in `sh` (for 2; dash 0.5.12, 2026-12-27): from `/usr`, `PWD=/usr/. sh -c 'pwd; cd ..; pwd'`
prints `/usr/.`, then `/usr`; rifty `/usr/.`, then `/`. With `PWD=/usr/bin/..` the second line is
`/usr/bin`, here `/`. With `PWD=/usr` both print `/`.

## Options or Next

1. Introduce a `ShellState` module for cwd/env mutation and snapshots.
2. Decide and test `PWD`/`OLDPWD` behaviour for `cd`, failed `cd`, and restored
   sessions against real shell/npm observations where relevant.
3. Done: `export`, `unset`, `set -a`; a bare assignment is not exported.
4. Define an owner-owned `EnvironmentProfile` baseline: `HOME`, `PWD`, `PATH`,
   and any browser-honest values needed by reachable programs. Done: login env
   (`RIFTY_LOGIN_ENV`) and a terminal session's `TERM`/`COLORTERM`/`LANG`
   (`RIFTY_TERMINAL_ENV`, ADR-0624); a bare `TERM=…` persists across reopen, as
   any changed login default (ADR-0531 §6).
5. Define npm-run overlays such as `.bin` PATH prefix, `INIT_CWD`, lifecycle
   event values, and package metadata env only where verified. Done: the
   built-in npm's script env (`glue/npm-lifecycle.ts`, ADR-0649; table vs npm
   11.21.3 in `workers/test-fixtures/npm-script-env-table.ts`). Pinned there:
   `PATH= npm run x` runs the line where npm's own `sh` spawn fails (PATH = the
   prefix alone). Open in the built-in npm: a script's line finds rifty's own
   command (`node`, `uname`) before one of that name in `.bin`, and `.bin` where the
   line's `PATH` lacks it (npm's `sh` reads `PATH` alone, as its nested `sh -c` does
   here); `cd link && npm run x` looks for the package and its `.bin` up the path as
   typed, npm up the physical one.
6. Add shell unit tests and playground owner tests proving env survives PTY runs
   and reaches `node <file>`/npm scripts.

## Reversibility

Potentially IRREVERSIBLE if public environment behaviour changes. Record any
chosen `PWD`/`OLDPWD`, `PATH`, or npm lifecycle contract through the decision
workflow before treating it as compatibility.

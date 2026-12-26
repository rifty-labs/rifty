---
area: runtime-js
status: draft
title: "`process.execPath` names no file, and only `child_process`'s async routes and inherited `spawnSync` start it"
created: 2026-12-23
why: "Node's `execPath` is a file a program can stat, resolve or link to; rifty's `/usr/local/bin/rifty` is a name `child_process` knows: the file system has nothing there, and the shell and `execSync` do not find it"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/machine-identity.ts, packages/shell/src/program-dirs.ts, packages/runtime-js/src/ipc/handlers.ts]
---

## Context

Workbench terminal, Chromium, 2026-12-23: `node -p "require('fs').existsSync(process.execPath)"` →
`false`; Node v24.16.0 → `true`. The same holds for this machine's other programs (`/bin/sh`,
`/usr/bin/env`, `/usr/local/bin/node`): lookup finds them by `program-dirs.ts`, `fs` does not
(shell.md «Shell file execution», `[ -e … ]`).

Same day, PR #1044 review; Node runs each:

- typed `/usr/local/bin/rifty child.cjs`: 127, `No such file or directory`
  (`/usr/local/bin/node child.cjs` runs);
- a file with `#!/usr/local/bin/rifty`: `bad interpreter`, through `spawn` `ENOENT`;
- `exec "$1" ok.cjs` in a sh file given `process.execPath`: 127, `not found`.

No program of the 2026-12-23 ecosystem run stopped on it. Trigger: a program that stats
`execPath` before starting it (`which`), or the next machine-files unit.

ShellJS 0.10.0 (`import s from 'shelljs'`, `s.config.silent = true`):
`s.which('node') ? 1 : 0` yields 1 on Linux Node 24.16.0 and 0 in Workbench (Chromium COI,
`d6eca04747`). In a separate terminal check there, `command -v node` succeeds and `which node` prints `node`.

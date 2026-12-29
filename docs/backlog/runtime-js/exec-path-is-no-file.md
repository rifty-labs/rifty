---
area: runtime-js
status: draft
title: "`process.execPath` names no file"
created: 2026-12-23
why: "Node's `execPath` is a file a program can stat, resolve or link to; rifty's `/usr/local/bin/node` starts, but the file system has nothing there"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/machine-identity.ts, packages/shell/src/program-dirs.ts]
---

## Context

Workbench terminal, Chromium, 2026-12-23: `node -p "require('fs').existsSync(process.execPath)"` →
`false`; Node v24.16.0 → `true`. The same holds for this machine's other programs (`/bin/sh`,
`/usr/bin/env`): lookup finds them by `program-dirs.ts`, `fs` does not
(shell.md «Shell file execution», `[ -e … ]`).

Since 2026-12-28 the path is `/usr/local/bin/node`: typed, in a `#!` line and after a sh file's `exec` it starts
node. What is left is the file.

pnpm 11.5.2 looks for its own `node` on `PATH` (`which`) only under `scripts-prepend-node-path`, and takes a miss as
"another node": a warning, or one more `PATH` entry.

No program of the 2026-12-23 ecosystem run stopped on it. Trigger: a program that stats
`execPath` before starting it (`which`), or the next machine-files unit.

By the name `node`, cause not traced: ShellJS 0.10.0 (`import s from 'shelljs'`,
`s.config.silent = true`): `s.which('node') ? 1 : 0` yields 1 on Linux Node 24.16.0 and 0 in
Workbench (Chromium COI, `d6eca04747`). In a separate terminal check there, `command -v node`
succeeds and `which node` prints `node`.

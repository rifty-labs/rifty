---
area: runtime-js
status: draft
title: "`process.execPath` names no file: `fs.existsSync(process.execPath)` is false"
created: 2026-12-23
why: "Node's `execPath` is a file a program can stat, resolve or link to; rifty's `/usr/local/bin/rifty` starts node through every `child_process` route but the file system has nothing there"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/machine-identity.ts, packages/shell/src/program-dirs.ts]
---

## Context

Workbench terminal, Chromium, 2026-12-23: `node -p "require('fs').existsSync(process.execPath)"` →
`false`; Node v24.16.0 → `true`. The same holds for this machine's other programs (`/bin/sh`,
`/usr/bin/env`, `/usr/local/bin/node`): lookup finds them by `program-dirs.ts`, `fs` does not
(shell.md «Shell file execution», `[ -e … ]`).

No program of the 2026-12-23 ecosystem run stopped on it. Trigger: a program that stats
`execPath` before starting it (`which`, `cross-spawn` on a `PATH` hit), or the next machine-files unit.

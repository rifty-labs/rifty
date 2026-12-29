---
area: runtime-js
status: draft
title: "What is left of mocha's own test suite: a syntax-detection flag, a watched run that crashed, the inspector"
created: 2026-12-29
why: `npm run test-node:integration` of mocha itself ends with failures that are not Node's; each is a gap a program can meet
sources: [docs/public/compat/process.md, docs/public/compat/shell.md]
---

## Context

mocha's repository, Chromium with COI, 2026-12-29: 369 passed and 25 failed (Node v24.16.0: 392 and 2).
Closed since: `child.exitCode` assigned by the program. With owners of their own: `module.register`
(`module-register-hooks-thread`, 6) and `--unhandled-rejections` (PR #2034, 4). Left:

- `node --no-experimental-detect-module` is refused, `NotImplementedError('node.option.…')`: without it a
  `.js` file of a package with no `type` is CommonJS whatever its syntax.
- `mocha --watch`: a run that crashed is not started again within the spec's time after an edit; the cause is not known.
- The place Node prints above a `SyntaxError` of a test file: two specs compare it.
- `--inspect`, `--inspect-brk`: no inspector in a tab (three specs).
- `mkfifo`, `ps` and `<(…)` in `sh`: no named pipe, process table or process substitution.

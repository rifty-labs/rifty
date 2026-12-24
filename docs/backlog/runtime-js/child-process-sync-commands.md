---
area: runtime-js
status: draft
title: "`spawnSync`, `execFileSync` and `execSync` run any command and return its output"
created: 2026-12-23
why: husky, create-next-app, create-expo, create-react-app, nx and next call git and npm synchronously; rifty refuses
sources: [docs/backlog/shell/reference/child-git-npm-evidence.md]
code: [packages/runtime-js/src/builtins/child_process-spawn-sync.ts, packages/runtime-js/src/ipc/handlers.ts, packages/workbench/src/glue/owner-sync-runtime-handlers.ts]
---

## Context

The synchronous forms run a Node program with inherited stdio and `execSync('node file')`, nothing
else (evidence §Starting a command). The asynchronous path already finds and runs every command the
tools use, `sh -c` lines included. `execSync` with `stdio: 'ignore'` returns the output where Node
returns `null`. Not measured: what one synchronous call costs in time.

`execSync` takes Node's `timeout` and ignores it without a word (`child_process-sync.ts` sends the child
only `cwd`, `env` and stdin; by reading, `maxBuffer` and `killSignal` are dropped the same way). Run 2026-12-24,
`execSync('node slow.cjs', { timeout: 400 })`, `slow.cjs` = `setTimeout(() => console.log('slow done'), 2500)`:

| host | result |
|---|---|
| Node v24.16.0, 3 of 3 | throws after the timeout: code `ETIMEDOUT`, signal `SIGTERM` |
| Workbench COI, main `cd5678e83`, 5 of 5 | returns `slow done` when the child ends |

A hung child blocks its caller for good. Cure: end the child at the timeout and throw `ETIMEDOUT` (owner PR #1226).
Not a refusal: a call that ends in time works today. Compat: process.md, `execSync` options row.

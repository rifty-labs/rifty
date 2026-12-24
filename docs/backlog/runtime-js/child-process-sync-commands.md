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

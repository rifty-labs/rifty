---
area: runtime-js
status: draft
title: Launching a process on a constructed ChildProcess instance is unsupported
created: 2026-12-17
why: nyc replaces the instance launch method to reach every child; a caller cannot start a constructed instance
sources: [docs/public/compat/process.md, tools/node-parity-runner/cases/child_process/unstarted-child.case.ts]
code: [packages/runtime-js/src/builtins/child_process-child.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Node 24.16.0 Linux prints `0` then `0 null` for

```sh
node -e "const c=new (require('child_process').ChildProcess)();c.on('close',console.log);console.log(c.spawn({file:process.execPath,args:[process.execPath,'-e','0']}))"
```

rifty throws `NotImplementedError('child_process.ChildProcess.spawn')` (compat process ❌).
Module-level spawn allocates the instance itself. Execa's early error path only constructs one.
Owner runtime-js. Trigger when a guest calls the instance method to start a process.

nyc 18.0.0 does not run for the same reason (measured 2026-12-27: `npx nyc mocha` exits 1 with
`Not implemented: process.binding.spawn_sync`). Its `process-on-spawn` 1.1.0 replaces
`ChildProcess.prototype.spawn` and `process.binding('spawn_sync').spawn` to add `NODE_OPTIONS`
to every child: module `spawn` and `spawnSync` must launch through these two replaceable
methods, with Node's option object (`file`, `args`, `envPairs`, `cwd`, `stdio`, …).

## Challenge

challenge: 2026-12-17 — finding capture

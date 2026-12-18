---
area: runtime-js
status: draft
title: Launching a process on a constructed ChildProcess instance is unsupported
created: 2026-12-17
why: A caller that registers listeners before starting a child cannot use the instance launch method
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

## Challenge

challenge: 2026-12-17 — finding capture

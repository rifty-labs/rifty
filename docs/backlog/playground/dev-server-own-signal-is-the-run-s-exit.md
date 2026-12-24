---
area: playground
status: draft
title: "`npm run dev` of the server the Workbench starts ends with sh's status when a signal ended the server"
created: 2026-12-24
why: "the direct start of a node-server project's `dev` bypasses sh, so `exited` is `{code: null, signal: 'SIGTERM'}` where npm and rifty's other scripts give 143"
sources: [ADR-0595]
code: [packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/workers/dev-server-controller.ts]
---

## Context

A server that calls `process.kill(process.pid, 'SIGTERM')` after `listen`, 2026-12-24 (PR #1496 review):

| Run | Exit |
|---|---|
| npm 11.21.3, `spawn('npm', ['run', 'dev'])` | `143 null` |
| rifty, the same program as script `other` | `{code: 143, signal: null}` |
| rifty, `npm run dev` | `{code: null, signal: 'SIGTERM'}`; `jobs` says `Terminated`, not `Exit 143` |

`$?` is 143 in all of them. Ctrl+C and `close()` keep their signal.

---
area: npm-client
status: draft
title: "COI: a program that writes a file while an install runs goes on, as on Node"
created: 2026-12-24
why: every project write of a program waits in the package queue behind a running install, and the wait is a sync call, so the program's timers, output and signals stand still with it
user_story: As a developer whose scaffolder installs in the background and writes files meanwhile, I want its spinner, its other work and its cancel to go on, but today it stops until the install ends
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/workers/workbench-owner-child-vfs.ts, packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/package-acquisition-authority.ts]
---

## Context

- `createPackageMutationExecutor`: every writer enters the package queue. On `main` a program met it only while
  the terminal installed; since programs install too, one meets it by its own install.
- Measured (Chromium, a registry that does not answer): `spawn('npm', ['install', …])`, then `writeFileSync`
  or `mkdirSync` 2.5 to 5 s later returns when the install gives up, about 40 s on. No write: no stall.
- A write right after a cancel waits the same 40 s: the npm process asks to stop through the program that stands
  still. Met by SIGTERM to a direct `spawn` without waiting for its end; and through a shell (`exec` with
  `timeout`, `killSignal` or `AbortSignal`, `spawn` with `shell: true`) also by a write in the callback or in
  `close`, which come in time. One turn of the event loop before the write (`setTimeout` 0) is enough. No wait
  after the end of a direct `spawn`, SIGTERM or SIGKILL, nor after `execFile` with `timeout`.
- A registry that answers: an install of 1.1 s, 46 writes beside it, the longest waited 36 ms.
- #1240 and #1441 change who owns a child: a stop that does not pass through the parent ends the case of a cancel.
  Measure it again after them.
- Without COI writes do not wait.

## Next

A write that touches no `package.json`, lock or `node_modules` of the installing tree passes a running install, as
#1379 lets the writes of an install script through.

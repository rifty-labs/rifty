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
- A program that stops an install through `sh -c` and writes in the same turn waits too: the npm process asks to
  stop through the program that stands still. 1.5 s between the two, and all of `spawn`, `exec`, `shell: true`
  stop at once, SIGTERM and SIGKILL.
- `exec('npm install …', { timeout })` ends in time. A callback of it that writes a file at once meets the same wait.
- #1240 and #1441 change who owns a child: a stop that does not pass through the parent ends this second case.
  Measure it again after them.
- Without COI writes do not wait.

## Next

A write that touches no `package.json`, lock or `node_modules` of the installing tree passes a running install, as
#1379 lets the writes of an install script through.

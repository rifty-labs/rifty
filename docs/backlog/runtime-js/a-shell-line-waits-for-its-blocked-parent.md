---
area: runtime-js
status: draft
title: A child started through a shell does nothing while its parent is blocked
created: 2026-12-24
why: `exec()`, `shell: true` and `sh -c` run their line in the parent's own realm, so a parent that waits synchronously for what the line started waits in vain
user_story: As a dev whose test script does `exec('node server.js'); execSync('node client.js')`, I want the client to reach the server, but the server starts only once `execSync` has given up
sources: [docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process.ts]
---

## Context

#1441 review, 2026-12-24, COI, Chromium: a server is started, then its client runs in `execSync` and
waits up to 15 s for the server's file.

| Server started by | Node 24.16.0 | rifty |
|---|---|---|
| `spawn('node', …)` | answers | answers (ADR-0666) |
| `exec('node …')` | answers | silent |
| `spawn('node …', { shell: true })` | answers | silent |
| `spawn('sh', ['-c', 'node …'])` | answers | silent |

`cat > file` through a shell likewise: Node writes it, rifty after the block. Not of ADR-0666: the line
is interpreted by the parent's realm (`spawnHostProgram`, ADR-0595). Every command
but `node` and a shell file (`sh run.sh`, a Worker: ADR-0618) takes that route: `touch`, `cp` and `git init`
did nothing while their parent blocked for 5 s. An installed `npm` is a `node` child.

Only a line not yet begun waits. Measured at `6516f794a` (#1496, with #1451), 2026-12-24, load 58–74, one run each:
the client in `execSync` against a server through `exec`, `shell: true` and `shell: true` with `cd . && node …`:

| The parent blocks | `spawn('node')` | the three through a shell | Node, all four |
|---|---|---|---|
| in the call after the start | answers | silent | answers |
| once the server has printed that it is up | answers | answers | answers |

Who does so. 129 npm packages that start servers or scripts (`start-server-and-test`, `jest-dev-server`,
`@lhci/cli`, `testcafe`, `nodemon`, …) scanned for a server through a shell near a blocking call: none; the
server starters among them, read, wait for readiness asynchronously. Public scripts found with GitHub's code search: two, and both await
`wait-on` first, the second row (`Ismaestro/angular-example-app` `scripts/e2e.mjs:12,22`,
`gianniballerini/font-converter` `tasks/start_app.mjs:6,20`).

## Direction

Waits for a real program that blocks before its server is up; none is known. The price at `6516f794a`, load 58–88,
median ms to `'close'`, two runs of 12 rounds:

| | |
|---|---|
| `node p.cjs` directly / through `sh -c` | 926, 1070 / 886, 1055 |
| `sh -c 'echo x'`, in the parent's realm | 6, 10 |
| `sh file` with `echo x`, in a Worker of its own | 946, 1466 |

So a Worker a line costs every `exec` of a small command about a second here. A line that is one plain command
(no expansion, no redirect) started directly, as dash replaces itself with it, costs nothing more and
covers `exec('node server.js')`; not a pipeline or `cd x && node …`. That is the way when a program needs it.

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

## Direction

Open. Either the line gets a realm of its own, which every `exec` would pay for in start time, or a line
that is one plain command starts that program directly, as `sh` replaces itself with it. The second
covers `exec('node server.js')` and not a pipeline. Measure the first before choosing.

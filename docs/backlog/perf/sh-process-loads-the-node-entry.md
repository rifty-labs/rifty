---
area: perf
subsystem: workbench
status: draft
title: Each `sh` process loads the whole Node entry first, so a husky hook file takes 1.3–1.5 s more than its command
created: 2026-12-24
why: A hook file or a script that calls sh files pays a Node process start per file, though the script runs before any Node program
user_story: As a developer, I want a husky hook or a launcher to add little over the command in it, but today each `sh` file started costs about as much as starting Node
sources: [docs/backlog/perf/node-process-start-segments.md, docs/backlog/perf/kernel-worker-prewarm-pool.md, docs/adr/shell/0618-preflight-shell-files-before-execution.md]
code: [packages/workbench/src/workers/node-entry-main.ts, packages/workbench/src/workers/node-entry-sh.ts]
---

## Context

Measured 2026-12-24, Chromium, COI, 5 pairs, 1-min load about 8: a husky 9 `pre-commit` that runs
`npm test`, started as a file (`git commit` runs no hooks: `shell/git-hooks-do-not-run`), takes 2.8–3.1 s, the bare `npm test` 1.5 s. The hook starts two more `sh` Workers: the hook
file, and the `sh -e` husky's `h` starts for `.husky/pre-commit`. So 0.65–0.75 s per `sh`. Renderer
memory stays level at about 690 MB.

`node-entry-main.ts` imports the Node builtins, `node:net`, SQLite and the module loader before
`runShProcess` reads the script. `node-process-start-segments` puts that bundle at 110–180 ms of a
start; the larger part, the kernel bundle (300–400 ms under load), is common to every process.

The shell itself is a further chunk (`shell.ts`, imported when the script starts): about 960 KB
minified, 101–167 ms to import in Node at a load near 100; the executor before it 120 KB, 8–17 ms.

Not measured: the segments of an `sh` start in the browser.

## Where the time could go away

- `sh` with an entry of its own that imports the Node part only when the script `exec`s node: at
  most the 110–180 ms per `sh`. The Node entry's preparation moves behind that import.
- The kernel bundle: `kernel-worker-prewarm-pool`, for all processes at once.

## Challenge

challenge: 2026-12-24 — not run (factual capture)

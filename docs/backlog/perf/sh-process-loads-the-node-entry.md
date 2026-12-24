---
area: perf
subsystem: workbench
status: draft
title: Each `sh` process loads the whole Node entry first, so a husky hook adds 1.3–1.5 s to a commit
created: 2026-12-24
why: A git hook or a script that calls sh files pays a Node process start per file, though the script runs before any Node program
user_story: As a developer with husky, I want `git commit` to add little over the hook's own command, but today each `sh` file it starts costs about as much as starting Node
sources: [docs/backlog/perf/node-process-start-segments.md, docs/backlog/perf/kernel-worker-prewarm-pool.md, docs/adr/shell/0618-preflight-shell-files-before-execution.md]
code: [packages/workbench/src/workers/node-entry-main.ts, packages/workbench/src/workers/node-entry-sh.ts]
---

## Context

Measured 2026-12-24, Chromium, COI, 5 pairs, 1-min load about 8: a husky 9 `pre-commit` that runs
`npm test` takes 2.8–3.1 s, the bare `npm test` 1.5 s. The hook starts two more `sh` Workers: the hook
file, and the `sh -e` husky's `h` starts for `.husky/pre-commit`. So 0.65–0.75 s per `sh`. Renderer
memory stays level at about 690 MB.

`node-entry-main.ts` imports the Node builtins, `node:net`, SQLite and the module loader before
`runShProcess` reads the script. `node-process-start-segments` puts that bundle at 110–180 ms of a
start; the larger part, the kernel bundle (300–400 ms under load), is common to every process.

Not measured: the segments of an `sh` start itself.

## Where the time could go away

- `sh` with an entry of its own that imports the Node part only when the script `exec`s node: at
  most the 110–180 ms per `sh`. The Node entry's preparation moves behind that import.
- The kernel bundle: `kernel-worker-prewarm-pool`, for all processes at once.

## Challenge

challenge: 2026-12-24 — not run (factual capture)

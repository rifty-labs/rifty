---
area: perf
status: draft
title: A worker of `next build` takes 7–15 times as long to start as in Node, and four at once wait for one another
created: 2026-12-26
why: "`next build` starts its workers several times over; four at once are ready after 1.2 s, in Node after 0.08 s, and the whole build is 18.4 s against 5.6 s"
user_story: As a developer running `next build` in the terminal, I want its static checks and page workers to start as fast as in Node, but today each loads its 247 modules in half a second and they do it one through another
sources: ["production build of the playground, COI, Chromium 148, Next 16.5.3 (webpack), Node 24.16.0 beside it, medians, 2026-12-26", docs/backlog/perf/node-process-start-segments.md, docs/backlog/perf/next-dev-edit-synchronous-file-waits.md]
code: [packages/kernel/src/ipc/sab-ring.ts, packages/runtime-js/src/module-loader]
---

## Context

| | rifty | Node |
|---|---|---|
| start of an empty process | 180 ms | 17 ms |
| loading the 247 modules of `next/dist/build/worker` | 450 ms | 78 ms |
| four such workers at once, until the last is ready | 1222 ms | 83 ms |
| `static-check` phase of `next build` | 1345 ms | 182 ms |
| webpack compilation | 12.5 s | 3.8 s |
| `next build` | 18.4 s | 5.6 s |

Profile of one worker's 390 ms of loading: 129 ms synchronous `stat` waits for the kernel, about 90 ms parsing, the rest spread.

Four at once are 2.7 times one: their `stat`s wait for one kernel thread.

## Question

Can resolution answer its `stat`s without the kernel (the shared file index a process already maps), and what is left of
the four-at-once cost then? The synchronous `stat` path is under change in #1704: measure again after it.

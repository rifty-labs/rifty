---
area: perf
subsystem: kernel
status: draft
title: Every process and thread loads and evaluates the whole kernel Worker graph, 1.43 MB, whatever it uses
created: 2026-12-24
why: What an empty program does not use (acorn, the fetch classes, web streams, perf_hooks, net) still loads and evaluates before its first line; with the graph's compiled code cached, about 50 ms of a start are left there, the most this can save
user_story: As a dev whose build starts many small Node children, I want a child to load only what it uses, but today each one evaluates the parser, fetch and stream classes first
sources: [docs/backlog/perf/node-process-start-segments.md, docs/backlog/perf/lazy-builtin-registration-at-boot.md, docs/backlog/runtime-js/fetch-classes-install-out-of-kernel-host.md, docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md]
code: [tools/publishing/workbench-kernel-asset.ts, packages/workbench/src/workers/kernel-worker-entry.ts]
---

## Context

Finding, 2026-12-24, playground production build, Chromium 148 (branch `t3/first-use-files`: readline and deep equality already out), minified bytes in the kernel Worker's
static graph (19 files, 1.43 MB, 469 KB gzip): acorn 120.6 KB, undici fetch classes 106.2, Node streams
97.1, web streams 77.0, perf_hooks 32.1, events 22.1, process manager 20.9, url legacy 18.8, node errors
18.0; net, http and ws together about 80.

Ceiling: with the graph behind `import()` (`workbench-kernel-start.ts`) loading takes 38 ms and
evaluation 12 (medians, 16 process starts, load average 40–50). About 50 ms is all of it; what each part
takes was not measured.

## Challenge

challenge: 2026-12-24 — not run (factual capture)

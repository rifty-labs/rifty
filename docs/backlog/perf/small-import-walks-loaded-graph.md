---
area: perf
subsystem: runtime-js
status: draft
title: An import() of a small module walks the whole loaded graph it leads to
created: 2026-12-28
why: Each import() or require() of a new ES module that leads to a loaded big package takes tens of milliseconds, all of it walks over modules that have already run; one that leads nowhere takes 0.1-0.2 ms
code: [packages/runtime-js/src/module-loader/esm-job.ts, packages/runtime-js/src/module-loader/esm-job-evaluation.ts]
---

## Context

`import { Add } from '@mui/icons-material'` (7.3.11) loads 11 006 modules. Then 100 small modules, each imported once and each leading to that graph through one file; the loader in Node 24.16.0 over a memory store, 2026-12-28, load average 15-40, a mean per call:

| | `import()` | `require()` |
|---|---|---|
| `1c48d52930` | 490 ms | 390 ms |
| the same with the names linked once (`linked-exports.ts`) | 35-65 ms | 18-28 ms |
| a small module that leads nowhere | 0.1-0.2 ms | not measured |

With the names linked once the link takes under 1 ms of it. CPU profile of the quietest run, inclusive times, the first load left out:

| | `import()`, 5.1 s | `require()`, 1.8 s |
|---|---|---|
| `gatherClosure` | 1.8 s | |
| `instantiateAsyncGraph` / `instantiateSyncGraph`, nearly all in `collectLinkedJobs` | 1.5 s | 0.9 s |
| `firstPreparationFailure` | 1.4 s | |
| `graphHasTopLevelAwait` | | 0.8 s |

Each visits every module below the new one, on every call.

## Question

Which of these walks can stop at a module that is `loaded`, and is a real program slowed by them? Lazy routes of an application that uses such a package are the candidate; not measured in the browser. Three things a stop has to keep: a dependency dropped by `loader.invalidate` under a loaded importer is loaded again by `import()`; an importer whose cycle or dependency failed gives its error; `require()` of a graph with top-level `await` refuses.

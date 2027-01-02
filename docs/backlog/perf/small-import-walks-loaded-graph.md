---
area: perf
subsystem: runtime-js
status: draft
title: An import() of a small module walks the whole loaded graph it leads to
created: 2026-12-28
why: Each import() or require() of a new ES module that leads to a loaded big package takes tens of milliseconds, nearly all of it walks over modules that have already run; an import() that leads nowhere takes 0.1-0.2 ms
code: [packages/runtime-js/src/module-loader/esm-job.ts, packages/runtime-js/src/module-loader/esm-job-evaluation.ts, packages/runtime-js/src/module-loader/esm-job-linker.ts]
---

## Context

`import { Add } from '@mui/icons-material'` (7.3.11) loads 11 006 modules. Then 100 small modules, each imported once and each leading to that graph through one file; the loader in Node 24.16.0 over a memory store, 2026-12-28, load average 15-40, a mean per call (the `1c48d52930` row: 5 modules):

| | `import()` | `require()` |
|---|---|---|
| `1c48d52930` | 490 ms | 390 ms |
| the same with the names linked once (`linked-exports.ts`) | 35-65 ms | 18-28 ms |
| a small module that leads nowhere | 0.1-0.2 ms | not measured |

With the names linked once the link takes under 1 ms of it. CPU profile of the quietest run, inclusive times, the first load left out; the `import()` column is all ~140 `import()`s of the script, `require()` 100:

| | `import()`, 5.1 s | `require()`, 1.8 s |
|---|---|---|
| `gatherClosure` | 1.8 s | |
| `instantiateAsyncGraph` / `instantiateSyncGraph`, nearly all in `collectLinkedJobs` | 1.5 s | 0.9 s |
| `firstPreparationFailure` | 1.4 s | |
| `graphHasTopLevelAwait` | | 0.8 s |

Each visits every ES module below the new one, on every call (`graphHasTopLevelAwait` stops at the first top-level `await`).

Another cost of the link, first load only: a barrel whose every leaf has `export *` of the barrel back takes 0.18 / 0.69 / 3.05 s for 250 / 500 / 1 000 leaves (review, 2026-12-28), four times for twice the leaves. No package seen does it.

## Status note (2027-01-02)

The four loaded-subgraph walks (`gatherClosure`, `firstPreparationFailure`, `instantiateSyncGraph`/`instantiateAsyncGraph`, and `graphHasTopLevelAwait`) now stop at already-ready loaded ESM subgraphs (reset on ESM invalidation). Remaining open here:
- Any rolled-back ESM job (e.g. a refused `require()` throwing `ERR_REQUIRE_ASYNC_MODULE` before falling back to `import()`, or a preparation/link failure) drops its record via `registry.invalidate(id)`, resetting the ESM graph caches so the immediate next `import()` re-walks once to repopulate them.
- The synthetic first-load cyclic `export *` barrel quadratic cost above (250 / 500 / 1 000 leaves).

## Question

Are either the rollback cache-reset (`require()` → `ERR_REQUIRE_ASYNC_MODULE` → `import()` fallback) or the synthetic first-load cyclic `export *` barrel edge case worth addressing?

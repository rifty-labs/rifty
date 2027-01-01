---
area: distribution
status: draft
title: A template decode out of heap can end the whole process
created: 2026-12-25
why: A decode thread out of heap usually rejects `ERR_WORKER_OUT_OF_MEMORY`, but V8's fatal OOM in it ends the consumer's process and every sandbox in it; one 40 MiB module at a 20 MiB limit does so every run. Today the README and compat declare it (⚠️).
user_story: As a Node service registering a template too big for its heap, I want `registerTemplate` to reject `ERR_WORKER_OUT_OF_MEMORY` and my process to go on, but today the process can die with `FATAL ERROR: Reached heap limit`.
sources: [packages/isolate-host/README.md, docs/public/compat/isolate-host.md, docs/adr/distribution/0572-run-a-sandbox-over-an-immutable-template-layer-kept-out-of-the-sandbox-s-state.md, PR-1545, issue-1528]
code: [packages/isolate-host/src/template.ts, packages/isolate-host/tests/template-decode-thread.test.ts]
---

## Context

The user chose (audit I02, relayed by the coordinator): narrow the promise, keep the mechanism. The README §Sandbox template Intake, compat `isolate-host.md` (⚠️) and ADR-0572 Corrections 2027-01-01 now say a decode out of heap usually rejects and can end the process. The row «declared ceiling» of `tests/template-decode-thread.test.ts` pins one 40 MiB module at `--max-old-space-size=20`: `SIGABRT`, `FATAL ERROR: Reached heap limit`. Its red says this module no longer ends the process, not that no decode can: measure the four libraries at 40 again before this item, the compat row and the README clause go.

`decodeOffThread` (`src/template.ts`) decodes in a `worker_threads` Worker with `execArgv: []` and no `resourceLimits`. The process's `--max-old-space-size` is the thread's old-generation limit; a Worker's `maxOldGenerationSizeMb` under that flag is overridden.

**Measured.** Node 24.16.0, linux-x64, runs one at a time: `node --max-old-space-size=L <script>`, over the built `dist`.
- The script registers the artifact, prints the identity or the error's `code`, then does the same with a one-file template (the modules' runs in part without it, or with it first).
- The four libraries: the artifact of the row «the decode thread out of heap», 23.7 MB, gzip level 1.
- «Row's shape»: a module of lines ``exports.f${k} = function (a) { return a + ${k} + 'x${k}'; };``. «Another shape»: ``exports.f0_${k} = function (a) { return a + ${k} * 0 + 'x${k}'; };``.
- 2026-12-25: Ryzen 9 9950X, WSL; quiet, or pinned to one core with a busy loop. 2026-12-31 and 2027-01-01: 8 cores, load 22–39 where recorded (counts, not times).

| case | limit L (MiB) | process ends (`SIGABRT`) / runs | else |
|---|---|---|---|
| four libraries, Worker as shipped | 8 | 0 / 40 (2026-12-25) | reject, mostly the small template too |
| | 9 | 1 / 100 (2026-12-25); 0 / 130 (2026-12-31, 20 of them under `--trace-gc`) | reject; the small template too in 2 of the 130 |
| | 12 | 1 / 140; 0 / 110 | reject |
| | 14, 16 | 0 / 30 each (2026-12-25) | reject |
| | 20 | 0 / 280; 0 / 110 | reject |
| | 24–36 | 0 / 40 each (2026-12-31) | reject |
| | 40 | quiet 5 / 110, pinned 0 / 40 (2026-12-25); 7 / 370 (2026-12-31, 110 of them under `--trace-gc`: 2) | reject |
| | 44, 48 | 0 / 70, 0 / 80 (2026-12-25); 44: 0 / 40 (2026-12-31) | reject (48: fits once in 80) |
| four libraries, `maxOldGenerationSizeMb` 20 or 40 (overridden) | 40 | 5 / 220 | reject |
| four libraries, no process flag, `maxOldGenerationSizeMb` 40 | the thread's own 40 | 2 / 110 | reject |
| four libraries, `maxYoungGenerationSizeMb` 16; 64 | 40 | 0 / 220; 0 / 110 | reject |
| four libraries, `maxYoungGenerationSizeMb` 16 | 9; 12, 20 | 1 / 110; 0 / 110 each | reject |
| one 40 MiB module, the row's shape | 20, 24, 40 | 13 / 13, 3 / 3, 8 / 8 | — |
| | 44; 48, 56, 64 | 0 / 8; 0 / 3 each | reject |
| row's shape, a module over the limit: 24 MiB; 62 MiB | 20; 60 | 3 / 3 each | — |
| a module under the limit: 10, 16; 30; 60; 90 MiB (row's shape), 10, 16; 30 MiB (``var a${k}=[${k},${k}+1,{b:${k}}];``) | 20; 32; 64; 100, 20; 40 | 0 / 3 each | reject |
| one 40 MiB module, another shape | 24, 40; 64 | 7 / 7, 12 / 12; 0 / 7 | reject at 64 |
| the same, `maxYoungGenerationSizeMb` 16 | 24, 40; 64 | 5 / 5 each; 0 / 5 | reject at 64 |

The boundary of the 40 MiB module (40 ends, 44 rejects) is a reading of this V8, not a promised bound. Stderr of an end at 40: `Reached heap limit`, the last GCs of the four libraries' at 90–102 MB before collection (the young generation in it); under `--trace-gc` the fatal isolate is the decode thread's (the four libraries at 40, the 40 MiB module at 20 and 40). In the 40 MiB module's trace the thread's heap goes from about 6 to 53–56 MB between two GCs. The growth is in the loader's analysis, which compiles the whole text twice (`detectSyntax`, `assertCjsFunctionBody`); with the analysis skipped the module registers. Which allocation crosses is not established. Old-generation growth per source byte varies over 100× (0.03× for one real module, 4.85× for a synthetic one). Both ends at 9 MiB have another stack (`CALL_AND_RETRY_LAST`); whose isolate is not established. The stderr of the one at 12 was not kept.

**Read in the source, Node 24.16.0.** At the end of a GC that leaves the old generation over its limit, V8 calls `Worker::NearHeapLimit` (`src/node_worker.cc` 274–295: the limit + 16 MiB, the thread asked to stop with `ERR_WORKER_OUT_OF_MEMORY`) and checks again at once. Still over is `FatalProcessOutOfMemory("Reached heap limit")` (`deps/v8/src/heap/heap.cc` 1758–1765), and that ends every thread of the process. So it is the size of the step between two GCs that decides, not how fast the thread stops.

Not taken: `maxYoungGenerationSizeMb` 16. No end of the four libraries was seen with it at 40, one was at 9, and the 40 MiB module ends the process as before. Registration wall, medians: the four libraries +7 %, the 12 000-level chain +6 % (10 runs a side), two artifacts at once +33 % (6 and 5 runs); CPU +16 %, +6 %, +38 % (load1 8.5–26).

The row «the decode thread out of heap» stays at 20 MiB. A red there with `SIGABRT` / `FATAL ERROR: … heap` is presumed to be this end, not the diff: 0 in 390 runs at 20, about 0.8 % per run at most at 95 %. It takes the route in `docs/process/rules/flake-incidents.md`: its flake-sentry incident, linked here.

## Question

The user decides: does the decode move to a process of its own, whose OOM cannot end the consumer's? It is needed if templates come from untrusted tenants at a small heap. Today the README calls the artifact the consumer's CI's output, trusted input.

ADR-0572 rejected the pool's worker process for this decode, citing pipe cost (88 MB of pack for the four libraries) and races with guest runs.

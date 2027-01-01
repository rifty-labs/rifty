---
area: distribution
status: draft
title: A template decode out of heap can end the whole process; a decode in a process of its own would keep it
created: 2026-12-25
why: A decode thread out of heap usually rejects `ERR_WORKER_OUT_OF_MEMORY`, but V8's fatal OOM in it ends the consumer's process and every sandbox in it; a module not smaller than the heap limit does so every time. Today the README and compat declare it (⚠️).
user_story: As a Node service registering a template too big for its heap, I want `registerTemplate` to reject `ERR_WORKER_OUT_OF_MEMORY` and my process to go on, but today the process can die with `FATAL ERROR: Reached heap limit`.
sources: [packages/isolate-host/README.md, docs/public/compat/isolate-host.md, docs/adr/distribution/0572-run-a-sandbox-over-an-immutable-template-layer-kept-out-of-the-sandbox-s-state.md, PR-1545, issue-1528]
code: [packages/isolate-host/src/template.ts, packages/isolate-host/tests/template-decode-thread.test.ts]
---

## Context

The user chose (audit I02, relayed by the coordinator): narrow the promise, keep the mechanism. The README §Sandbox template Intake, compat `isolate-host.md` (⚠️) and ADR-0572 Corrections 2027-01-01 now say a decode out of heap usually rejects and can end the process. The row «declared ceiling» of `tests/template-decode-thread.test.ts` pins one 40 MiB module at `--max-old-space-size=20`: `SIGABRT`, `FATAL ERROR: Reached heap limit`. It reds once the ceiling is gone; then this item, the compat row and the README clause go.

`decodeOffThread` (`src/template.ts`) decodes in a `worker_threads` Worker with `execArgv: []` and no `resourceLimits`. The process's `--max-old-space-size` is the thread's old-generation limit; a Worker's `maxOldGenerationSizeMb` under that flag is overridden.

**Measured.** Node 24.16.0, linux-x64, runs one at a time. 2026-12-25: Ryzen 9 9950X, WSL. 2026-12-31 and 2027-01-01: 8 cores, load 25–39 (counts, not times). The four libraries' artifact is 23.7 MB; the consumer is the body of the row «the decode thread out of heap».

| case | limit L (MiB) | process ends (`SIGABRT`) / runs | else |
|---|---|---|---|
| four libraries, Worker as shipped | 9 | 1 / 100 (2026-12-25); 0 / 130 (2026-12-31) | reject |
| | 12 | 1 / 140; 0 / 110 | reject |
| | 20 | 0 / 280; 0 / 110 | reject |
| | 24–36, 44 | 0 / 40 each (2026-12-31) | reject |
| | 40 | 5 / 150 (2026-12-25); 7 / 370 (2026-12-31) | reject |
| four libraries, `maxOldGenerationSizeMb` 20 or 40 (overridden) | 40 | 5 / 220 | reject |
| four libraries, `maxYoungGenerationSizeMb` 16 or 64 | 40 | 0 / 330 | reject |
| one 40 MiB module (the row's shape) | 20, 24, 40 | 10 / 10, 3 / 3, 5 / 5 | — |
| | 44, 48, 56, 64 | 0 / 5, 0 / 3 each | reject |
| one 40 MiB module (another shape) | 24, 40; 64 | 7 / 7, 12 / 12; 0 / 7 | reject at 64 |
| the same, `maxYoungGenerationSizeMb` 16 | 24, 40; 64 | 5 / 5 each; 0 / 5 | reject at 64 |

The 40 MiB module's boundary (40 ends, 44 rejects) is a reading of this V8, not a promised bound. Stderr of an end at 40: `Reached heap limit`; under `--trace-gc` the fatal isolate is the decode thread. For the other-shape 40 MiB module (young 16, traced) the thread's old generation steps 7.4 → 56.0 MB in one step. The growth is in the loader analysis's two compiles of the module text (`detectSyntax`, `assertCjsFunctionBody`), each one V8 call over the whole text. Which allocation crosses is not established. Heap per source byte varies over 100× (0.03× for one real module, 4.85× for the synthetic one), so no size check before the decode separates them. At 9 MiB the one end has another stack (`CALL_AND_RETRY_LAST`, 41 ms in); whose isolate is not established.

**Reading, not proven by a probe** (Node 24.16.0 source): `Worker::NearHeapLimit` (`src/node_worker.cc`) raises the thread's limit by a fixed 16 MiB (`kExtraHeapAllowance`) and asks it to stop with `ERR_WORKER_OUT_OF_MEMORY`. An allocation past the raised limit before the stop lands is V8's fatal OOM, and that ends every thread of the process.

Not taken: `maxYoungGenerationSizeMb` 16. It removed the four libraries' ends at 40 but not the 40 MiB module's. It costs registration wall +8–31 % and CPU +8–38 % (paired, ten rounds, load1 8.5–26).

The row «the decode thread out of heap» stays at 20 MiB. A red there with `SIGABRT` / `FATAL ERROR: … heap` is presumed to be this end, not the diff: 0 in 390 runs at 20, about 0.8 % per run at most at 95 %. It takes the route in `docs/process/rules/flake-incidents.md`: its flake-sentry incident, linked here.

## Question

Does the decode move to a process of its own, whose OOM cannot end the consumer's? It is needed if templates come from untrusted tenants at a small heap. Today the README calls the artifact the consumer's CI's output, trusted input.

ADR-0572 rejected the pool's worker process for this decode, citing pipe cost (88 MB of pack for the four libraries) and races with guest runs.

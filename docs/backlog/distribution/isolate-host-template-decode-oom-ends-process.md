---
area: distribution
status: draft
title: A template decode out of heap can end the whole process
created: 2026-12-25
why: A decode thread out of heap usually rejects `ERR_WORKER_OUT_OF_MEMORY`, but V8's fatal OOM in it ends the consumer's process and every sandbox in it; one 40 MiB module of small functions at a 20 MiB limit does so (a row pins it). Today the README and compat declare it (⚠️).
user_story: As a Node service registering a template too big for its heap, I want `registerTemplate` to reject `ERR_WORKER_OUT_OF_MEMORY` and my process to go on, but today the process can die with `FATAL ERROR: Reached heap limit`.
sources: [packages/isolate-host/README.md, docs/public/compat/isolate-host.md, docs/adr/distribution/0572-run-a-sandbox-over-an-immutable-template-layer-kept-out-of-the-sandbox-s-state.md, PR-1545, issue-1528]
code: [packages/isolate-host/src/template.ts, packages/isolate-host/tests/template-decode-thread.test.ts]
---

## Context

The user chose (audit I02, relayed by the coordinator): narrow the promise, keep the mechanism. The README §Sandbox template Intake, compat `isolate-host.md` (⚠️) and ADR-0572 Corrections 2027-01-01, audit I02 (the cause, by reading the source) say a decode out of heap usually rejects and can end the process.

`decodeOffThread` (`src/template.ts`) decodes in a `worker_threads` Worker with `execArgv: []`, an empty `NODE_OPTIONS` and no `resourceLimits`.

**Measured**, Node 24.16.0, linux-x64, one run at a time. An end = `SIGABRT` with `FATAL ERROR: … JavaScript heap out of memory` (stderr not kept for the one at 12 and one of the 5 at 40); every other run rejected `ERR_WORKER_OUT_OF_MEMORY` unless the table says it registered. Taken by the rows of `packages/isolate-host/tests/template-decode-thread.test.ts` or by a script making the same calls; to repeat: `pnpm exec vitest run <file> -t '<row>'`, its `--max-old-space-size` (L) changed by hand.

| case, how to repeat | L (MiB) | ends / runs |
|---|---|---|
| one 40 MiB module of small functions: row «declared ceiling» | 20; 24; 40 | 43 / 43 (30 on the CI runner); 3 / 3; 8 / 8 |
| | 44; 48, 56, 64 | 0 / 8; 0 / 3 each |
| the same, its `40 * 2 ** 20` changed to 24; 62 MiB | 20; 60 | 3 / 3 each |
| the same, 10, 16; 30; 60; 90 MiB | 20; 32; 64; 100 | 0 / 3 each |
| the same, 40 MiB of comment lines; of 4 000-character string exports | 20 | 0 / 3 each, registered |
| four libraries: the body of row «the decode thread out of heap» | 20 | 0 / 390 |
| | 40 | 5 / 150 (2026-12-25), 7 / 370 (2026-12-31, 110 of them with `--trace-gc --expose-gc`) |
| | 9; 12 | 1 / 230; 1 / 250 |
| four libraries, `resourceLimits: { maxYoungGenerationSizeMb: 16 }` added to the Worker | 9; 40 | 1 / 110; 0 / 220 |
| one 40 MiB module of lines ``exports.f0_${k} = function (a) { return a + ${k} * 0 + 'x${k}'; };``, the same option | 24; 40 | 5 / 5 each |
| four libraries, no flag, `resourceLimits: { maxOldGenerationSizeMb: 40 }` | — | 2 / 110 |

With the loader's analysis skipped (`packEntries`, `src/template-decode.ts`) the 40 MiB module registers at 20; so do 40 MiB of comments with it: size alone does not decide. Which allocation crosses the limit is not established. The ends at 9 are `CALL_AND_RETRY_LAST`, those kept at 20 and 40 `Reached heap limit`; whose isolate ends at 9 is not established.

The row «declared ceiling» red = this module no longer ends the process, not that no decode can: measure the four libraries at 40 again before this item, the compat row and the README clause go.

The row «the decode thread out of heap» red with `FATAL ERROR: … JavaScript heap out of memory` in its log is presumed to be this end, not the diff. It takes the route in `docs/process/rules/flake-incidents.md`: its flake-sentry incident, linked here.

## Question

The user decides: does the decode move to a process of its own, whose OOM cannot end the consumer's? It is needed if templates come from untrusted tenants at a small heap. Today the README calls the artifact the consumer's CI's output, trusted input.

ADR-0572 rejected the pool's worker process for this decode, citing pipe cost (88 MB of pack for the four libraries) and races with guest runs.

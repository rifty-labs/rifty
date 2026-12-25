---
area: distribution
status: draft
title: A template decode out of heap can end the whole process, though the README says the process lives on
created: 2026-12-25
why: The README and ADR-0572 promise that a decode thread out of heap rejects and the consumer's process lives on. In Node the process sometimes aborts instead (rc 134).
user_story: As a Node service registering a template too big for its heap, I want `registerTemplate` to reject `ERR_WORKER_OUT_OF_MEMORY` and my process to go on, but today the process sometimes dies with `FATAL ERROR: … JavaScript heap out of memory`.
sources: [packages/isolate-host/README.md, docs/adr/distribution/0572-run-a-sandbox-over-an-immutable-template-layer-kept-out-of-the-sandbox-s-state.md, PR-1545, issue-1528]
code: [packages/isolate-host/src/template.ts, packages/isolate-host/tests/template-decode-thread.test.ts]
---

## Context

The promise, in two places on `main` `0986082ec1`:
- `packages/isolate-host/README.md` §Sandbox template, Intake: «A decode out of heap rejects `ERR_WORKER_OUT_OF_MEMORY`, your process lives on.»
- ADR-0572 Corrections 2026-12-24, Faults: «the thread out of heap rejects `ERR_WORKER_OUT_OF_MEMORY` and the process lives on (on the loop it was a fatal OOM of the process)».

`decodeOffThread` (`src/template.ts`) decodes in a `worker_threads` Worker with `execArgv: []` and no `resourceLimits`. V8's `--max-old-space-size` is process-wide, so the thread gets the consumer's old-generation limit.

**The probes.** Run while reviewing PR #1545 with the consumer body of the row "the decode thread out of heap" (`tests/template-decode-thread.test.ts`):
- Command: `node --max-old-space-size=L probe.mjs <dist> <four-library tgz, 23.7 MB> <one-file template>`.
- Setup: Node 24.16.0, Ryzen 9 9950X, WSL, 2026-12-25.
- Two modes. Quiet: nothing else pinned. Load: the consumer and a busy-loop process pinned to one core with `taskset`.
- Outcomes above 8 MiB:
  1. `ERR_WORKER_OUT_OF_MEMORY`, then the small template registers;
  2. the four libraries fit;
  3. the process aborts, rc 134.
- At 8 the small template also gets `ERR_WORKER_OUT_OF_MEMORY` (quiet 20/20, load 17/20).
- Stderr was kept for 5 of the 7 aborts.

| limit L (MiB) | process aborts (rc 134) | stderr |
|---|---|---|
| 9 | quiet 1 / 50, load 0 / 50 | `CALL_AND_RETRY_LAST`, 41 ms in; the native stack (unsymbolized) ends in two libc frames |
| 12 | quiet 0 / 70, load 1 / 70 | not kept |
| 14, 16 | load 0 / 30 each | — |
| 20 | quiet 0 / 130 (10 of them under `--trace-gc`), load 0 / 150 | — |
| 40 | quiet 5 / 110, load 0 / 40 | 4 kept: `Reached heap limit`; the last GCs show 90–102 MB before collection, over L + 16 |
| 44, 48 | 0 / 70, 0 / 80 | — |

`--trace-gc` (a logging flag), 10 quiet runs per limit, shows the decode thread's isolate heap before a GC peaking at:
- 20.2 MB at L 16;
- 23.8–32.9 MB at L 20;
- 35.4–36.5 MB at L 24.

**Reading, not proven by a probe.** These are Node 24.16.0 internals read from source:
- Node's `Worker::NearHeapLimit` (`src/node_worker.cc`) raises the thread's limit by a fixed `kExtraHeapAllowance` of 16 MiB and asks the thread to stop with `ERR_WORKER_OUT_OF_MEMORY`.
- If the thread allocates past the raised limit before the stop takes effect, V8 reports a fatal OOM, and that ends every thread of the process.
- At 9 the thread may run out during its own start, before that grace applies. The abort at 9 ends in libc frames, consistent with a thread's start; unsymbolized, so not proven.

What the probes do not settle:
- whether every abort is the thread's: 2 of 7 lost their stderr;
- why the 40 MiB runs grew past L + 16;
- whether the overshoot depends on the decode phase the limit lands in rather than on the limit's size. Only 3 limits were traced, 10 runs each.

**Until this is decided.** PR #1545 sets the row "the decode thread out of heap" to 20 MiB; `main` `0986082ec1` still has 48. At 20 a red with `exitCode: 134` (stderr `FATAL ERROR: … JavaScript heap out of memory`) is presumed to be this abort, not the diff. Observed at 20: 0 aborts in 280 runs, about 1.1 % per run at most at 95 %. Such a red takes the route in `docs/process/rules/flake-incidents.md`, like any red the diff does not explain: its flake-sentry incident, here linked to this item.

## Question

The user decides; the README and ADR text stay unchanged until then.

- (a) Narrow the promise to what Node keeps: a decode out of heap usually rejects `ERR_WORKER_OUT_OF_MEMORY`, but can end the process. This adds compat ⚠️ in `docs/public/compat/isolate-host.md`. Open for (a): what the blocking row then proves. Today its pass also needs the process to live on, which no limit has been shown to guarantee.
- (b) Keep the promise. The decode moves behind a boundary whose OOM cannot end the consumer, for example a child process, at the cost of sending the pack back (88 MB for the four libraries).
  - ADR-0572 rejected the pool's worker process for this decode, citing pipe cost and races with guest runs.
  - Whether a Worker `resourceLimits` changes the abort is not probed.

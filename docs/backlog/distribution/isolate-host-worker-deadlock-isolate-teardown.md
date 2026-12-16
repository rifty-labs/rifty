---
area: distribution
status: draft
title: Isolate host — isolated-vm lets a V8 background thread tear down a disposed isolate; the worker deadlocks
created: 2026-12-06
why: A deadlocked worker turns every call on it into `termination: 'timeout'`; the worker's flags remove the three V8 jobs captured doing it, not isolated-vm's ownership defect.
sources: [docs/public/compat/isolate-host.md, packages/isolate-guest/README.md, docs/adr/distribution/0563-run-runcode-in-a-pool-of-long-lived-worker-processes-each-hosting-many-isolates.md, "issue #740", "issue #597"]
code: [packages/isolate-host/src/child/main.ts, packages/isolate-host/tests/teardown.test.ts, packages/isolate-host/tests/wasm-code-gc.test.ts, packages/isolate-guest/README.md]
---

## Context

Node v24.16.0 (V8 13.6.233.17), isolated-vm 7.0.2 prebuild, linux-x64.

**Mechanism** (isolated-vm `src/isolate/holder.cc`, read; unchanged in 7.0.3): `IsolateTaskRunner::PostTaskImpl`
locks its weak `IsolateEnvironment` into a `shared_ptr` for the length of the call. The isolate disposed meanwhile →
the posting V8 thread is the last owner and runs `~IsolateEnvironment` → `Isolate::Dispose`, which waits for the job
that thread is in, or takes a lock it holds. It keeps isolated-vm's static `isolate_allocator_mutex`, so the main
thread blocks in its next `new Isolate` or `dispose`. Upstream: laverdet/isolated-vm#595 (open; repro and patch by its
reporter, poster = concurrent Sparkplug).

**Captured** (all threads; in each the main thread waits in `pthread_mutex_lock` — `IsolateCtor`, or `IsolateHolder::Dispose` in one capture):

| V8 job on the posting thread | Where | Waits in | Off by |
|---|---|---|---|
| wasm code GC: `WasmEngine::TriggerGC` | pool worker, 2026-12-06 ×2 (#597) | `DeleteCompileJobsOnIsolate`, the engine's mutex it holds | `--no-wasm-code-gc` |
| async wasm compile: `AsyncCompileJob::DecodeModule` → `StartForegroundTask` | pool worker and bare isolated-vm, default flags, 2026-12-16 (#740) | `~AsyncCompileJob` → `CancelAndWait`, its own task | `--wasm-num-compilation-tasks=0` |
| concurrent Sparkplug: `IncrementalMarkingJob::ScheduleTask` | pool worker, only under #595's stress flags, 2026-12-16 | `~BaselineBatchCompiler` → `DefaultJobHandle::Cancel` | `--no-concurrent-sparkplug` |

Rates, async wasm row: soak of the exit-differential's wasm cells, 1 worker and 4 of 10 080 calls, the same on `main`
`339e55efb` and on PR #814's head. A guest that starts 256 invalid `WebAssembly.instantiate` in `'exit'`, 8 calls at
once: hangs near call 57; with the flags 0 of 3 400; valid modules (43 B ×64, 4 096 functions ×1; compile and
instantiate) 0 of 850 each. #595's stress flags: 4 of 2 400, with the flags 0 of 2 400.

**What the host sees**: every call on that worker ends `termination: 'timeout'` at its own `timeoutMs` (a rerun on a
solo worker rejects `ERR_ISOLATE_HOST_WORKER_LOST`); ~1 s after each settles the pool retires it (ADR-0563 §4).

**Ways compared** (medians of 18 paired blocks, ms; RSS in MiB):

| | hangs | CPU guest | GC guest | wasm guest | RSS | verdict |
|---|---|---:|---:|---:|---:|---|
| before | 4 of 340, stopped | 280.2 | 148.5 | 103.6 | 137.4 | — |
| the two flags more | 0 of 3 400 | 281.2 | 149.4 | 104.0 | 137.8 | shipped |
| `--single-threaded`, async wasm kept (without it the promise order is not Node's) | 0 of 3 400 | 335.8 | 262.7 | 107.3 | 181.9 | cost; background wasm tier-up stays |
| one more await before `dispose()` | 4 of 688 | 279.5 | 148.4 | 103.6 | 137.2 | hangs: no signal says V8's jobs are done |
| isolated-vm with #595's patch | 0 of 3 400 | 280.3 | 145.8 | 103.4 | 137.6 | the cure; needs an upstream release or our own prebuilds |

**Remaining defect** (declared ceiling): background jobs that allocate can post through
`Heap::StartIncrementalMarkingIfAllocationLimitIsReached` or `CollectionBarrier::AwaitCollectionBackground`: Maglev
and TurboFan by V8's source, neither captured. So can `WasmEngine::ClearWeakScriptHandle` (translated asm.js) and,
with code logging on, `WasmEngine::LogCode`. V8 tiers wasm up on a platform thread whatever the flags.

| Class | Authority | Drift-loud anchor | Kill condition |
|---|---|---|---|
| `upstream-edge` (isolated-vm 7.0.2 over Node v24.16.0) | the stacks above; bare isolated-vm hangs by `WebAssembly.instantiate(new Uint8Array(3))` ×32 and `dispose()` in a loop | `tests/teardown.test.ts`, `tests/wasm-code-gc.test.ts`: a control row reds if V8 stops starting the job, the worker row if a flag goes; isolated-vm pinned (`packages/isolate-host/package.json`) | an isolated-vm release whose posting never owns the isolate; then the three flags go |

## Question

- Wait for upstream, or publish our own isolated-vm prebuilds with the patch (the user's call, asked 2026-12-16;
  so is posting our stacks to #595).
- Carried over from `isolate-host-empty-exec-timed-out-once`: an unwound run's isolate is disposed before its exit
  frame is written, so a `dispose` that blocks loses that call's reply; «reply, then dispose, then the sample» would
  keep it, at the cost of a retire-vs-new-call ordering.
- The memory cost of `--no-wasm-code-gc` on one large real module: not measured.
- Other candidates for a lone `timeout`: a starved consumer (`isolate-host-starved-deadline-outcome`), memory pressure.

Owner: distribution (isolate host). Trigger: an isolated-vm release; a worker `timeout` captured with its threads
whose posting job is not in the table.

## Challenge

challenge: 2026-12-06 — none yet (factual capture)

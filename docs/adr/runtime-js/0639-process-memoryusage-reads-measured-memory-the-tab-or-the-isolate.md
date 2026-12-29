# ADR 0639: process.memoryUsage() reads measured memory: the tab or the isolate

Status: Accepted
Date: 2026-12-23

> TL;DR: `process.memoryUsage()` returns the whole tab's measured memory on a cross-origin isolated
> Chromium page, the isolate's own in the isolate host, and `NaN` where nothing measures it.

Supersedes ADR-0443 for `process.memoryUsage` and `memoryUsage.rss` (its §1, §4 and the rejected
`performance.memory` row); `fs.statfsSync` and the other named-loud members stand.

## Context

ADR-0443 made every call throw: no browser API gives a Worker its own memory. `/health` handlers,
winston's exception report, `next build`, `@sentry/node`, prom-client and vitest's `vmThreads` call it.
User decision 2026-12-23: return the approximate memory of the whole tab.

Measured on Chromium 148.0.7778.96, a Worker filling 100 MiB of heap, then 200 of `ArrayBuffer`, 150
of `SharedArrayBuffer`, 120 of wasm memory:

| Source | Result |
|---|---|
| `performance.memory` in a Worker | absent |
| `performance.memory` on the page | the page's own heap: unchanged by the Worker's 570 MiB |
| `measureUserAgentSpecificMemory()` on a cross-origin isolated page | 100.7, 300.7, 450.7, 570.7 MiB; 10–19 s each; buffers and wasm counted as `JavaScript` |
| the same in the headless shell (no site isolation) | `SecurityError` at once |
| `isolate.getHeapStatisticsSync()` called from the running isolate | immediate; heap, malloc and buffers apart |

## Decision

1. **Browser.** The page measures, one `SharedArrayBuffer` per page carries the result to every
   Worker, nested ones included (the page heap limit's route). A call reads the last result
   synchronously and asks for the next; the page waits in `Atomics.waitAsync`. No call, no
   measurement, no timer. A result under 10 s old is not measured again.
2. **Fields.** `rss` = all measured bytes; `heapUsed` = the `JavaScript` part, buffers and wasm
   included; `heapTotal` = `heapUsed` (the committed heap is not reported); `external` and
   `arrayBuffers` = `NaN` (not reported apart; `0` would deny buffers that exist).
3. **Before the first result** (10–20 s), **and always where an isolated page's browser refuses to
   measure** (no site isolation): the page's own heap, without the programs' Workers. The first corrects
   itself, the second never does; it is read again on demand, as a measurement is. Not a throw: a
   call that never throws in Node loses the program's own error handling (vitest 4's `vmThreads` and
   `vmForks` pools wait forever), and the first call has already given that number.
4. **No measurement: `NaN`** in every field and in `memoryUsage.rss()` (the user's decision, 2026-12-29; until then a
   `NotImplementedError` naming the reason). Not cross-origin isolated, or not Chromium: a program runs in a Worker, and no
   Worker has `performance.memory`; the page has it, but that heap never follows the program. A throw that Node never makes
   cost more than it told: Vitest 3 waited for ever (its pool's child asks for the numbers in each answer), `next build`
   ended. Nothing is printed: the numbers stand in the output of tools. Not `0`, not an estimate.
5. **Isolate host.** The run's isolate, read at the call through an optional bridge function:
   `rss` = physical heap + malloc + buffers, `external` = `arrayBuffers` = V8's external bytes.
   Never the worker process's RSS: other calls share it.

6. **`v8.getHeapStatistics()`** (2026-12-24): in a Worker `total_heap_size` and `used_heap_size` are the same
   `heapTotal` and `heapUsed`, by the user's agreement to approximate numbers under cross-origin isolation
   (`next build` makes both calls). Every field without a reading stays a named throw: the object is lazy
   per field, so a program meets a gap only on the field it reads. `external_memory` throws, not `NaN`.
   A call asks for a measurement as `memoryUsage()` does, also when only `heap_size_limit` is read.
   Without a measurement both are `NaN`, as §4 has it for `memoryUsage()`: decided by the manager, 2026-12-29, as it follows
   from the user's decision. It is the same reading, and `next build` makes both calls. `heap_size_limit` stays real.

## Consequences

- 2026-12-24: a Worker that computes without a pause for the whole measurement is missing from it: Chromium waits
  60 s for its GC, then answers without it (Chromium 148: an idle Worker holding 400 MiB reads 401 MiB
  after 14 s, a busy one 0 after 60 s). A later measurement corrects it.
  A process that asks and exits at once costs the same 60 s (Workbench: 59 s against 15 s).
- In a tab the numbers include rifty, the embedder's page and every other process of the project.
- A program shorter than one measurement sees only the page's heap, then nothing better.
- `heapUsed / heapTotal` is always 1 after a measurement. JSON shows `null` for the `NaN` fields; a
  formatter that refuses `NaN` (`pretty-bytes`) throws on them.
- Where the browser refuses, nothing in the result tells the page's heap from a measurement; compat says so.

- Without a measurement programs print `NaN MB` (`(rss / 1024 / 1024).toFixed(2)`: `NaN`), JSON has `null`, and every comparison
  with a limit is false: a guard at a memory limit never acts (`next dev` restarts its server at 80 % of the heap limit).

## Rejected

- `Atomics.wait` in the call until the page measured: blocks the program for 10–20 s.
- Measuring from page start, or on a timer: costs every tab for programs that never ask.
- The page's heap as the no-COI answer: 1 MiB beside a 570 MiB program, never corrected.
- A throw where nothing measures (§4 until 2026-12-29).

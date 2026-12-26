# ADR 0681: process.cpuUsage() sums a program's running time

Status: Accepted
Date: 2026-12-25

> TL;DR: no page reads a CPU clock, so `process.cpuUsage()` returns the time the program's thread
> spends running its code, less what it waits blocked. A difference of two readings follows Node's.

Supersedes ADR-0443 for `process.cpuUsage`; the other named-loud members stand.

## Context

prom-client's default metrics and `@opentelemetry/instrumentation-host-metrics` call it at load, the
second inside `@opentelemetry/auto-instrumentations-node/register`: a throw ended the program before its
first line. User decision: an approximate value. Both use differences.

Rifty already knows where the event loop enters a program (turns, `io/src/util/turn.ts`). The promise
jobs behind a turn run after it closed; a `user-blocking` task posted from it runs right behind them. A
promise the browser settles (`fetch`) opens no turn: its program goes on in a promise job.

Measured, Chromium 148 linux-x64, 15 passes on each tree (median, ms):

| Work | Before | Never asked | Asked |
|---|---|---|---|
| 100 000 `setImmediate` turns | 261 | 260 | 414 (1.5 µs a turn) |
| 50 000 `setImmediate` turns with a tick | 125 | 130 | 233 |
| 3 000 `statSync` in the main script | 41 | 42 | 43 |

1 000 `node:http` round trips, never asked, trees in turn, 64 passes each: 94 before, 95 after (the runs' own
medians 89–125 and 85–127).

An earlier cut that summed every turn from the start: 311 against 283 in its own run.

## Decision

1. `user` = the program's stretches: from a turn's start, or a `fetch`, body, `crypto.subtle`, `Blob` or
   `WebAssembly` promise's settling, to the end of the promise jobs behind it. `system` = the time a
   synchronous file call waits for its answer. Any other blocked wait (`execSync`, a read of stdin,
   SQLite's for a lock, an engine file's load) is in neither: Node's process sleeps there, or has no such load.
2. Counted from the first reading on. Before it, only the program's start: each `-r` and `--import`
   module, then the main script or `-e` text, with the promise jobs behind it. Never asked, a program pays one task
   at its start (two behind an entry that loads asynchronously), a turn one check.
3. Each process starts at zero, also where several run in one Worker (no-COI commands). A child in its
   parent's realm has the parent's sum: one thread runs both.
4. Arguments are checked as Node's, before the reading. A realm without `scheduler.postTask` (the
   isolate host, a page) has no turns: a named throw.

## Consequences

- One reading at the end of an asynchronous program misses what its callbacks did before it. Two
  readings do not.
- Elapsed time is not CPU time: on a loaded machine it is more than Node's. A program's own
  `Atomics.wait` counts as work. Its `worker_threads` do not count, but in the SDK's fallback that runs
  them in the program's thread; in Node they do.
- `runtime.eval` without COI shares its Worker with the project's commands: a command starts the sum over,
  an evaluation adds to it.
- A command without COI has its files in its own Worker: such a call waits for no answer and is `user`.
- A signal handler of a child in its parent's realm opens no stretch.
- A browser promise rifty does not wrap (a stream's of a program's own making; in the SDK's
  generic Worker also `WebAssembly`'s and `crypto.subtle`'s) opens no stretch: work
  right behind it counts from the next reading or turn.

## Rejected

| Option | Why |
|---|---|
| Sum every turn from the start | every program pays about 0.3 µs a turn for a number most never read, and it still misses promise jobs |
| Mark the end of the jobs from the start | 1.5 µs a turn for every program |
| Elapsed time since the start as the first value | an idle server would report hours of CPU |
| Zero for `system` | file work would show as `user` or vanish |

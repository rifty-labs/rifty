# ADR 0617: The kernel Worker URL brings the SharedArrayBuffer part

Status: Accepted
Date: 2026-12-17

> TL;DR: `setKernelWorkerUrl` and `configureNodeEntryWorker` install the code that uses the URL; a worker that calls neither ships none of it

## Context

`ProcessManager` serves both tiers, and imported the start of kernel Workers, their SAB ring,
stdio drain and sync RPC. So did `child_process` and `worker_threads`. A page without isolation can
run none of it, and its worker carried it all.

## Decision

1. One `ProcessManager`. Records, pids, signals, the kill tree, exit and stdio contracts, snapshots,
   in-realm children, federation and the RPC handler table stay in it, one path for both tiers:
   no-COI children use them over the Service Worker transport.
2. Starting a kernel Worker is behind `kernelWorker.processes` (`kernel-worker.ts`), filled by
   `setKernelWorkerUrl(url)`. No such Worker starts without that URL, so every realm that starts one
   already makes the call: no new API, no second list.
3. runtime-js the same: `configureNodeEntryWorker` / `setNodeEntryWorkerUrl` fill
   `groupHooks.kernelWorkers` (ADR-0616 §4) with the children and threads of `child_process` and
   `worker_threads`. The entries that register every builtin fill it too. `execSync` and `spawnSync`
   stay outside: they start no Worker, they ask the parent over the sync API it published.
4. A realm that starts a child or thread in a kernel Worker, or answers one, and whose entry did not
   bring the part throws an error that names the call to make. It never falls to the same-realm path.
5. `@riftydev/kernel` no longer installs the Worker bootstrap when a Worker loads it: that line held
   the bootstrap, the ring and the sync client in every bundle. `@riftydev/kernel/worker-entry`
   installs it, as ADR-0039 says and every kernel worker of the repo does. A dedicated Worker that
   loaded the published `@riftydev/kernel` and gets the kernel's `init` without it throws, and its
   process ends with status 1 and that import named.
6. `dist/assets` holds the no-COI worker in a graph of its own. A chunk shared with the COI workers
   keeps a source file whole, so it brought them their SAB code back.

Rejected: a builtin group for it. A group is a set of module names; this part has none, and an entry
could list it without a URL, or name a URL without listing it.

## Consequences

- The no-COI toolchain worker and the generic worker hold no SAB-only source. Proven over the packed
  packages with esbuild and Rollup, and over `dist/assets` as published, with the COI workers as the
  control (`tests/integration/sab-kernel-proof.mjs`).
- `dist/assets` grows by 4.6 MB on disk (25.2 -> 29.9): what both tiers use is there twice. A page
  loads one tier; both load less than before the split.
- A kernel worker that imported only `@riftydev/kernel` must import `@riftydev/kernel/worker-entry`.
- The generic worker never started kernel Workers itself; an embedder's entry that calls the setters
  gets the part with them.
- A COI realm loads the kernel worker's entry and its program's: the part moved from the first to the
  second, +3.0 KB min (+1.6 gzip) of 2.1-2.5 MB together.
- About 0.2 KB of constants computed at load stay: bundlers do not drop them.

# ADR 0629: A guest sees at most four CPUs unless the embedder sets maxCpus

Status: Accepted
Date: 2026-12

> TL;DR: a browser guest's CPU count is `min(host logical cores, maxCpus)`, default cap 4; `maxCpus` is a sandbox option (`createSandbox` generic mode, `openWorkbench`), every reading of the count agrees, children inherit the cap.

## Context

User decision 2026-12-23: programs in a browser sandbox see at most 4 CPUs by default; the number is a sandbox setting.

Before: `os.cpus().length`/`os.availableParallelism()` and the guest's `navigator.hardwareConcurrency` read the real machine (`navigator.hardwareConcurrency`). Pools sized by cores then start one cold Web Worker (hundreds of ms each, started one after another) per core: pnpm's pool is cores − 1. Measured on a 20-core machine, COI Workbench, `pnpm add express` cold: 21 Workers started on main, 5 with the cap (pool 19 → 3). Timing pairs (lever alone, not quiet-machine certified): `pnpm add express` 20.1 → 13.0 s, frozen install with a warm store 13.0 → 6.0 s.

Precedent: `os.totalmem()` is already a fixed 1 GiB, not the host's.

## Decision

1. Count = `min(host logical cores, cap)`. The host reading is the engine's own `navigator.hardwareConcurrency` getter, taken in each realm. Cap default 4 (`DEFAULT_GUEST_MAX_CPUS`, `@riftydev/io`).
2. `maxCpus` caps, never inflates (a value above the host's count reads the host's). Cap, not exact count, is our reading of "the number can be changed" — the user may overturn it. A positive safe integer; anything else (0, negative, fraction, NaN, ∞, non-number) throws `TypeError` at config time, before any effect, never clamped.
3. Where it is set: `createSandbox({ workerUrl, maxCpus })` (generic mode) and the top level of `WorkbenchOptions` (`openWorkbench`, `openPlaygroundWorkbench`). Toolchain (no-COI) mode refuses it (point 6).
4. How it travels: one realm-global value (`Symbol.for('rifty.host.guest-max-cpus.v1')`, set once, like the page heap limit): the generic runtime Worker gets it in its startup name (only when set: the default name is unchanged); the Workbench owner from its boot config, before it spawns anything; every kernel-spawned Worker (child process, `worker_threads` Worker, dev server, nested) from its parent's init message. Same-realm children share the realm. Absent = default.
5. Every reading agrees (`os.availableParallelism()`, `os.cpus().length`, `navigator.hardwareConcurrency`): rifty's guarantee. Node ties `navigator.hardwareConcurrency` to `availableParallelism()`, but its `cpus().length` can differ under CPU affinity, and rifty has no affinity. In a realm the guest owns (node-entry realms of the COI kernel and no-COI children, the generic SDK Worker) the `hardwareConcurrency` accessor is replaced where the engine put it, same descriptor, name and receiver check, answering the count. Never in a realm shared with the embedder's page or the toolchain's own code. Node 24.16.0 derives one more thing from it: `node:test`'s default concurrency (`max(availableParallelism() − 1, 1)`), which rifty does not have (`node:test` ❌, compat modules.md); no `worker_threads`, `cluster` or `child_process` default, libuv's pool is 4 regardless; rifty itself sizes nothing by it.
6. No-COI toolchain realms (the toolchain Worker and its children) keep 1, their own earlier decision (no-COI epic I7: no `worker_threads` there), and take no cap. Their children now also answer 1 on `navigator.hardwareConcurrency`; the toolchain realm itself (project commands, `runtime.eval`) is shared with toolchain code and keeps the browser's value — a declared ⚠️ (compat process.md).
7. Unchanged: the isolate host's guest reports 1 (`isolate-guest/src/guest/navigator.ts`, one thread); `os.cpus()` entry shape (`model`, `speed`, `times`).

## Consequences

- A program that wants every core gets 4 unless the embedder raises `maxCpus`; on hosts with ≤ 4 cores nothing changes.
- The count can no longer equal the parity oracle's machine: parity asserts what Node guarantees (`navigator.hardwareConcurrency` = `availableParallelism()`, type, entry shape), values are browser-unit/no-COI/unit rows.
- Proof limit: CI runners have 4 vCPUs. There the gate proves on the real reading that `maxCpus` below the host (`maxCpus: 2`) is applied in the program, its `worker_threads` Worker, its child and the child's Worker (browser-unit; no-COI generic SDK program and thread), that a cap above the host reads the host, and that a default below 4 is wrong. It cannot prove on the real reading that the default is 4 rather than higher or absent: with the host at 4 both read 4. That is proven only on a supplied host count (unit rows, host 20 → 4, supplied at the navigator boundary). Chromium's own override (`Emulation.setHardwareConcurrencyOverride`, Chromium 148) cannot supply it at the engine boundary: it changes the page and not its Workers (override 7: page 7, Worker and nested Worker 20). A runner with more than 4 cores closes the gap: the real-reading default rows then red a higher or missing default.
- Undo: per embedder today, a `maxCpus` ≥ the host's cores; globally, `guestCpuCount()` (`runtime-js/src/builtins/guest-cpus.ts`) returns the host reading and the option goes (the accessor then answers the host's value, as before).
- The guest-visible Worker name of a generic runtime Worker carries the cap when one is set (as it already carries `storage`).

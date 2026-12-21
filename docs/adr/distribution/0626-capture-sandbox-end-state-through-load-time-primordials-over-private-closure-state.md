# ADR 0626: Capture sandbox end state through load-time primordials over private closure state

Status: Accepted
Date: 2026-12

> TL;DR: End-state capture (plain and template-layered) runs solely through load-time captured primordials over private VFS closure state, seals thrown capture errors before crossing `isolated-vm`, and is statically gated by `tools/checks/primordials-only.mjs`, so guest code cannot intercept, forge, corrupt, or hang capture.

## Context

ADR-0568 §7 and ADR-0572 §9 left one open gap against `isolate-host-live-sandbox` I1: `GuestEntry.snapshot()` ran inside the guest isolate after the run ended using live JS intrinsics (`DataView`, `Uint8Array`, `Map`, `Array`, `Error.prepareStackTrace`, `Object.prototype`). A guest replacing `DataView.prototype.setUint16` (e.g. `97 → 98`) exited 0 with no `stateRefused` while silently renaming `/workspace` to `/workspbce` and dropping prior files; replacing `DataView.prototype.setUint32` with an endless loop ended the run `timeout` with its writes rolled back; replacing `Error.prepareStackTrace` or `Error.prototype` accessors trapped `isolated-vm`'s `ExternalCopy::CopyThrownValue` on refused captures.

## Decision

1. **Primordial-only capture closure.** Split capture/encode paths from load-time/consumer decode paths so every module reachable from `packages/isolate-guest/src/guest/capture.ts` uses only intrinsics captured at bundle load (before guest code executes):
   - `packages/vfs/src/describe-tree.ts` — traverses `MemoryBackend` and `LayeredFsSync` private state using load-time `Array`, `Map`, `Set`, `WeakMap`, `WeakSet`, `uncurry(Function.prototype.call/apply/bind)`, null-prototype arrays/records, index loops, and `Map.prototype.forEach` (never invoking `%MapIteratorPrototype%` or `Symbol.iterator`).
   - `packages/isolate-guest/src/snapshot-encode.ts` — primordial-only v2 binary encoder (`snapshotFs`, `encode`, `FsSnapshotError`).
   - `packages/isolate-guest/src/template-layer-encode.ts` — primordial-only template diff writer (`writeLayeredState`, `layeredStateBudget`, `packTemplate`, `templateIndex`) with null-prototype entries carrying explicit own `link` fields so missing properties never consult `Object.prototype`.
   - `packages/isolate-guest/src/guest/capture.ts` — single entry point `captureGuestFs()` invoked by `GuestEntry.snapshot()`.
   - `tools/checks/primordials-only.mjs` — statically enforces the zero-post-load-intrinsic rule across the entire import closure of `capture.ts` (asserted in `tools/checks/primordials-only.test.ts`).

2. **VFS store hardening during the run.** Capture reads state mutated by guest `node:fs` calls during the run, so the store prevents guest prototype/Proxy smuggling into VFS internals:
   - `MemoryBackend` stores directory children in load-time `NativeMap` instances; `LayeredFsSync` stores layer state in `NativeWeakMap`/`NativeWeakSet`.
   - `FileNode.prototype` has `null` prototype (`Object.setPrototypeOf(FileNode.prototype, null)`), preventing `Object.prototype` setters from intercepting `FileNode` properties (`mtime`, `atime`, `ctime`, `birthtime`, `mode`, `target`, `ino`).
   - `makeFile` rejects non-`Uint8Array` objects (preventing `Proxy` smuggling into `FileNode.#data`), and `snapshot-encode.ts` validates real `Uint8Array` internal slots via uncurried `%TypedArray%.prototype[Symbol.toStringTag]` / `byteLength`.

3. **Error sealing across `isolated-vm`.** Empirical probing shows `isolated-vm`'s `{ result: { copy: true } }` on `Uint8Array` and `{ arguments: { copy: true } }` on options trigger zero JS prototype traps, and `"use strict";` in `dist/guest.js` keeps `CallSite.getThis()`/`getFunction()` `undefined` (no VFS closure leak). However, `ExternalCopy::CopyThrownValue` invokes guest `Error.prepareStackTrace` and `Error.prototype` getters when a thrown error lacks own data `name`/`message`/`stack`. `sealError()` in `capture.ts` defines own data `name`, `message`, and `stack` (`"${name}: ${message}"`) via `Object.defineProperty` with a null-prototype descriptor before rethrowing out of `captureGuestFs()`.

4. **Defense in depth unchanged.** The worker still drops guest stdout/stderr during capture (`stateWork = 1`), enforces `maxFsBytes` and `ERR_ISOLATE_HOST_SANDBOX_CAPTURE` without trusting guest error text, and the consumer codec still validates every returned byte before replacing sandbox state.

## Alternatives considered

- **Second `ivm.Context` inside the same isolate.** Rejected: `MemoryBackend`/`LayeredFsSync` instances (`dir.children` `Map`s, `FileNode.#data` `Uint8Array`s, `#private` fields) still live in Context 1, so reading them from Context 2 still requires uncurried primordials and cannot access `#private` fields outside their class — while adding ~2–3 MiB heap + context boot cost per isolate (threatening the 13 MiB `memoryLimitMb` floor) and breaking the single-context `GuestEntry` embedder contract (ADR-0558).
- **Worker-side FS or worker-side tree reading via `ivm.Reference`.** Rejected: worker-side FS was already rejected by user decision (ADR-0568 §Alternatives B, ADR-0572 F1(a): «Владелец ФС живёт в том же realm, что и гость»); per-node `ivm.Reference` traversal crosses the isolate boundary O(entries) times and cannot read `#private` fields.

## Consequences

- Closes I1's guest-capture gap for both plain and template-layered sandboxes (`sandbox-acceptance.test.ts`, `sandbox-faults.test.ts`) and for custom `@riftydev/isolate-guest` embedders (`snapshot-acceptance.test.ts`).
- Zero added isolate heap, context startup, or capture latency.
- `tools/checks/primordials-only.mjs` fails CI if a future edit introduces a replaceable intrinsic lookup anywhere in `capture.ts`'s import closure.
- Post-guest runtime lifecycle paths executing *before* capture (e.g. `runNodeEntry` module/drain paths under poisoned `Array`/`Map`/`Promise`) remain tracked by `backlog/runtime-js/post-guest-paths-use-replaceable-intrinsics`.

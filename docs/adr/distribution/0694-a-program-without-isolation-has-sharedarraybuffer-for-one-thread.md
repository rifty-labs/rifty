# ADR 0694: A program without isolation has SharedArrayBuffer for one thread

Status: Accepted
Date: 2026-12-27

> TL;DR: without cross-origin isolation a program gets the engine's own `SharedArrayBuffer`, taken from a shared
> `WebAssembly.Memory`. It works in one thread; threads stay refused by name.

## Context

Node always has the global. Packages read it as they load: jsdom's `webidl-conversions` 8 takes the getter of its
`byteLength`, so jsdom 31 stopped with a `ReferenceError`. Chromium without isolation hides the name, not the class:
`new WebAssembly.Memory({ shared: true })` still gives a buffer of it, `Atomics` works on it, `Atomics.wait` blocks a
worker. The browser refuses to clone such a buffer to another thread.

## Decision

1. The no-COI toolchain Worker, owner and child, puts that class on its global object first of all, with Node's
   descriptor. Nothing when the name exists, or when the engine gives no shared memory. The page is not touched.
2. rifty's own transports ask `crossOriginIsolated`, not the name: they choose as before.
3. `TextDecoder` reads shared bytes, as on the COI Workbench.
4. `worker_threads.Worker` stays `NotImplementedError` (ADR-0470).

## Consequences

- `postMessage` and `structuredClone` of a buffer: `DataCloneError`, where Node shares it: a program that needs a
  second thread gets an error, never memory that is not shared.
- A package that chose its way by the name now goes on to `Worker` and is refused there. One gets worse: `rolldown`
  printed `Cannot find native binding`; now it names `worker_threads.Worker` and does not end by itself, as in Node when
  `Worker` throws. It ran in neither case. No patch of it: `stop()` ends it and the project works after.
- `Atomics.wait` blocks the program for real; `stop()` ends it.

## Alternatives

- A class of rifty's own over `ArrayBuffer`: `Atomics.wait` refuses it, `WebAssembly` gives another class. A fake.
- A patch of `webidl-conversions`: one package of many, and `X@V` only.

## Corrections

- 2026-12-29 — "`rolldown` ... does not end by itself": its WASI binding is refused where it loads now
  (`worker_threads.Worker.shared-memory`, ADR-0543), and the program ends with exit code 1.

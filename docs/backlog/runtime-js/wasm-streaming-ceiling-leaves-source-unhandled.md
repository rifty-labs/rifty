---
area: runtime-js
status: draft
title: The streaming-Wasm ceiling leaves its source promise's rejection unhandled
created: 2026-12-21
why: A guest's `WebAssembly.instantiateStreaming(fetch(url)).catch(fallback)` dies by an unhandled rejection where Node runs the fallback.
sources: [docs/adr/runtime-js/0541-run-node-fetch-classes-over-the-browser-i-o-boundary.md]
code: [packages/runtime-js/src/builtins/fetch-globals.ts]
---

## Context

Found reviewing PR #983 (its set row handles the `fetch` promise apart for this reason). The ceiling
(`installWebAssemblyStreamingCeilings`) is a proxy whose `apply` returns
`Promise.reject(new NotImplementedError('WebAssembly.<name>'))` and never reads its argument, so a
rejected source is nobody's. Node awaits the source first: its rejection is the call's.

Same rejected source `Promise.reject(new TypeError('fetch failed'))`, a handler on the call's result,
an `unhandledRejection` listener:

- Node v24.16.0, `node probe.mjs`:
  `caught TypeError fetch failed`, no unhandled rejection.
- rifty at ce369387a, vitest over `installWebAssemblyStreamingCeilings({ compileStreaming,
  instantiateStreaming })`: `caught NotImplementedError Not implemented:
  WebAssembly.instantiateStreaming`, and unhandled rejection `fetch failed`.

```js
// probe.mjs (Node); the rifty run calls the same on the ceiling-wrapped namespace
process.on('unhandledRejection', (r) => console.log('unhandledRejection', r.message));
const arg = Promise.reject(new TypeError('fetch failed'));
await WebAssembly.instantiateStreaming(arg).then(
  () => console.log('resolved'),
  (e) => console.log('caught', e.name, e.message),
);
```

Reach: stock, any realm with the ceilings (fetch of a bad URL rejects), and the no-COI set without
Node's fetch (`fetchAbsent`'s `fetch` rejects). `compileStreaming` alike. Two gaps: the source's
rejection is unhandled (the process dies), and the call settles with rifty's `NotImplementedError`
before Node's would with the source's error.

## Question

Does the ceiling settle as Node orders it (await the source, its rejection first, then the named
ceiling), or only mark the source handled? A stock behavior change: a red row first (parity case and
a no-COI realm row); compat stays ❌ for streaming compilation either way.

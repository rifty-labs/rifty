---
area: distribution
status: draft
title: "Isolate guest's `WebAssembly.*Streaming` ceiling never reads its source: a rejecting `fetch()` passed to it goes unhandled — the fallback runs, then exit 1; Node exit 0"
created: 2026-12-21
why: "`try { await WebAssembly.instantiateStreaming(fetch(url)) } catch { fallback }` — the usual Wasm loader with a bytes fallback — runs its fallback, then the isolate guest exits 1 by the source's unhandled rejection; Node exits 0. The browser hosts' ceiling was fixed for the same class in PR #983 (ADR-0541 2026-12-21); the isolate guest and the QuickJS vm facade were not"
sources: [docs/adr/runtime-js/0541-run-node-fetch-classes-over-the-browser-i-o-boundary.md, docs/public/compat/isolate-host.md, packages/isolate-host/tests/async-wasm.test.ts, packages/runtime-js/src/builtins/fetch-globals.ts, tests/e2e/fetch-keepalive-webassembly-streaming.spec.ts]
code: [packages/isolate-guest/src/guest/web-shim.ts, packages/runtime-js/src/builtins/vm/quickjs-engine.ts]
---

## Context

Found reviewing PR #983 (round 3). Measured 2026-12-21 (PR #983 head `5d1b8daa5`, linux-x64, Node
v24.16.0; a temporary vitest row, sandbox `exec` vs `nodeEval` of `packages/isolate-host/tests/support.ts`):

```js
(async () => {
  try { await WebAssembly.instantiateStreaming(fetch('http://[')); console.log('no throw'); }
  catch (e) { console.log('caught', e.name, e.message); }
  console.log('fallback ran');
})();
```

- Node: `caught TypeError Failed to parse URL from http://[`, `fallback ran`, exit 0, stderr empty.
- Isolate guest: `caught NotImplementedError … isolate-host.WebAssembly.instantiateStreaming …`,
  `fallback ran`, then exit 1 with stderr `NotImplementedError: Not implemented: isolate-host.fetch …`
  — the `fetch()` promise's rejection, which nothing handled.

Cause: `web-shim.ts` `compileStreaming`/`instantiateStreaming` return `rejectLoud(…)` without reading
`_source`; Node (V8) awaits the source first (after its `importObject` check), so its rejection is the call's. Any rejecting source
does the same (here `fetch` is itself the guest's ceiling, compat `isolate-host.md` row
`WebAssembly.compileStreaming / instantiateStreaming`).

Same class, not measured, area `runtime-js` (in scope here so one decision covers both): the QuickJS
vm engine's facade over `compileStreaming`/`instantiateStreaming` (`quickjs-engine.ts`,
`apply() { return Promise.reject(disabled(…)) }`) reads no source either.

Browser hosts' fix for comparison: `installWebAssemblyStreamingCeilings` (`packages/runtime-js/src/builtins/fetch-globals.ts`),
`await source` then the named error; rows in `tests/e2e/fetch-keepalive-webassembly-streaming.spec.ts`.

## Question

What should the isolate guest's ceiling (and the QuickJS facade) do with a source it is handed, and
does the guest's run hold for a pending one (ADR-0529's hold covers `compile`/`instantiate`, not these)?
Either answer changes stock behavior.

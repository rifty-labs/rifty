---
area: runtime-js
status: draft
title: Guest Node code sees globals Node 24 lacks — browser-only (`DOMMatrix`, `XMLHttpRequest`, `importScripts`, `self`, …) and rifty's own (`__rifty`, `__riftyKernelSyncCall`, …)
created: 2026-11-17
why: environment detection by global presence (`typeof XMLHttpRequest`, `typeof importScripts`, `typeof DOMMatrix`) picks browser/worker branches that real Node never takes; code listing `Reflect.ownKeys(globalThis)` sees rifty's own names Node has none of
sources: [docs/adr/runtime-js/0529-count-host-task-async-node-surface-requests-in-child-realm-keepalive.md, docs/public/compat/process.md, docs/public/compat/isolate-host.md, docs/adr/kernel/0011-sync-ipc-sab-atomics.md, docs/adr/kernel/0039-lift-node-api-knowledge-from-kernel-to-runtime-js.md]
code: [packages/runtime-js/src/ipc/worker-realm-compat.ts, packages/runtime-js/src/internal/worker-globals.ts, packages/kernel/src/shared-globals.ts, packages/workbench/src/workers/node-entry-main.ts]
---

## Context

REV-12 discovery of the process brand fix (cross-review of PR #399): pdfjs-dist
in Node mode polyfills `DOMMatrix`/`Path2D` from `@napi-rs/canvas` only when
`globalThis` lacks them; in rifty they are already present, so its no-COI text
output matches Node without the canvas package (`tests/no-coi/no-coi-pdf-text.spec.ts`).

Scratch no-COI spec (Playwright 1.60.0 Chromium, `createSandbox` no-COI
toolchain, `node g.cjs` printing `typeof globalThis[name]` per name) vs native
Node v24.16.0 (`node -e` with the same list):

```
DOMMatrix Path2D OffscreenCanvas ImageData importScripts FileReader XMLHttpRequest
  rifty "function" · Node "undefined"
indexedDB caches self   rifty "object"   · Node "undefined"
window document         rifty "undefined" · Node "undefined"
```

These are native `WorkerGlobalScope` members (`WorkerGlobalScope` itself is
visible too); rifty adds none of these (its own globals: 2026-12-23 below), it only re-defines `self` as writable.
rifty itself relies on several: a writable `self` for emnapi
(`ipc/worker-realm-compat.ts`), `importScripts` as a worker-scope signal
(`builtins/vm/quickjs-loader.ts`), the native `XMLHttpRequest` for no-COI
child sync calls (`ipc/no-coi-child-transport.ts`), so hiding them constrains
rifty's own boot. ADR-0529 already names `indexedDB`/`caches`/`scheduler`
"out of the Node surface" for keepalive accounting; no item decides whether
guests should see them. 2026-11-23: the Worker global's event surface
(`addEventListener`, `removeEventListener`, `dispatchEvent`, `onerror`,
`onunhandledrejection`; Node v24.16.0: `typeof` each `'undefined'`, `'onerror'
in globalThis` false) lets a guest listen to `error`/`unhandledrejection` — its cancel
(`runtime-js/guest-unhandledrejection-prevent-default`) and its persistence
across no-COI commands (`distribution/no-coi-node-process-realm`). Not checked: the browser-only list in COI kernel Worker children (same Worker
global scope expected; 2026-12-23 below measured only `/rifty/i` names there).

2026-12-09 (PR #736 review): the WebCodecs constructors (`VideoFrame`, `AudioData`,
`EncodedVideoChunk`, `EncodedAudioChunk`; Playwright 1.60.0 Chromium dedicated Worker) detach every
buffer in their init's `transfer` list, past the Buffer pool's untransferable mark (rifty guards
only `ArrayBuffer#transfer`, byte streams and `postMessage`): a guest that lists `b.buffer` detaches
its process's pool slab. Node has none of them.

2026-12-23 (PR #1004 review): rifty's own in-realm globals are guest-visible in a COI Workbench guest (browser-unit
harness, Chromium; Workbench project terminal, a COI kernel Worker child). `node g.cjs`, verbatim:

```js
const d = Object.getOwnPropertyDescriptor(globalThis, '__rifty');
console.log(JSON.stringify({ coi: globalThis.crossOriginIsolated, type: typeof globalThis.__rifty, enumerable: d && d.enumerable, keys: Object.keys(globalThis.__rifty || {}), riftyKeys: Reflect.ownKeys(globalThis).filter((k) => typeof k === 'string' && /rifty/i.test(k)), version: process.version }));
```

→ `{"coi":true,"type":"object","enumerable":false,"keys":["quickjsModulePromise","quickjsModuleSync","quickjsEngine","createRequireImpl"],"riftyKeys":["__RIFTY_QUICKJS_WASM_URL","__riftyKernelSyncCall","__riftyKernelSyncBinaryCall","__riftyProcessSpec__","__riftyKernelEntryBootstrap__","__rifty"],"version":"v24.0.0"}`
(`process.version` is v24.16.0 since ADR-0345's 2026-12-23 correction). `node g.mjs` with
`console.log(JSON.stringify({ esmRequire: typeof require, rifty: typeof globalThis.__rifty }))` →
`{"esmRequire":"undefined","rifty":"object"}`. Node v24.16.0: `typeof globalThis.__rifty` `'undefined'` (the other five
names not measured there). They are the runtime's in-realm channels (ADR-0011 `__riftyKernelSyncCall`, ADR-0039
`__riftyProcessSpec__`, `worker-globals.ts` `__rifty`); `shared-globals.ts` calls direct `globalThis[...]` access
unsanctioned, and their visibility to a COI guest was never decided. Code read: `__riftyKernelSyncCall` sends to the parent
dispatcher, the channel the guest's `fs` is built on (`node-entry-main.ts`, `readKernelSyncApi()`). Declared only in part elsewhere: `__rifty` on the isolate host (compat
isolate-host.md), `__rifty`/`__riftyImport` for no-COI `node` (compat process.md, `distribution/no-coi-runbin-console-require`
§Next); the COI guest's six names nowhere.

2026-12-25 (#1533, Playwright's Chromium): `node main.js` with `console.log(globalThis)` shows the enumerable part.
Node v24.16.0: `<ref *1> Object [global] {` and 15 names. rifty: `<ref *1> DedicatedWorkerGlobalScope {`, the
browser's own names (`name`, `onmessage`, `postMessage`, `requestAnimationFrame`, `webkitRequestFileSystem`, …);
`Buffer`, and no-COI `process`, are enumerable (Node's are not); COI also `__RIFTY_QUICKJS_WASM_URL`, no-COI
`__riftyImport` and `Symbol(rifty.runtime-js.sandbox-toolchain.resident-transition.v1)`. Not enumerable, so not
printed: `queueMicrotask`, `structuredClone`, `atob`, `btoa`, `crypto`, `navigator` (Node prints them).

## Question

Which browser-only globals, and which of rifty's own, may a guest Node program observe, and which must be
hidden or replaced? Hiding is observable both ways (pdfjs's text path relies
on the present `DOMMatrix` today; axios 1.x — code reading, not run — tries
adapters `['xhr', 'http', 'fetch']` and takes xhr when `XMLHttpRequest` is
defined). Needs an inventory against Node 24's global list and a policy
decision before any carrier.

## Next

Owner runtime-js. Trigger: a guest package that picks a browser/worker branch
by global presence (axios adapter selection, a `self`/`importScripts`
worker check), a global-leak check that lists own property names (rifty's names), or a Node-parity failure traced to
such a global.

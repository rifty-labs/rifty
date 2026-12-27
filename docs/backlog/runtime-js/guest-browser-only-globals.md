---
area: runtime-js
status: draft
title: A program that runs in a page or Worker of the embedder's (`createModuleLoader`, `runtime.eval` of a sandbox without `toolchain`) sees the browser's global names
created: 2026-11-17
why: environment detection by global presence (`typeof self`, `scheduler`) picks browser branches real Node never takes; sinon's fake timers fail there
sources: [docs/adr/runtime-js/0675-a-guest-program-s-global-object-has-node-s-names.md, docs/adr/runtime-js/0703-a-main-program-without-isolation-has-node-s-global-names-only.md, docs/public/compat/process.md, tests/browser-unit/builtin-lists.spec.ts]
code: [packages/runtime-js/src/runtime-program.ts, packages/runtime-js/src/internal/guest-realm.ts]
---

## Context

ADR-0675 takes these names away in every realm rifty makes, ADR-0703 in the no-COI toolchain Worker. Left: a page, and the
Worker of a sandbox without `toolchain` (`spawnRuntime`), whose own code may use `self` or `postMessage` after it imports
rifty. Compat process.md, "Global names". Besides detection, a program there can use browser API that rifty does not guard:

- the Worker global's `error` / `unhandledrejection` events: `runtime-js/guest-unhandledrejection-prevent-default`;
- the WebCodecs constructors (`VideoFrame`, `AudioData`, `EncodedVideoChunk`, `EncodedAudioChunk`) detach every buffer
  of their init's `transfer` list, past the Buffer pool's untransferable mark: `b.buffer` listed there takes the
  process's pool slab with it (2026-12-09, PR #736 review).

ADR-0675 §7 hides `XMLHttpRequest` from a module there that asks for it by its bare name. Left: `self`, `scheduler`,
`importScripts`, `WorkerGlobalScope` and the rest, and `XMLHttpRequest` read off `globalThis` or by code run at global
scope (`runtime.eval`'s text, `new Function`, `vm.runInThisContext`).

`require('node:buffer').atob('dGV4dA==')` throws there, `TypeError: Illegal invocation`, `btoa` too (2026-12-27; Node v24.16.0:
`text`): both are the browser's functions, which take the global as `this`. `const { atob } = require('node:buffer')` works.

In every browser realm (2026-12-25, #1533, Playwright's Chromium): `node main.js` with `console.log(globalThis)` shows the
enumerable part. Node v24.16.0: `<ref *1> Object [global] {` and 15 names. rifty: `Buffer`, and no-COI `process`, are
enumerable (Node's are not); COI also `__RIFTY_QUICKJS_WASM_URL`, no-COI `__riftyImport` and
`Symbol(rifty.runtime-js.sandbox-toolchain.resident-transition.v1)`.

## Next

Owner runtime-js. Trigger: a package that fails under `createModuleLoader` in a page, or in such a sandbox's
`runtime.eval`, because of such a name.

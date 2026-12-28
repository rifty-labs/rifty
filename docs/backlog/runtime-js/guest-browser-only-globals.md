---
area: runtime-js
status: draft
title: A program that runs in the embedder's own Worker (no-COI project command, `runBin`, `runtime.eval`) sees the browser's global names
created: 2026-11-17
why: environment detection by global presence (`typeof self`, `scheduler`) picks browser branches real Node never takes; sinon's fake timers fail there
sources: [docs/adr/runtime-js/0675-a-guest-program-s-global-object-has-node-s-names.md, docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md, docs/public/compat/process.md, tests/browser-unit/builtin-lists.spec.ts]
code: [packages/runtime-js/src/runtime-program.ts, packages/runtime-js/src/internal/guest-realm.ts]
---

## Context

ADR-0675 takes these names away in every realm rifty makes (COI processes and threads, no-COI children, the isolate
host). A no-COI project command, `toolchain.runBin` and `runtime.eval` run in the Worker the embedder's `workerUrl`
starts, whose own code may use `self` or `postMessage` after it imports rifty, so its global keeps them. Compat
process.md, "Global names". Besides detection, a program there can use browser API that rifty does not guard:

- the Worker global's `error` / `unhandledrejection` events: `runtime-js/guest-unhandledrejection-prevent-default`;
- `XMLHttpRequest` and `EventSource` to the page's own origin carry the cookies of the page's user, `HttpOnly` too
  (2026-12-27, Chromium 148, `XMLHttpRequest` measured; COI processes have neither name);
- the WebCodecs constructors (`VideoFrame`, `AudioData`, `EncodedVideoChunk`, `EncodedAudioChunk`) detach every buffer
  of their init's `transfer` list, past the Buffer pool's untransferable mark: `b.buffer` listed there takes the
  process's pool slab with it (2026-12-09, PR #736 review).

ADR-0675 §7 hides `XMLHttpRequest` from a module there that asks for it by its bare name. Left: `self`, `scheduler`,
`importScripts`, `WorkerGlobalScope` and the rest, and `XMLHttpRequest` read off `globalThis` or by code run at global
scope (`runtime.eval`'s text, `node -e`, `new Function`, `vm.runInThisContext`).

2026-12-26 (probe of epic no-coi-composable-sandbox, Chromium 148): `EventSource` is the browser's class in the
no-COI toolchain Worker (`runBin`), stock and the frontend-build set alike, and absent in their fork child (ADR-0675
§1); Node v24.16.0 has no such global by default (`typeof EventSource` → `undefined`; `--experimental-eventsource`: `function`).

2026-12-25 (#1533, Playwright's Chromium): `node main.js` with `console.log(globalThis)` shows the enumerable part.
Node v24.16.0: `<ref *1> Object [global] {` and 15 names. rifty: `<ref *1> DedicatedWorkerGlobalScope {`, the
browser's own names (`name`, `onmessage`, `postMessage`, `requestAnimationFrame`, `webkitRequestFileSystem`, …);
`Buffer`, and no-COI `process`, are enumerable (Node's are not); COI also `__RIFTY_QUICKJS_WASM_URL`, no-COI
`__riftyImport` and `Symbol(rifty.runtime-js.sandbox-toolchain.resident-transition.v1)`. Not enumerable, so not
printed: `queueMicrotask`, `structuredClone`, `atob`, `btoa`, `crypto`, `navigator` (Node prints them).

2026-12-26: jest 30.5.2's node environment is such a package. Its global inherits from the realm's, so
`_global.scheduler` in `@sinonjs/fake-timers` 15.5.0 runs the browser's getter on another object: `Illegal invocation`,
every test file of that environment (`npm-client/jest-30-native-resolver`).

2026-12-27 (PR #1827 review probe, Chromium, no-COI owner, `stopResident()` with storage held): past the page's
stop (ADR-0697) the dead program's code a host promise resumes 800 ms later still reaches them: `XMLHttpRequest`
read off `globalThis` sends (`loadend`, the request seen at the page's network as `https://leak.test/xhr`);
`indexedDB.open`, `caches.open` and `navigator.locks.request` succeed; the realm's `postMessage` is a function (the
stop lets only `fs-result` through it). Every Node way out unwinds there. Same on main, where the program lives on
until terminate. Declared in PR #1827, not an ordinary program's way out (the user's review bar). Kill condition
for this part: such a call past the stop leaves nothing (no request, no store opened), or the names are gone as here.

## Question

Can a no-COI main program run in a Worker of rifty's, as its children do
(`distribution/no-coi-node-process-realm`)? Then ADR-0675's rule covers it.

## Next

Owner runtime-js. Trigger: a package that fails in a no-COI project command because of such a name.

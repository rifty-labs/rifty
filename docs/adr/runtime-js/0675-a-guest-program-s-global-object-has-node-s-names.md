# ADR 0675: A guest program's global object has Node's names

Status: Accepted
Date: 2026-12-24

> TL;DR: In a Worker rifty makes, every global name Node 24.16.0 lacks moves off the global object before the first program, to a record only rifty reads. An embedder's own Worker or page keeps its global. What stays is a declared list, and one test compares the whole set with live Node.

## Context

A program in a rifty Worker saw 272 names Node has none of (Chromium 148, COI; 269 in the no-COI toolchain): the
browser's (`self`, `importScripts`, `XMLHttpRequest`, `WorkerGlobalScope`, `scheduler`, `DOMMatrix`, …) and rifty's
own channels (`__rifty`, `__riftyKernelSyncCall`, 24 `Symbol.for('rifty.*')` slots). Packages choose their
environment by such names: sinon's fake timers fail on the browser's `scheduler`, axios looks for `XMLHttpRequest`.
Each new Chromium adds names. rifty itself needs many of them after the program has started (`Worker`, `postMessage`,
`XMLHttpRequest`, `reportError`, `location`).

## Decision

1. `installGuestRealm()` (`runtime-js/src/internal/guest-realm.ts`) runs once in a Worker rifty makes, before its first program: the realm's `Function` and its names. The rule is an allow-list, Node's names
   (`NODE_GLOBALS`) and the exceptions, so a name of a later Chromium goes without a change here.
2. A removed name moves to one object over the realm, `browserGlobals()` (`@riftydev/io`), operations and accessors
   bound to the realm. rifty's code that runs once programs can reads the browser's names there; a constructor or a value is the same object.
3. State rifty keeps per realm lives in one record under one non-enumerable symbol, `Symbol.for('rifty.realm.v1')`
   (`realmRecord`): copies of a module in separate bundles must still meet, so one name has to be there.
4. An exception is a name whose absence breaks a program that works, one installed bytes read, or one the engine does not let go.
   Each has its row with the reason: compat process.md, "Global names".
5. An embedder's own enumerable value on the Worker's global stays: it put it there for its programs.
6. A realm of the embedder's keeps every name it had: its own code there may use `self` or `postMessage`, and one import
   of a library must not break that. So the runtime Worker (`runtime.eval`), the no-COI toolchain Worker (project
   commands, `runBin`), `runNodeEntry` and `createModuleLoader` never do this. Their programs see the browser's names
   (compat; `backlog/runtime-js/guest-browser-only-globals`).

## Alternatives

- A deny-list: the next Chromium's names appear unseen; `scheduler` was one.
- A `with`/proxy scope over the program's code: `globalThis`, indirect `eval` and installed WASI glue still read the real object.
- The names shadowed by a scope around each module, for the embedder's Worker: `globalThis.self` still shows them, and a
  module that sets `globalThis.self` and reads `self` gets `undefined`.
- An iframe or a ShadowRealm global: no `SharedArrayBuffer`, workers or OPFS there, or not shipped.
- Path2D and ImageData kept beside DOMMatrix for pdfjs: in Node without `@napi-rs/canvas` it warns about each and
  extracts the text; rifty now does the same.

## Consequences

- (+) Environment checks take Node's branch; `Object.prototype.toString.call(globalThis)` is `[object global]`.
- (+) `tests/browser-unit/builtin-lists.spec.ts` compares the whole set in every kind of realm with the Node that runs the test, and the embedder's before and after.
- (-) rifty code that reads a browser name by itself after a program can run gets `undefined`; it must go through `browserGlobals()`. A lazy chunk loads after that too.
- (-) A no-COI main program and its children differ: its children have Node's names only.
- (-) `rifty.realm.v1` is reachable by a program, as `__rifty` was: it can break its own rifty, nothing beyond its Worker.

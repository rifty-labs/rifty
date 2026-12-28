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
   and the exceptions (`KEPT`), so a name of a later Chromium goes without a change here.
2. A removed name moves to one object over the realm, `browserGlobals()` (`@riftydev/io`), operations and accessors
   bound to the realm. rifty's code that runs once programs can reads the browser's names there; a constructor or a value is the same object.
3. State rifty keeps per realm lives in one record under one non-enumerable symbol, `Symbol.for('rifty.realm.v1')`
   (`realmRecord`): copies of a module in separate bundles must still meet, so one name has to be there.
4. An exception is a name whose absence breaks a program that works, one installed bytes read, or one the engine does not let go.
   Each has its row with the reason: compat process.md, "Global names".
5. A value the embedder puts on such a Worker's global goes too: its programs get values in `env`. Kept at first, it showed
   them Vite's dev `define` (`__filename` as `/typescript.js`), which `web-worker`@1.3.0 took for its own path.
6. (2026-12-27: not the no-COI toolchain Worker, ADR-0703.) A realm of the embedder's keeps every name it had: its own code there may use `self` or `postMessage`, and one import
   of a library must not break that. So the runtime Worker (`runtime.eval`), the no-COI toolchain Worker (project
   commands, `runBin`), `runNodeEntry` and `createModuleLoader` never do this. Their programs see the browser's names
   (compat; `backlog/runtime-js/guest-browser-only-globals`), bar what §7 hides.
7. There, one name is hidden from the programs: `XMLHttpRequest`, by which alone axios picks its browser adapter, and
   its request for the project's own server goes to the user's real `localhost`. rifty's loader runs a module that has
   `typeof XMLHttpRequest` `with` an object (`module-loader/embedder-scope.ts`): it reads
   `undefined` while the global holds the class it had when rifty loaded (the browser's, or the embedder's over it, whose requests leave too), and the global's value once a program, or the embedder later, puts another there; an
   assignment goes to the global, which stays as it was. Another name joins when a program breaks by it. Only such a
   module pays: a read of a free global name in it costs ~65 ns, not ~0.6 (axios: 20 to 70 µs a request). So one that only has
   `new XMLHttpRequest` is left alone: sql.js and pdfmake ran 2 to 4 times slower, and neither uses it in Node.

## Alternatives

- A deny-list: the next Chromium's names appear unseen; `scheduler` was one.
- A `with`/proxy scope over the program's code: `globalThis`, indirect `eval` and installed WASI glue still read the real object.
- Every browser name hidden by a scope around each module, for the embedder's Worker: `self` is an alias of the global,
  `globalThis.self` still shows it, and every free name of every module becomes a slow lookup.
- §7 by a wrapper parameter: `const { XMLHttpRequest } = require('xhr2')` is then a SyntaxError or a polyfill unseen. By
  rewriting each free reference: a second scope analysis of CommonJS and ESM for what the engine's own lookup does.
- An iframe or a ShadowRealm global: no `SharedArrayBuffer`, workers or OPFS there, or not shipped.
- Path2D and ImageData kept beside DOMMatrix for pdfjs: in Node without `@napi-rs/canvas` it warns about each and
  extracts the text; rifty now does the same.

## Consequences

- (+) Environment checks take Node's branch; `Object.prototype.toString.call(globalThis)` is `[object global]`.
- (+) `tests/browser-unit/builtin-lists.spec.ts` compares the whole set in every kind of realm with the Node that runs the test, and the embedder's before and after.
- (-) rifty code that reads a browser name by itself after a program can run gets `undefined`; it must go through `browserGlobals()`. A lazy chunk loads after that too.
- (-) A no-COI main program and its children differ: its children have Node's names only. Not since ADR-0703.
- (-) `rifty.realm.v1` is reachable by a program, as `__rifty` was: it can break its own rifty, nothing beyond its Worker.

---
area: runtime-js
status: draft
title: "Callbacks that still run without their AsyncLocalStorage store"
created: 2026-10-14
why: ADR-0636 keeps the store across await, promises, timers, I/O and streams; the routes below still read no store, with no error
sources: [docs/adr/runtime-js/0636-asynclocalstorage-keeps-its-store-across-await-by-a-source-rewrite.md, docs/public/compat/modules.md]
code: [packages/io/src/util/async-context.ts, packages/runtime-js/src/module-loader/async-context-rewrite.ts]
---

## Context

Measured against live Node 24.16.0 while building ADR-0636 (2026-12-22); compat `modules.md`
`AsyncLocalStorage`.

rifty's own schedulers, each fixable by `bindFrame`/`runInFrame` at the call that schedules:

- `MessagePort` `'message'`, `AbortSignal.timeout`, web stream callbacks, an upgraded socket's data
  (a `ws` client's events), `diagnostics_channel` subscribers of `runStores` and `tracingChannel`,
  `unhandledRejection` handlers of a promise the program's own `reject` rejected
  (`runtime-js/new-promise-rejection-context`), of `fs.promises.open` and a `FileHandle`'s methods, of a
  primitive an async function threw or a throw in its parameters (node-file rows
  `rejection-store-of-a-thrown-primitive`, `-of-parameters`), and all in the isolate host
  (`distribution/isolate-host-rejection-reason-copy`) and in a program that made a domain, `'drain'` of an HTTP
  message whose buffer was full (Node: the first writer's);
- `uncaughtException` handlers of a program that made a domain (`carryDomains` runs callbacks its own
  way: node-file row `uncaught-store-with-a-domain`), and after a throw in a `'beforeExit'` listener, in
  `execFile`'s callback, in a child's `'exit'`, in its `'close'` when the pipes were over before it (rows
  `uncaught-store-of-*`, `uncaught-store-child-exit`), in `'readable'` at the end of a killed child's
  output (the kernel collects the throw and tells it later): those run with no frame of the call that made them;
- `'finish'`, the end callback and `'close'` of a response ended while a write of an earlier turn waits
  for the client read `end()`'s store; Node's do too up to 1 MB written, at 8 MB (more than the kernel
  took) the waiting write's, and so do callbacks of later writes;
- write callbacks of an HTTP response, one turn's writes: an `enterWith` in one is not seen by the next
  (Node: seen); a `destroy()` in the same turn runs them with no store when the buffer is full (Node: its own);
  a program that creates its first `AsyncLocalStorage` between two writes of one turn: the second's
  callback reads its own store (Node: none, the first writer's);
- `'timeout'` of an `http` client's socket that already fired once and was started again by a write reads
  the store of `setTimeout()` (Node: the write's, a timer that fired is a new one; `client-socket.ts` keeps
  its own frame, `path-socket.ts` and `server-socket.ts` call `timer.refresh()`);
- `dns.lookup` calls back inside the call: an `enterWith` there stays for the caller;
- `'close'` of a server closed while a connection is open: an answer being written or just given, an
  upgraded socket, one of a raw `net.Server` (Node: the store of the last one to end);
- an HTTP upgrade's `'connection'` and `'upgrade'` (Node: the server's `listen()`, the client's request).

Limits of the rewrite:

- the text of `runtime.eval`: `evalInRepl` compiles it as it is, `await` in it loses the store (Chromium, 2026-12-27);
- no-COI, not tested: by the code, a `node:domain` that code of `runtime.eval` made ends with the next program beside it;
- `enterWith` in a run nothing carries (a `MessagePort` handler): microtasks nothing carries, queued
  earlier in that run, read the entered store, because it is cleared by a microtask of its own;
- a lazy thenable (a query builder) given to `resolve()` of `new Promise`/`Promise.withResolvers` or
  returned from `finally`: the engine's own resolve function calls its `then`. TypeScript's
  `__awaiter` (target below ES2017) awaits this way; only a replaced `Promise` could see it;
- the mapper and iterator of `Array.fromAsync`;
- a thenable in the array of a `for await`; the disposer of an `await using` once the function has
  resumed, of an `AsyncDisposableStack` after one that suspends, and of a `using` in an async generator closed by `return()`; `await using` in a `switch`;
  an `await` or a call in a destructuring default of a `for await` head or `catch` parameter;
- an async function with a `for (await using a = x;;)` (V8 13.6 itself crashes on some);
- an async function whose top-level function shares its name with a `var`, parameter or function, one in
  a block too (0 of 15 754 in this repository's `node_modules`), or that calls `eval` beside one. After a call of it or of the one above, no async function's rejection
  has a store until the program ends;
- a promise the engine waits for itself (`Array.fromAsync`, `disposeAsync()`, an async generator's `return()`)
  that another store rejected: `unhandledRejection` reads that other store (row `rejection-store-where-the-engine-waits`);
- `await using b = null` after another in one block: one promise job more at its end;
- `eval` under another name (`const e = eval; e(text)`), and `Function` in the isolate: the text runs
  unrewritten;
- a `vm` context of the QuickJS engine, after an `await`;
- a promise callback registered before the program first reads `AsyncLocalStorage`; an async
  generator's `next`/`throw`/`return` taken off it before that, and its caller after the call; a lazy
  thenable given to a queued `return()`; a yielded thenable that rejects.

2026-12-24, `@inquirer/prompts` 7.10.1, a spawned child whose stdin ended (COI, Chromium): `input(…)`
rejects with `HookError: [Inquirer] Hook functions can only be called from within a prompt`, Node
24.16.0 with `ExitPromptError` (3/3). `createPrompt`'s rejection handler calls `effectScheduler.clearAll()`,
which reads the store after the promise settled; every rejection of a prompt goes through it.

## Next

Owner runtime-js; next unit: rifty's own schedulers (the first list). The second list: trigger a real
program that hits one. RED first: a row in parity `async_hooks/propagation`.

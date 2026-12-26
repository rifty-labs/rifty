---
area: runtime-js
status: draft
title: "What `util.inspect` and `console.*` still print unlike Node, and when each closes"
created: 2026-12-25
why: "the printer is Node's own file (ADR-0663); what it is told by the runtime around it differs in a few places, silently: a program that compares printed text with Node's sees them"
sources: ["PR #1533 review rounds 1 and 2", ADR-0663, docs/public/compat/process.md, docs/public/compat/modules.md]
code: [packages/io/src/repl/engine-details.ts, packages/runtime-js/src/builtins/vm/scope-realm.ts, packages/runtime-js/src/builtins/vm/membrane.ts, packages/runtime-js/src/builtins/console.ts, packages/runtime-js/src/builtins/crypto.ts]
---

## Context

Node v24.16.0 against rifty, each run in-process or in Chromium by the author or a reviewer (2026-12-25). What only V8 knows (a promise's state, an
iterator's items) is no row here: it prints as unknown, compat process.md «`util.inspect`».

| Program | Node | rifty | Closes when |
|---|---|---|---|
| `util.inspect(vm.runInNewContext('({ [Symbol.for("nodejs.util.inspect.custom")](d, o) { return typeof o.extra } })'), { extra: {} })` | `undefined`: a value of another context gets the options' primitives and functions, no prototype | `object`: the options whole | a context of the `host` engine has its own `Object` (ADR-0674 «−») |
| `util.inspect(vm.runInNewContext('Object.assign(new Date(0), { x: 1 })'))`, QuickJS engine | `1970-01-01T00:00:00.000Z { x: 1 }` | `1970-01-01T00:00:00.000Z` | the membrane carries own keys of a `Date` (`runtime-js/vm-membrane-percent-s-branch`), or the QuickJS engine goes |
| `util.inspect(vm.runInNewContext('new Proxy({ a: 1 }, {})'), { showProxy: true })`, QuickJS engine | `Proxy [ { a: 1 }, {} ]` | `{ a: 1 }` | the membrane tells the target and the handler (`runtime-js/vm-membrane-reads-proxies`), or the QuickJS engine goes |
| `node -p "Error.stackTraceLimit = 1; new Error('bad')"` | `at [eval]:1:28` | `at eval ([eval]:1:28)`; without the limit rifty's loader frames below | an error's `stack` has Node's frames on every host (`runtime-js/isolate-error-stack-runtime-frames`, `runtime-js/vm-host-realm-frame-naming`) |
| `node -p "class P extends Promise { constructor(f) { console.log('made'); super(f); } }; Object.freeze(P.resolve(1))"` (or a promise whose own `constructor` is a locked accessor) | `made` once; the accessor does not run | `made` twice; the accessor runs, and `Promise { <state unknown> }` if it throws | an engine call tells a promise's state |
| `util.types.isPromise(p)`, `node -p` and `assert.deepEqual` of a promise subclass with a `Symbol.toStringTag` on its prototype | a promise, `P { 4 }`, two are unequal | no promise, `P {}`, two are equal | a side-effect-free promise check (`runtime-js/util-types-is-promise-brand`) |
| `crypto.randomFillSync(null)` | `… must be an instance of ArrayBuffer or ArrayBufferView. Received null` | `… ArrayBuffer, Buffer, TypedArray, or DataView. Received null` | `crypto.ts` names Node's types |
| `Buffer.alloc(3).readIntLE(2 ** 40, 1)`; the same with `Infinity` | `Received 1_099_511_627_776`; `>= 0 and <= 2` | `Received 1099511627776`; `an integer` | `buffer-prototype.ts` throws through `outOfRange` |
| `Buffer.alloc(3).readIntLE(0, 1.5)`; `crypto.randomInt(1, 5, 'x')` | Node's range text; `ERR_INVALID_ARG_TYPE` for the callback | another text; no error | both check as Node's `buffer.js` / `crypto/random.js` |
| `util.inspect(fs.promises.readFile)` | `[AsyncFunction: readFile]` | `[Function (anonymous)]` | the functions of `fs.promises` have Node's names and kind |
| `new URL('file:///a').origin`, a browser, printed too | `'null'` | `'file://'`: the browser's own | `URL` in a browser is Node's |
| `util.types.isAsyncFunction(fetch)`, a browser | `false` | `true`: the guest's `fetch` is an async function | `fetch` is a plain function that returns a promise |
| `console._stdout`, `new Console(process.stdout)._stdout` | the stream | `undefined` | a console has Node's own `_stdout`, `_stderr`, `_times`, `_ignoreErrors` |
| `console.Console.prototype.log.call(console, 'x')` in a browser; `Console.prototype.group.call(Object.create(c))`, then `c.log('x')` | `x`; `x` | a TypeError; `x` indented | a console has Node's own properties (the row above), the page's console too |
| `console.dir.length`, `console.table.length`, `console.assert.length` | `0`: V8's inspector wraps the global console's methods | `2`, `2`, `1` | the global console's methods take `...args` |

## Question

None blocks a program known so far. A row that does (a package reads the printed text) moves to an item of its own.

## Challenge

challenge: 2026-12-25 — finding capture; no premise critic (README §Challenge)

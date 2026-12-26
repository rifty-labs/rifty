---
area: runtime-js
status: draft
title: "`node:domain` hears a promise rejection nobody handles, as in Node, once the engine tells when a promise was rejected"
created: 2026-12-26
why: "rifty gives every unhandled rejection to the process; in Node it is the active domain's, so a hapi 16 handler with one answers 500 there and ends the server here"
sources: [docs/adr/runtime-js/0672-node-domain-is-node-s-lib-domain-js-over-the-async-context-frame.md, "PR #1488"]
code: [packages/runtime-js/src/builtins/node-domain/domain-context.ts, packages/runtime-js/src/builtins/process-lifecycle-events.ts, tools/node-parity-runner/cases/domain/rejections-to-process.case.ts]
---

## Context

Node v24.16.0: the owner is `process.domain` at the moment the promise is rejected, whoever made it. rifty:
`unhandledRejection`, or exit 1. Compat `modules.md` row `node:domain`; the difference is pinned by parity
`domain/rejections-to-process`.

hapi 16, a handler without a `catch`: Node replies 500, rifty's server ends with exit 1.

```js
'/promise': () => { Promise.reject(new Error('promise')); }
'/rejected': () => { new Promise((_, no) => setTimeout(no, 5, new Error('rejected'))); }
'/async': () => { (async () => { await fs.promises.readFile('missing'); })(); }
```

### Sources (27), all inside `d.run`

`d`'s in Node, the process's here: a `new Promise` that rejects, throws in its executor or rejects from a timer;
`Promise.withResolvers().reject`, `Promise.try`; a thenable that rejects; `util.promisify(fs.readFile)`,
`fs.promises.*`, called or returned, passed on by `.then`/`.finally`; `Promise.all`, `any`, `race`; an async
function that throws at once, after an `await`, awaits or returns a rejected promise; a `.then` that returns
one. Made in one domain and rejected in another: the other's. Several rejections in one task, of `d`, of
another domain and of nobody: each its own.

As in Node already: rejected before `run`, after `exit()`, or handled by a tick.

### What was tried (2026-12-26)

| | as in Node | |
|---|---|---|
| wrappers of `then`, `reject`, `all`, `any`, `race`: who made the promise | 10 of 27 | misses `new Promise` and async functions; 2 to a wrong domain |
| marks: a rejection of rifty's own at every change of the active domain | 27 of 27 | wrong outside the list, silently |
| neither (now) | 3 of 27 | none to a wrong domain |

Programs the marks got wrong:

```js
// 1. Node: exit 1, `Error: outside`. Marks: `caught outside`, exit 0.
const d = require('domain').create().on('error', (e) => console.log('caught', e.message));
d.run(() => queueMicrotask(() => {}));
Promise.try(() => ({ then(_, reject) { reject(Error('outside')); } }));
// 2. Node: `caught bad`, exit 0. Marks: exit 1.
async function* values() { yield* [Promise.reject(Error('bad'))]; }
d.run(() => values().next());
// 3. Node: `a`'s. Marks: `b`'s.
a.run(async () => { await null; b.enter(); return Promise.reject(Error('returned')); });
// 4. Node: `b`'s. Marks: `a`'s.
a.run(async () => { await null; });
b.run(() => { new Promise((r) => r({ then(_, no) { no(Error('x')); } })); });
```

One cause: the engine settles a promise, or calls a thenable, in a job that runs no JavaScript of rifty's.

## Return to it when

A host gives the moment of a rejection: a V8 promise hook, `AsyncContext` in the engine with the snapshot of an
`unhandledrejection`, or an isolate API over `PromiseRejectWithNoHandler`. Not for a better inference.

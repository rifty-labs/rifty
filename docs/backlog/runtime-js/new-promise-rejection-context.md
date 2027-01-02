---
area: runtime-js
status: draft
title: "An unhandled rejection of the program's own `new Promise` is told in its `AsyncLocalStorage` store"
created: 2026-12-27
why: a promise rejected by the `reject` its program holds, and that nobody awaits, is told to `unhandledRejection` listeners with no store
user_story: As a developer who logs lost rejections with their request, I want the request's store in the listener, but today `als.run(id, () => new Promise((_, reject) => setTimeout(reject, 5, error)))` gives it none
sources: [docs/adr/runtime-js/0636-asynclocalstorage-keeps-its-store-across-await-by-a-source-rewrite.md, docs/public/compat/modules.md]
code: [packages/io/src/util/async-context.ts, packages/runtime-js/src/module-loader/async-context-rewrite.ts]
---

## Context

Live Node 24.16.0 against rifty, COI and no-COI, 2026-12-27; pinned in node-file row
`rejection-store-of-a-held-reject`:

| The promise is made in A, rejected in B | Node: `getStore()` | Node: `node:test`'s owner | rifty |
|---|---|---|---|
| `reject` or a throw in the executor | A (= B) | A | `undefined` |
| `reject` called later; `Promise.withResolvers` | B | A | `undefined` |
| later, outside any store | `undefined` | A | `undefined` |

Node stores `AsyncContextFrame.current()` at the rejection (`lib/internal/process/promises.js`);
`node:test` looks by `executionAsyncId()`, the promise's own id, given where it was made. rifty's port of
the runner reads a store, so B would be its owner.

An async function that awaits such a promise, a `then`, `Promise.all` of it: as Node.

The engine's `reject` is no function of rifty's, and a replaced `Promise` is no answer: `await` compares
`promise.constructor` with the engine's own, so every `await` would take two jobs more.

The same for a promise an async function returns after a suspension, `await auth(); return query()`: Node
tells the store of that function, rifty none (row `rejection-store-of-a-returned-promise`; two ways that
failed: ADR-0636 §Alternatives).

`node:test` does without: the one test that runs has the error, of several none (compat test.md, rows
`node-test-held-*`).

Of several, with an interval open until `after`, such a test that does not end hangs the run, no line of report in 6 s; Node v24.16.0
fails it, runs `after`, exit 1. The same with `it('loses a rejection', async () => { new Promise((_, reject) => setTimeout(reject, 10,
new Error('lost'))); await new Promise(() => {}); })`. Ends, exit 1: no `setInterval`, `concurrency: 1`, an `async` function's own
rejection. Parity runner, kind `child-worker`, `main` 3bf532dad0, 3 runs each, 2027-01-02:

```js
const { describe, it, before, after } = require('node:test');
describe('suite', { concurrency: 2 }, () => {
  let handle;
  before(() => { handle = setInterval(() => {}, 1000); });
  after(() => { clearInterval(handle); console.log('AFTER RAN'); });
  it('loses a rejection', (t, done) => { const { reject } = Promise.withResolvers(); setTimeout(() => reject(new Error('lost')), 10); });
  it('sibling', async () => { await new Promise((r) => setTimeout(r, 60)); });
});
```

## Rejected

A rewrite in the loader, 2026-12-28: `ª.m(new Promise(ª.h(Promise, X)))` for `new Promise(X)` and tsc's
`new (P || (P = Promise))(X)`; `h` gives `X` back until a store is in use, then an executor whose `reject` notes
the frame, and `m` tells it the promise. Of a mock-up on Node 24.16.0, median of 25, three runs:

| | alone | added, no store | added, a store |
|---|---|---|---|
| `new Promise` | 35–46 ns | 2–5 ns | 38–48 ns |
| `await new Promise` | 54–61 ns | 1–4 ns | 49–57 ns |
| rejected and caught | 0.66 µs | 14–31 ns | 0.62–0.69 µs |

Files with `new Promise` and no `async` would be parsed for it, of 12 packages in four: undici 8 (8 ms, cold, one
run), jsdom 5 (39 ms), playwright-core 1 (99 ms), tsx 1. Not for the cost of a call: it changes the text of every
program for a rare case, one more place where stacks, `toString` and source maps part from the source, and
`const P = Promise` and minified code stay unseen.

## Next

- `Promise.withResolvers` alone: a wrapper once a store is in use, as `Promise.reject` has.

Acceptance: the row's `withResolvers` line equals Node; the others stay pinned.

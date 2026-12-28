---
area: runtime-js
status: draft
title: "An unhandled rejection of the program's own `new Promise` is told in its `AsyncLocalStorage` store"
created: 2026-12-27
why: a promise rejected by the `reject` its program holds, and that nobody awaits, is told to `unhandledRejection` listeners with no store; `node:test` then finds no test for it, and a test that waits for `done` never ends
user_story: As a developer whose test forgot a promise, I want the run to end with that test failed, but today `test('a', (t, done) => { new Promise((_, reject) => setTimeout(reject, 5, new Error('x'))) })` waits for ever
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

## Next

- `Promise.withResolvers`: a wrapper once a store is in use, as `Promise.reject` has.
- `new Promise(…)`: a rewrite of the expression in the source. Cost to measure: files with no `async`
  would be parsed for it (undici: 8 of 114 files, 43 KB of 1.2 MB), a store of each promise made, one
  more frame in the stack of an error the executor throws, to be hidden as the other helpers' are.
- An aliased `Promise` (`const P = Promise`) stays unseen.

Acceptance: the row above equals Node; the test in the user story ends as in Node (`not ok`, exit code 1).

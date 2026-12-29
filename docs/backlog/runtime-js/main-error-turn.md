---
area: runtime-js
status: draft
title: "A main's own error in the promise job, and the hands, Node tells it in"
created: 2026-12-29
why: "an `exit()` queued before the throw, or a replaced `Module._load` that catches it, ends the program otherwise than in Node"
sources: [docs/public/compat/process.md, "PR #1999"]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/main-routing.ts, packages/runtime-js/src/module-loader/esm-job-state.ts, packages/runtime-js/src/builtins/node-entry.ts]
---

## Context

Node v24.16.0 against rifty, the promise jobs a main had queued that ran before its error was told (2026-12-29):

| Main | Node | rifty |
|---|---|---|
| ES module of the graph throws, having awaited nothing itself | 4 | 5, 6 behind a dependency that awaits |
| CommonJS after `--import` | 3 | 6 |
| ES module throws behind its own `await 0` | 5 | 10 |
| `--input-type=module -e` that throws at once | 4 | 5 |

A program that has loaded `node:test` is told in the rejection's first job: else its tests run before a load error Node
ends them with (parity `test/load-error`).

Later than Node, so an `exit()` queued near the throw wins here and loses there. Earlier than Node is worse: a
program that worked stops. PR #1999 tried to count from the throw (branch `trial/main-error-turn`, with the parity
case `process/main-error-turn`) and was taken back: the error of a module behind its own `await` is ready before a sibling
module has run, which takes rifty more jobs than Node:

```js
// main.mjs: Node prints `server on 1`, then `Error: refused`; told at once, only the error
import './db.mjs';     // async function connect() { throw new Error('refused'); } export const db = await connect();
import './server.mjs'; // import { config } from './config.mjs' (which awaits); console.log('server on', config.port);
```

Also: a module that failed in a caught `require()` or `import()` before the main reached it (Node counts from the main's
own import), and a link error, which has no throw (Node 10).

Other hands and orders, `main` too:

- A CommonJS main under `-r ./pre.cjs`, which wraps `Module._load` in `try`/`catch`: Node's wrapper catches the main's throw,
  an error it throws instead is the one told. rifty tells the error as the file throws, before the wrapper.
- A `process.nextTick` queued before an ES module's throw runs before the error is told (Node: after).
- Under `--import`, a `Module.runMain` replaced by `-r` is called behind the `--import` modules (Node: ahead of them).
- `node:test`: two `run({ isolation: 'none' })` started together, the second's file is its own main (Node: the first's is,
  for both); after `node --import ./x.mjs --test --test-isolation=none a.cjs`, where `x.mjs` imported `a.cjs`, that is the main
  (Node: none); a `resolve` hook that itself starts a main ends the runner's first file being one.

## Next

First the jobs a graph takes (`esm-module-job-graph-parity`), then the count from the throw; then the wrapper: `onThrow` where
`Module._load` returns to its caller, not in the claim of the file.

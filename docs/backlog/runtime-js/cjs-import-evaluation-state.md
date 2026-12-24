---
area: runtime-js
status: draft
title: "`import` of a CommonJS file remembers that it is running and which module it chose"
created: 2026-12-24
why: the loader infers both from the last `require` record of the file, so a program that edits `require.cache` around an import gets another run's exports
sources: [PR-1386-review-round-3, Node-v24.16.0-probe]
code: [packages/runtime-js/src/module-loader/cjs-interop-authority.ts, packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/esm-job-evaluation.ts]
---

## Context

Node's ESM loader has one module per URL: linking picks the CommonJS module when `require.cache` holds
a loaded one, evaluation runs the file otherwise, and an importer that comes meanwhile joins that
evaluation or gets the cycle error. rifty's `fileNamespaces` entry knows only `loaded`.

Regressions of PR #1386: Node v24.16.0 and base `834c67c13` agree (3: base ran it twice too), rifty differs.
Each file starts with `exports.run = globalThis.n = (globalThis.n ?? 0) + 1`.

1. Self-import after a reload. `x.cjs`, run 1: `delete require.cache[__filename]; require(__filename);
   globalThis.P = import('./x.cjs')`; `x.mjs`: `export { run } from './x.cjs'`. Print `run` of
   `import('./x.mjs')`, of `P`, of a later `require('./x.cjs')`: Node `1 1 2`, rifty `2 2 2`.
   With `require('./back.mjs')` (it imports `x.cjs`) in place of `import()`: Node
   `ERR_REQUIRE_CYCLE_MODULE` there and run 1 for the importer, rifty run 2 for both.
2. Entry replaced after linking. `require('./y.cjs')` (`exports.run = 1`), then import `y.mjs`:
   `import './replace.cjs'; export { run } from './y.cjs'`, where `replace.cjs` assigns
   `require.cache[y] = { exports: { run: 5 } }`: Node `1`, rifty `5`.
3. Own `import()` still pending. `p.cjs`: `globalThis.P ??= import('./p.cjs')`. In one tick
   `require('./p.cjs')`, delete its key, `require('./p.mjs')` (`export { run } from './p.cjs'`). `run` of
   `p.mjs`, of `P`, number of runs: Node `1 1 1`, base `2 1 2`, rifty `2 2 2`.
4. Reloaded CommonJS main. `main.cjs`, run 1, in a timer: delete its key, `require('./main.cjs')`,
   `import('./n.mjs')` (`export { run } from './main.cjs'`): Node `2`, rifty `1`. The main's own run is an
   import job here; in Node it is not. A direct `import('./main.cjs')` gives `1` on base too.
5. Loading record put back (`stealthy-require` on itself). `s.cjs`, run 1: keep `require.cache[__filename]`,
   delete it, `require(__filename)`, assign it back, `require('./s.mjs')` (`import s from './s.cjs'`): Node
   `ERR_REQUIRE_CYCLE_MODULE`, rifty the partial exports, and their names stay so.

As on base:

- A static import that failed, then `import()` of the file: Node the same error, rifty a new run.
- A file already imported, dropped, then required again; that run `import()`s itself and throws: Node the
  first namespace, rifty `module-loader.cjs-import-job-failed-require`.
- The same file, where that run `require`s a new ES module importing it: Node the first namespace, rifty
  `ERR_REQUIRE_CYCLE_MODULE` (`evaluateSyncJob` looks at the loading record before the finished import).

## Sketch

One entry per file, three states: linked, with its module chosen (the exports of a loaded, still visible
`require.cache` entry; names are read at evaluation) → executing (`import()` joins it, a synchronous
importer gets the cycle error, only the owner fills the namespace) → loaded. Reviewers tried the first
two states in scratch copies: 1 and 2 then match Node.

After PR #1232: it already keys the ES view by URL (`moduleKey`), so the states belong to that entry, not
to a second table beside it. 4 also needs `loader.ts`: the main's run must not be an import job.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)

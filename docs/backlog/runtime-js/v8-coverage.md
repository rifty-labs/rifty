---
area: runtime-js
status: draft
title: "Coverage of a program: what `c8` and `node --experimental-test-coverage` ask of V8"
created: 2026-12-28
why: a project whose `npm test` is `c8 node --test` runs no test at all, and `node --test --experimental-test-coverage` runs them and exits 1
user_story: As a developer whose `npm test` measures coverage, I want the tests to run and the table to print, but today `c8 node --test` ends before the first test
sources: [docs/public/compat/test.md, docs/public/compat/process.md, docs/public/compat/vitest.md]
code: [packages/runtime-js/src/builtins/node-test/node-test.ts]
---

## Context

Node 24.16.0 against rifty, Chromium with and without COI, 2026-12-28; a project whose one test passes:

| Command | Node | rifty |
|---|---|---|
| `c8 node --test test/plain.test.js` (c8 12.0.0) | the report and c8's table, exit code 0 | `NotImplementedError: Not implemented: NODE_V8_COVERAGE (V8 coverage is unavailable here, run without c8)`, no test runs, 1 |
| `node --test --experimental-test-coverage test/plain.test.js` | the report with `start of coverage report`, 0 | the tests pass, `Warning: Code coverage could not be enabled. NotImplementedError: …`, 1 |
| `run({ coverage: true })` | as the option | as the option |

What they ask:

- **`c8`** sets `NODE_V8_COVERAGE=<dir>` for the command and reads that directory when it has ended. Every Node
  process under it writes `coverage-<pid>-<time>-<n>.json` as it exits: `{ result, timestamp }`, `result` being
  V8's `Profiler.takePreciseCoverage`: for each script `{ scriptId, url, functions: [{ functionName,
  isBlockCoverage, ranges: [{ startOffset, endOffset, count }] }] }`, offsets in the file's own text.
- **`node:test`** (`lib/internal/test_runner/coverage.js`) makes a directory of its own, names it in
  `NODE_V8_COVERAGE` for the files' processes, and makes its table of the same JSON.
- **`v8.takeCoverage()`, `v8.stopCoverage()`** write that JSON on demand. `@vitest/coverage-v8` asks an
  `inspector.Session` for `Profiler.startPreciseCoverage` and `takePreciseCoverage`.

A page has no `Profiler` domain. Counters put into the source would have to give V8's ranges at the source's
offsets, beside the loader's own insertions (ADR-0636).

## Direction

One source of V8's coverage JSON for all of them, not a refusal for good (manager, 2026-12-28). The prototype is
with the author of #1916: `inspector.Session` for Vitest first, then `NODE_V8_COVERAGE` for `c8` and `node:test`.

Measured by that author, not repeated here:

- `main` 807111db0c, Chromium with COI; Node 24.16.0 passes all three. Each exits 1: Vitest 4.1.12 with
  `@vitest/coverage-v8`, its default (`inspector/promises.Session`, no test starts); `jest --coverageProvider=v8`
  (`You need to call collectV8Coverage first`); `c8 mocha` (`NODE_V8_COVERAGE`). jest with Babel and Vitest with
  istanbul print Node's table.
- 600 public JS/TS repositories, 395 with an `npm test`: V8 coverage is asked by `npm test` itself in 6, by some
  script in 51 (Vitest 39, c8 6, jest 3, `--experimental-test-coverage` 3). A lower bound: packages inside 75
  monorepos were not read.
- Counters in the source plus V8's rules (positions of `parser-base.h`, passes of `debug-coverage.cc`), run in
  Node: ranges and counts of `Profiler.takePreciseCoverage` for 17 912 of 17 923 functions (acorn,
  `@babel/parser`, js-yaml, source-map-js, TypeScript). Not tried: rifty itself, ES modules, class fields, `?.`,
  function names, `vm`, workers.
- Cost: text ×1.16; acorn's parse 4.5 → 7 ms (40 ms under V8's own coverage).

---
area: runtime-js
status: draft
title: "`node --test --experimental-test-coverage`: the table of `node:test`"
created: 2026-12-28
why: `node --test --experimental-test-coverage` runs the tests, prints no table and exits 1
user_story: As a developer whose `npm test` is `node --test --experimental-test-coverage`, I want its table and exit code 0, but today the tests pass and the command exits 1
sources: [docs/public/compat/test.md, docs/public/compat/process.md, docs/adr/runtime-js/0738-v8-s-coverage-is-counters-in-the-module-s-text-and-v8-s-own-rules-for-ranges.md]
code: [packages/runtime-js/src/builtins/node-test/node-test.ts]
---

## Context

Node 24.16.0 against rifty, Chromium with and without COI, 2026-12-28; a project whose one test passes:

| Command | Node | rifty |
|---|---|---|
| `node --test --experimental-test-coverage test/plain.test.js` | the report with `start of coverage report`, 0 | the tests pass, `Warning: Code coverage could not be enabled. NotImplementedError: …`, 1 |
| `run({ coverage: true })` | as the option | as the option |

`lib/internal/test_runner/coverage.js` makes a directory of its own, names it in `NODE_V8_COVERAGE` for the files'
processes, and makes its table of the JSON they write there. That JSON is here (ADR-0738 §6, `c8 node --test`
prints c8's table); the module is not among those `tools/publishing/generate-node-test.mjs` takes.

Of 600 public JS/TS repositories, 395 with an `npm test`, 3 ask for it by some script (by hand, 2026-12-28; packages
inside 75 monorepos were not read).

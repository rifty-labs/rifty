---
area: npm-client
status: draft
title: sass-embedded reports errors, and its legacy API answers, as the native package does
created: 2026-12-29
why: the text of a Sass error differs from Node's wherever it names a file of the project, a missing stylesheet is no `sass.Exception`, and `renderSync` writes another source map; a tool that parses or tests these sees something else
sources: [ADR-0344, docs/public/compat/sass-embedded.md]
code: [tools/shadow-registry/src/internal/catalog-source.ts, tools/shadow-registry/src/test-sass-contract-probe.ts]
---

## Context

Found 2026-12-29 with `sass.compile('src/app.scss')`, an error in a mixin of `src/_p.scss`; Node v24.16.0, Linux x64,
native `sass-embedded` 1.77.8, 1.85.1, 1.97.3, 1.100.0, 1.108.2, 1.109.0 and 2.3.0 alike:

| | native | facade |
|---|---|---|
| `error.message`, a warning's `stack` | `../../../../src/_p.scss 1:21  bad()` | `src/_p.scss 1:21  bad()` |
| `error.sassStack`, first frame | `../../../../src/_p.scss` | `/project/src/_p.scss` |
| first line of `error.stack` | `Error: Error: Undefined variable.` | `Error: Undefined variable.` |

The native compiler is a child whose cwd is its own `node_modules/sass-embedded-<platform>/dart-sass/src`, and Dart
writes a path from there, or the absolute one where that has fewer parts (`/tmp/x.scss`). Locations are padded to the
longest path. `absoluteFirstFrame` of the facade makes the first frame absolute and leaves the others: the transcripts
it was measured on have their file outside the project (`/contract/compiler.scss`), where both spell it absolute. CSS,
source maps, `loadedUrls`, `span` and `sassMessage` are equal.

Also differ (review of #2050, same Node, 60 calls on ten versions):

| call | native | facade |
|---|---|---|
| `compile('missing.scss')`, 1.90.0 and later | `sass.Exception` with `span.url` | an error with an empty `name`, not `instanceof sass.Exception` |
| an error thrown by a custom function or an importer | `Error: mine` | `mine` |
| `renderSync({ file, outFile, sourceMap: true })` | `sources: ["../src/app.scss"]` | `sources: ["file:///…/src/app.scss"]` |
| `renderSync` of a missing file | `status` 1, `file`, `line` | `status` 3 without them |
| a warning of `renderSync` with a `logger` that has no `warn` | `- 1:1`, `Deprecation` | `stdin 1:1`, `DEPRECATION WARNING` |
| a function that returns `SassCalculation.calc(new CalculationOperation(…))`, 1.77.8 and 1.90.0 | `calc(1px + 2%)` | `TypeError`; from 1.100.0 equal |

Without a `logger` Sass writes the warnings to stderr itself, so the facade does not see them; what the native one
writes there was not compared.

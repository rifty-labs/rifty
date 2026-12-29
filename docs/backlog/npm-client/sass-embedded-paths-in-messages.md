---
area: npm-client
status: draft
title: sass-embedded names a project's file in messages as the native package does
created: 2026-12-29
why: the text of a Sass error or warning differs from Node's wherever it names a file of the project; a test or tool that compares or parses that text sees another path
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

Without a `logger` Sass writes the warnings to stderr itself, so the facade does not see them; what the native one
writes there was not compared.

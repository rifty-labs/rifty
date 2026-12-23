---
area: perf
status: draft
title: "Does the Function-routing prefilter's `\\bObject\\b` cost measurable CJS load time?"
created: 2026-12-23
why: the raw-text gate before the CJS Function-routing acorn pass also matches `Object`; whether that costs load time worth recovering, and whether `Object` can leave it soundly, is unmeasured
sources: [ADR-0171, ADR-0444, docs/backlog/runtime-js/function-routing-prefilter-escaped-identifiers.md, docs/backlog/runtime-js/function-constructor-exhaustive-metaprogramming-ceiling.md]
code: [packages/runtime-js/src/module-loader/cjs.ts, packages/runtime-js/src/module-loader/esm.ts]
---

## Context

Noted during the ESM transform store PR (ADR-0631), out of its scope.
`functionRoutingAnalysisToken` (`cjs.ts:178`, twin in `esm.ts:56`) decides
whether `rewriteCjsFunctionConstructorReferences` parses a CJS source with
acorn. One of its alternatives is `\bObject\b`.

Probe 2026-12-23, Node v24.16.0, regex over every `.js`/`.cjs` file under
`tests/node_modules/pnpm/dist/node_modules` (pnpm 11.5.2, 286 files):

```
full token          : 193 files match, 1 711 444 chars
token without Object: 153 files match, 1 636 414 chars
```

`Object` occurs in 115 of the 286; it alone admits 40 files / ~75 K chars of
the 1.71 M — a small share, and an upper bound: the sample mixes ESM packages
(`minipass`, `fdir`, `isexe`, `tinyglobby`; there the gate skips a walk of an
already parsed tree, not a parse) and packages pnpm never loads
(`@reflink/*-darwin/win32`, `node-gyp`). Not measured: time of the guarded pass
per module, other workloads (express, vite), and whether `Object` is
load-bearing for soundness (ADR-0444 routes through `Object.defineProperty` /
`Object.assign` with no other token).

## Question

Is the guarded pass a measurable share of CJS load time in a real command
(`pnpm add express`, `npm install`), and can the prefilter drop or narrow
`Object` without letting a known Function escape through (ADR-0444 rows)?
Owner runtime-js (module-loader). Trigger: a CJS load profile that shows the
guard pass, or the next guard unit.

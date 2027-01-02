---
area: perf
status: draft
title: remaining plain acorn.parse sites are quadratic in the names one scope declares
created: 2026-12-23
why: acorn's `pp$3.declareName` and `checkLocalExport` search a scope's names by `indexOf`; `node:vm`'s engine and `AsyncParser` (ESM/CJS/script-rewrite) now use `LinearParser`, leaving only secondary/error-path `acorn.parse` sites quadratic on huge single-scope files
sources: [PR #1070 review (ADR-0631), measured 2026-12-23, https://github.com/rifty-labs/rifty/issues/2199]
code: [packages/runtime-js/src/module-loader/esm-ast.ts, packages/runtime-js/src/module-loader/async-context-rewrite.ts, packages/runtime-js/src/builtins/vm/acorn-parse.ts]
---

## Context

Finding, pre-existing on main (not from ADR-0631). `transformEsm` over a module of `n` lines
`export const v<i> = <i>;`: doubling `n` multiplies time by 2.95–4.61× (one run per cell).

Probe: Node v24.16.0, `node --import tsx probe.ts` from the repo root, one call per `n` of
`transformEsm(Array.from({ length: n }, (_, i) => \`export const v${i} = ${i};\`).join('\n'), '/m.mjs')`,
imported from `packages/runtime-js/src/module-loader/esm-ast.ts`:

| n | main a20582437 | t3/speed-esm-transform-store e935455f6 |
|---|---|---|
| 5 000 | 238 ms | 169 ms |
| 10 000 | 884 ms | 572 ms |
| 20 000 | 2 607 ms | 2 404 ms |
| 40 000 | 12 023 ms | 7 828 ms |

One cold run per cell, no warmup; script not committed. The column gap is run-to-run noise: a branch
re-run gave 234–252 / 941–968 / 2511–2522 ms at 5k/10k/20k. Control: `n` plain `const` lines gave
56/147/474 ms, also superlinear.

Real-world reach unmeasured: no user package with this shape has been found yet; generated barrels are a
guess, not probed.

The pass (2026-12-31, #2199): the parse. `transformEsm` of 20 000 `export const` lines (main 7b613412fa,
Node 24.16, `node --import tsx`, one cold run; 5k/10k/20k = 202/728/1586 ms): CPU profile 1827 ms self in
acorn 8.16 `pp$3.declareName`, which for each `let`/`const`/`class` runs `indexOf` over the scope's
`lexical`, `functions` and `var` arrays (`acorn.mjs` ~3802). Same in `node:vm`'s rewrite engine
(`scope-engine.test.ts › sizes`, flake #2199): N = 5k…80k `const` in one block 41/103/320/1728/7319 ms,
1507 of 1838 ms at 40k in `declareName`. acorn 8.19.2 (npm, 2026-12-11) has the same code.

Fixed for `node:vm`'s engine and `AsyncParser` (ESM `esm-ast.ts`, CJS `cjs.ts`, `script-rewrite.ts`,
`function-import-routing.ts`, and `node:vm`'s `rewriteScript`) via `internal/linear-acorn.ts`
(`LinearParser`: once a scope passes 64 names, `declareName` and `checkLocalExport` look up names in
O(1) via a `Map`, keeping acorn's arrays and duplicate-declaration checks; `acorn-parse.test.ts` +
`esm-transform-hotpath.test.ts`). Remaining plain `acorn.parse` sites, read in code, not run:

- whole-source plain `acorn.parse`: `import-attributes.ts:27` (ESM with `with {`), `esm-unsettled-report.ts:46`
  (unsettled TLA warning), `node-eval-error.ts:17` (`-e`/stdin), `source-place.ts:44` (syntax-error
  caret placement), `direct-eval-import.ts:33` (static direct-`eval` string with `import()`),
  `resolver-profile.ts:160` (string compilation off), `fatal-source.ts`, `source-maps/mapping-url.ts:36`,
  `--check` (`internal/node-options/check-syntax.ts` with `module-loader/check-syntax.ts`'s `Parser`);
- under coverage only: `v8-coverage/ranges.ts:60`, `node-members` (`planCoverage`).

Remaining heaviest user case: a large generated ESM bundle with tens of thousands of top-level
`const`/`let`/`class` that also triggers one of the secondary plain `acorn.parse` paths above (e.g.
`with {` import attributes, `--check`, coverage, or syntax-error caret reporting).

## Question

Which loader parses pay N² on a real npm package or bundle, and how much end to end against Node?

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)

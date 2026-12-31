---
area: perf
status: draft
title: acorn's parse is quadratic in the names one scope declares, so module code with many top-level `const`s transforms in N²
created: 2026-12-23
why: a module of 20 000–40 000 `export const` lines takes 2.4–12 s to transform (Node 24, one run each); acorn's `pp$3.declareName` searches a scope's names by `indexOf`, and every rifty parse but `node:vm`'s engine is acorn's own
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

Fixed for the engine's own parse of `node:vm` only: `builtins/vm/acorn-parse.ts` (`Parser.extend`, the
names of a scope past 64 found through a `Set`, acorn's arrays and checks kept; differential suite
`acorn-parse.test.ts`); 80k there 7.3 s → 0.34 s. Still acorn's own search, read in code, not run:

- module code through `AsyncParser` (`module-loader/async-context-rewrite.ts:92`): ESM `esm-ast.ts:167`,
  CJS `cjs.ts:158` (only when the source has `async`/`await`/`Function`/`eval`), run-time text
  `script-rewrite.ts:51`, `new Function` text `function-import-routing.ts:83`;
- a `node:vm` script with `async`, `await` or `import()`: `rewriteScript` (`vm/index.ts:221`,
  `vm/scope-engine.ts:149`, `:259`) parses it through `AsyncParser` before the engine — the quadratic path
  `node:vm` keeps;
- whole-source plain `acorn.parse`: `import-attributes.ts:27` (ESM with `with {`), `esm-unsettled-report.ts:46`
  (unsettled TLA warning), `node-eval-error.ts:17` (`-e`/stdin), `resolver-profile.ts:160` (string
  compilation off), `fatal-source.ts`, `source-maps/mapping-url.ts:36`, `--check`
  (`internal/node-options/check-syntax.ts` with `module-loader/check-syntax.ts`'s `Parser`);
- under coverage only: `v8-coverage/ranges.ts:60`, `node-members` (`planCoverage`).

Heaviest user case: a large generated ESM bundle with tens of thousands of top-level `const`/`let`/`class`
in its one module scope, paid on its first load per loader generation (ADR-0631 reuses the plan of a
≥ 64 KiB file from the second process on).

## Question

Which loader parses pay N² on a real npm package or bundle, and how much end to end against Node?

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)

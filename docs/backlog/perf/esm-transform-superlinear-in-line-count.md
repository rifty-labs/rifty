---
area: perf
status: draft
title: ESM transform time grows superlinearly with the number of `export const` lines in a module
created: 2026-12-23
why: a module of 20 000–40 000 `export const` lines takes 2.4–12 s to transform (Node 24, one run each); main shows it too
sources: [PR #1070 review (ADR-0631), measured 2026-12-23]
code: [packages/runtime-js/src/module-loader/esm-ast.ts]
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
guess, not probed. Which pass is superlinear is not located.

## Question

Which step of `transformEsm` (parse, export collection, edit application, rendering) scales
superlinearly with `n`, how much of it the `export` keyword adds, and does a real npm package hit it at a
size a user notices?

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)

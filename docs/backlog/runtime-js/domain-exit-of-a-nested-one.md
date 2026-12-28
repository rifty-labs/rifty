---
area: runtime-js
status: draft
title: "`domain.exit()` of a domain entered several times leaves the one Node leaves"
created: 2026-12-27
why: a program that enters domains by hand, unevenly, goes on in another domain than in Node, whose handler gets its errors
sources: ["PR #1783, 2026-12-27"]
code: [packages/runtime-js/src/builtins/node-domain/domain-context.ts]
---

## Context

Random programs of `tools/node-parity-runner/cases/domain/domain-programs.ts`, 60 steps, seeds 20 to 94 against Node
24.16.0, `main` 3b8d00bf9f and PR #1783 the same: 71 match, 20, 42, 67 and 90 do not. Each parts at an explicit
`exit()` while the domain is on the stack more than once:

| seed | Node after `exit()` | rifty |
|---|---|---|
| 20 | `c`, stack `[c]` | none |
| 42 | `d`, `[d]` | none |
| 67 | `b`, `[c,a,b]` | `a`, `[c,a]` |
| 90 | `d`, `[c,d]` | `c`, `[c]` |

## Next

RED first: seed 20 in `domain/random-programs.case.ts`, then the shortest program that parts.

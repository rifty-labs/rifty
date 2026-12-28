---
area: toolchain-build
status: draft
title: No check reads the types of `tests/**`
created: 2026-12-27
why: A renamed export breaks a browser fixture, and only a probe or the merge queue says so
sources: [https://github.com/rifty-labs/rifty/pull/1838]
code: [package.json, tsconfig.json]
---

## Context

`pnpm typecheck` runs each package's own `tsc`. The root `tsconfig.json` includes `tests/**`, and
nothing runs it: `tests/no-coi/fixtures/no-coi-without-zlib-child.ts` imported `watchOpenPorts` after
#1838 had removed it, `pr:check` passed 60 of 60, and the probe's `no-coi-chromium` was red.

`npx tsc --noEmit -p tsconfig.json` on 2026-12-27 (#1838 over 85361ecd38): 528 errors, 399 of them in
`tests/**` (`browser-unit` 167, `conformance` 89, `integration` 75, `no-coi` 52), the rest in
`packages/*/tests` and `tools/*`. Most often TS7006 (63), TS2345 (62), TS2339 (46).

## Question

Fix them all, or a gate for the ones that break at run time (TS2305, TS2307, TS2724) first?

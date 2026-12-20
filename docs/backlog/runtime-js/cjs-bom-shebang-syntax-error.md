---
area: runtime-js
status: draft
title: "A CommonJS file starting with a BOM then a shebang fails to compile as in Node"
created: 2026-11-22
why: a BOM followed by `#!` runs in rifty; Node throws SyntaxError
sources: [PR-421-external-review-round-1]
code: [packages/runtime-js/src/module-loader/cjs.ts]
---

## Context

Node strips the BOM, then a hashbang is only valid at offset 0; rifty strips both. Found by the PR #421 external review (round 1, Node v24.16.0), not in the corpus of
ADR-0571; not reproduced by this capture beyond the reviewer's run.

Reproduced 2026-12-20 (PR #971 review r2, Node v24.16.0 `SyntaxError: Invalid or unexpected token`;
rifty `createModuleLoader`): `require` of a typeless `x.js` holding `\uFEFF#!/usr/bin/env node\nexport
const x=42` runs it (syntax detection reads the BOM- and shebang-stripped source, finds ESM); since
#971 an extensionless file takes the same path (on main it failed as CommonJS, as in Node).

## Challenge

challenge: 2026-11-22 — finding capture; no premise critic (README §Challenge)

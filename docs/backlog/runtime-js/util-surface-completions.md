---
area: runtime-js
status: draft
title: node:util pure-JS surface completions
created: 2026-06-20
why: Batch of node:util methods absent from default export — all pure-JS (no platform dep), several reuse existing machinery (util.deprecate, os errno table).
user_story: As a CLI author, I want util.convertProcessSignalToExitCode and the transferable abort members, but today they are missing from util.ts → real Node CLIs throw / divergent
sources: [docs/research/node-parity-gaps-unbacklogged-2026-06-20.md §5]
code: [packages/runtime-js/src/builtins/util.ts, packages/runtime-js/src/builtins/os.ts, packages/runtime-js/src/builtins/process.ts]
---

## Context

All pure-JS, no platform dep. `process.stdout.isTTY=false` (process.ts:102) → color-gating off by default, Node-faithful for non-TTY.

| Feature · since | Real path | Anchor / fidelity |
|---|---|---|
| styleText v20.12/v22 + stripVTControlCharacters v16.11 | ✅ landed for package-tooling: ANSI SGR table, format validation, stream color gating, Node-shaped `validateStream` edge cases, `none` no-op, and ANSI stripping are covered in `tests/conformance/builtins/util.test.ts` | shipped |
| isDeepStrictEqual v9 | ✅ landed for package-tooling: strict Map/Set/typed-array-aware comparison is covered in `tests/conformance/builtins/util.test.ts` | shipped |
| parseEnv v21.7 | ✅ landed for Vite 8: Node 24 byte-order, UTF-8, multiline-quoted, export-prefix, comment, malformed-input, and ordinary-result-object semantics are parity-pinned | shipped |
| getCallSites v22.9 | ✅ landed 2026-12-28: parity `util/get-call-sites` | shipped |
| `transferableAbortSignal`, `transferableAbortController` | `NotImplementedError` by name since 2026-12-28 | low |
| `convertProcessSignalToExitCode`, `setTraceSigInt`, `_errnoException`, `_exceptionWithHostPort` | read `undefined` (compat modules.md) | low |

`util.inspect` is Node's own since ADR-0663.

## Options or Next

Parity-first, per-feature promotable. Per feature: failing parity test (real Node oracle) → implement → matrix ❌→✅. Left: the last row. `getCallSites`, `styleText`, `stripVTControlCharacters`, `isDeepStrictEqual`, `parseEnv` and `parseArgs` are no longer part of this remaining backlog surface.

## Reversibility

REVERSIBLE — recorded in this backlog item. Each landed method = additive public API on util default export.

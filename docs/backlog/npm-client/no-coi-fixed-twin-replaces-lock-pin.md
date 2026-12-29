---
area: npm-client
status: draft
title: Without COI an npm lock's lightningcss pin is installed as 1.32.0
created: 2026-12-08
why: the no-COI recipe substitutes one twin version, so an npm lock pinning another version in range installs a different version than npm does, a "needs exact X@V" ceiling (AGENTS.md §Fidelity)
user_story: As a developer opening a project with its npm lock in a no-COI browser, I want `npm ci` to give me the lightningcss my lock pins, but today it installs 1.32.0 or refuses
sources: [docs/public/compat/lightningcss.md, docs/adr/npm-client/0543-resolve-coi-esbuild-ranges-to-unmodified-upstream-node-twins.md, docs/adr/npm-client/0361-lock-replay-admits-the-attested-recipe-pin-request-admission-unchanged.md, packages/npm-client/src/installer-npm-lock-trigger-pin.contract.test.ts]
code: [packages/npm-client/src/install-tree.ts, tools/shadow-registry/src/internal/catalog-source.ts]
---

## Context

- In `tests/registry-locks/nocoi-vite8` npm pinned 1.33.0 (Vite 8.0.16 asks `^1.32.0`) and the replay installed 1.32.0.
- `^1.33.0` is refused: `Not implemented: lightningcss.version`. Of 13 real projects (2026-12-29) this stops three.js,
  pdf.js, reveal.js, MCP servers and apollo-server.
- That refusal is also the only one that names why Vite 8 does not run without COI
  (`rolldown-wasm-shared-memory-ceiling`): installed alone, `vite` prints an
  error and hangs.

esbuild had the same ceiling; since 2026-12-29 it takes the requested version (ADR-0543). The manager took the same for
lightningcss, with rolldown's start without COI ending by name and exit code 1 in the same PR.

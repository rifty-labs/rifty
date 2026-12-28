---
area: npm-client
status: draft
title: Without COI `npm install` refuses esbuild `^0.21.3` and `^0.25.0` (Vite 5 and 6)
created: 2026-12-27
why: the no-COI recipe has one esbuild, 0.28.0, so a project on Vite 5 or 6, or on Vitest 2, does not install; with COI the ranges resolve to upstream twins (ADR-0543)
user_story: As a developer opening a Vite 6 project without cross-origin isolation, I want `npm install` to work, but today it stops at `Not implemented: esbuild.version`
sources: [docs/adr/npm-client/0543-resolve-coi-esbuild-ranges-to-unmodified-upstream-node-twins.md, docs/public/compat/esbuild-js-api.md, docs/backlog/npm-client/no-coi-fixed-twin-replaces-lock-pin.md]
code: [tools/shadow-registry/src/internal/catalog-source.ts]
---

## Context

Chromium, no COI, `main` `a15f96105c`, live registry, 2026-12-27: `npm install` exits 1 for

- vitest 3.2.7 + `vite ^6`: `esbuild.version (no-COI esbuild@^0.25.0 refused: substitutes esbuild@0.28.0; admission rule semver-admits)`;
- vitest 3.2.7 + `vite ^5`, vitest 2 (its own Vite 5): the same with `esbuild@^0.21.3`.

Vite 7 (`^0.27.0 || ^0.28.0`) installs. The same fixed version is the subject of
`no-coi-fixed-twin-replaces-lock-pin`: one recipe that follows the range would close both.

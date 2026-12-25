---
area: npm-client
status: draft
title: TypeScript reads a nested esbuild twin's declarations from another version
created: 2026-12-24
why: the package.json rifty writes for `esbuild` names `../esbuild-wasm/lib/main.d.ts`; with another `esbuild-wasm` beside it, its own twin is one level below
sources: [PR #1410 review]
code: [tools/shadow-registry/src/internal/catalog-source.ts]
---

## Context

`{"esbuild": "0.28.0", "esbuild-wasm": "0.21.5"}`: the twin 0.28.0 goes to
`node_modules/esbuild/node_modules/esbuild-wasm`. The code runs on it (`require`), the types are those
of 0.21.5. Before ADR-0665 such a project was refused. `types` needs a file that imports
`esbuild-wasm` by name; that is another recipe digest, so every recorded lock and preset with it.

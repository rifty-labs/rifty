---
area: npm-client
status: draft
title: A napi-rs package whose published WASI binding is not in its `optionalDependencies` installs without any binding
created: 2026-12-27
why: "newer napi-rs releases stop listing their `*-wasm32-wasi` package, so rifty installs no binding and `oxc-parser` ends Storybook, knip and UnoCSS at start"
user_story: As a developer with a Storybook project, I want `npm run storybook` to start as in Node, but today it exits with `Cannot find native binding`
sources: [docs/backlog/npm-client/jest-30-native-resolver.md, docs/public/compat/incompatible-packages.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench", npm registry 2026-12-27]
code: [packages/npm-client/src/native-gate.ts]
---

## Context

`npm install` (`--legacy-peer-deps` for the UnoCSS project) exits 0 in both. Then, Node v24.16.0 / rifty:

| Program | Command | Node | rifty |
|---|---|---|---|
| Storybook 11.1.0, react-vite (`oxc-parser` 0.159.0) | `storybook build`, `storybook dev -p 6006` | exit 0; serves | exit 1 |
| Vue 3.5.48 with UnoCSS 66.15.0 (through `@unocss/transformer-attributify-jsx`, `oxc-parser` 0.153.0) | `vite build`, `vite` | exit 0; serves | exit 1 |
| knip 6.58.0 (`oxc-parser` 0.162.0) | `npx knip` | its report | exit 1, no report |
| `@node-rs/argon2` 2.2.2, `@node-rs/bcrypt` 2.0.0 | `node main.js` | loads | exit 1 |

Every one says `Cannot find native binding`; `oxc-parser` in full:

```
Error: Cannot find native binding. npm has a bug related to optional dependencies …
    at …/oxc-parser/src-js/bindings.js:762:19
  cause: Error: Cannot find module '@oxc-parser/binding-wasm32-wasip1'
    cause: Error: Cannot find module '@oxc-parser/binding-wasm32-wasi'
```

The binding is on npm at the same version; the package does not name it, so npm on Linux and rifty both
skip it, and Linux has a native one. A package that lists it works: `oxc-resolver` 11.25.1,
`rolldown`, `oxc-parser` 0.141.0 (under nitro). Manifests in the registry:

| Package | Lists its WASI binding | Stopped in | Binding at `latest` |
|---|---|---|---|
| `oxc-parser` | 0.56.2 | 0.143.0 | `@oxc-parser/binding-wasm32-wasi`, `…-wasip1` 0.164.0 |
| `@node-rs/argon2` | 1.6.0 | 2.1.0 | `@node-rs/argon2-wasm32-wasi` 2.2.2 |
| `@node-rs/bcrypt` | 1.8.0 | 1.10.8 | `@node-rs/bcrypt-wasm32-wasi` 2.0.0 |
| `unrs-resolver` (jest 30: `npm-client/jest-30-native-resolver`) | 1.3.0 | 1.13.0 | `@unrs/resolver-binding-wasm32-wasi` |

Installing it by hand is enough for `oxc-parser`:

```
npm install --legacy-peer-deps @oxc-parser/binding-wasm32-wasi@$(node -p "require('oxc-parser/package.json').version")
```

Then `parseSync` parses TypeScript, the Vue project builds and serves, `storybook dev` serves;
`storybook build` stops later, at `process.constrainedMemory is not a function` (not this item).
The line also puts the binding in the project's `package.json`. Not tried: the `@node-rs` bindings.

No WASI package on npm (404): `@oxlint/binding-wasm32-wasi`, `@napi-rs/canvas-wasm32-wasi`; those stay
native-only. `@swc/core` 1.16.32 (`Failed to load native binding`) lists none and has a separate
`@swc/wasm`; not tried.

Dedup: `jest-30-native-resolver` is one package of this class; `napi-rs-force-wasi-launch-env` and
`native-gate-cpu-negation-and-wasm-divergence` are other defects. No match in traps or §Declined concepts.

## Question

By what rule rifty finds the binding a package does not name: a list of known packages, or the
package's own loader or `napi` field. And what the lock and `npm ls` then show.

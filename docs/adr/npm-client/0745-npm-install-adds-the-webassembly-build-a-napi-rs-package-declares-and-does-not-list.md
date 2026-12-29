# ADR 0745: npm install adds the WebAssembly build a napi-rs package declares and does not list

Status: Accepted
Date: 2026-12

> TL;DR: a package whose own `napi.targets` names a WASI target gets `<napi.packageName ?? name>-wasm32-wasi` (or `-wasm32-wasip1`) at its own version beside it, as if it listed it; package-lock.json stays npm's.

## Context

napi-rs packages publish one package per platform and a WebAssembly build beside them. Since mid-2026
the newer ones leave that build out of `optionalDependencies` (`oxc-parser` 0.143, `@node-rs/argon2` 2.1,
`unrs-resolver` 1.13, `rolldown` 1.2.2–1.2.18), so npm installs none, and here nothing else can load:
`Cannot find native binding`. It stopped Storybook 11, UnoCSS 66 and knip 6. Of 15 such packages at
`latest` (npm, 2026-12-29) 14 have the build on npm under that name; `nx` declares one it never published.

## Decision

- **The package says it.** `package.json` in the installed tarball: `napi.targets` and `napi.packageName`,
  the names by napi-rs's own rule. No list of packages. A build the package lists, or the project has
  beside it, is npm's matter.
- **Which.** The one with threads (`-wasm32-wasi`) with cross-origin isolation; without it the one
  without threads (`-wasm32-wasip1`) where there is one.
- **How.** npm places it: a second pass over the finished tree, the edge written into the lock Arborist
  reads. What stands stays (`held`; under `npm ci` as the lock has it). The pass is an attempt: its peer
  conflicts are neither told nor fatal (published builds pin an `@emnapi/core` their own runtime's peer
  range refuses), and if it fails the project installs as npm has it, with a warning.
- **package-lock.json is of the first pass**, byte for byte npm's. People commit it; an edge the package
  does not have would also bring 3 MB to every Linux install. `node_modules/.package-lock.json` has the
  builds: a later install takes them, and what they need, from there without asking npm, while each still
  has its place beside the lock. Its `rifty` field has those npm lacks: not asked for again until the tree
  changes. `npm ci` asks each time.
- **No install script** of a build or of what it needs runs: `npm ci` runs nothing the lock does not name.
- **Said.** One line for each build added; a warning with name and version where npm has none. The
  install ends 0, as npm's.

## Consequences

- (+) The same rule for `npm install`, `npm ci` and any later package of the kind.
- (−) `npm ls` marks the builds and what they need `extraneous` (exit 0), and `npm prune` would remove them.
- (−) A lock lane (ADR-0586) reads their packuments live: `tools/registry/metadata-allowlist.json`.
- Kill condition: none while npm knows no `wasm32` fallback for a platform without a native build.

Rejected: the edge in package-lock.json (above); a list of packages (each new one fails until it is on it);
the loader's own download at the first `require` (`napi-postinstall`, one package of the kind has it).

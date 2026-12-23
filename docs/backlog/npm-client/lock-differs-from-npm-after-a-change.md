---
area: npm-client
status: draft
title: When package.json changes, npm install writes a lock that differs from npm's, and real npm ci refuses some of them
created: 2026-12-23
why: rifty places packages as its walk meets them and records only what it installs, npm calculates the whole tree first; a lock changed in rifty can stop npm ci on the developer's machine and in CI
user_story: As a developer who runs npm install rollup@4.40.0 in rifty and commits package-lock.json, I want npm ci on Node to take it, but today it fails with EUSAGE Missing @rollup/rollup-…
sources: [PR #1016 review rounds 3 and 4, docs/adr/npm-client/0639-npm-owns-the-lock-s-packages-rifty-s-own-entries-go-to-rifty-packages.md]
code:
  - packages/npm-client/src/installer-lockfile-replay.ts
  - packages/npm-client/src/installer-walk.ts
---

## Context

Live registry, 2026-12-23, npm 11.21.3, Node 24.16.0, COI tier. Each row starts from npm's own lock
and changes package.json. A lock that matches package.json stays as npm wrote it.

| Before → change | rifty's `packages` against npm's | real `npm ci` |
|---|---|---|
| `rollup` 4.30.0 → 4.40.0 | no `@rollup/rollup-*` | `Missing: @rollup/rollup-android-arm-eabi@4.40.0` |
| `@biomejs/biome` 2.0.0 → 2.1.0 | no `@biomejs/cli-*` | `Missing: @biomejs/cli-darwin-arm64@2.1.0` |
| `ms` → + `sass-embedded@1.100.0` | 49 entries less: its dependencies, platform packages, `@parcel/watcher-*` | `Missing: @bufbuild/protobuf@2.17.0` |
| `ms` → + `vite@7.3.6`; `vite` 7.1.12 → 7.3.6 | no new `@esbuild/*`, `@rollup/rollup-*` | `Missing: @esbuild/aix-ppc64@0.28.2` |
| `vite@7.3.6` → + `esbuild@0.25.12`; `vite@7.1.0` → + `esbuild@0.28.0` | no `@esbuild/*` of the added version | `Missing: @esbuild/aix-ppc64@0.25.12` |
| `@tailwindcss/postcss` 4.3.3 → 4.3.5 | no new `oxide-*`; bundled `@emnapi/*` keep the old versions | `Missing: @tailwindcss/oxide-android-arm64@4.3.5` |
| `jsonwebtoken@9.0.2`, `semver` 6.3.1 → latest | the nested `semver@7.8.6` stays, npm drops it | passes |
| `tsconfck@3.1.6`, `typescript` 5.9.3 → 6.0.3 | 5.9.3 goes under `tsconfck`, npm keeps none | passes |
| npm's lock, no change: `a` needs `lightningcss@1.33.0`, `b` needs `lightningcss-wasm@1.32.0` | 1.33.0 of the substitute takes the root, `b`'s 1.32.0 is recorded under `b` | passes |
| npm's lock, no change, `npm install`: `vite@7.1.0`, `esbuild-wasm@0.28.0` | `esbuild` 0.25.12 moves under `vite`, without `resolved` and `@esbuild/*` | passes; Vite's `esbuild` throws `MODULE_NOT_FOUND` |
| `npm install bcrypt`, also over the same version in npm's lock | `bcryptjs@3.0.3` in the entry of `bcrypt`, its dependencies go | `Invalid: lock file's bcryptjs@3.0.3 does not satisfy bcrypt@6.0.0` |
| no lock, `lightningcss@1.32.0` | no `lightningcss-*` | passes; `require('lightningcss')` throws `MODULE_NOT_FOUND` |

The same cause without a lock: `x` needs `y@^1.0.0`, the project pins `y@1.0.0`, and `y@1.1.0`
cannot be installed here (native, install script, 404). npm gives `x` the project's `y`; the walk
resolves the newest one and the install fails, naming `y@1.1.0`. Loud, nothing is written.

A package that bundles others (`@tailwindcss/oxide-wasm32-wasi`) also gets them installed from the
registry: extra copies.

`vite@8.0.16` → + `esbuild@0.28.0`: the next `npm install` rewrites `requestedRange` in rifty's own
trace (`0.28.0` → vite's peer range), once; `packages` stays.

Beside a substituted package its substitute asked for by name installs as the substitute does: `sass`
with `sass-embedded` has no `@parcel/watcher` (optional; its native parts do not run here). Where the
substitute is required and the recipe refuses it for a package only an optional dependency needs, one
order of package.json fails with the recipe's name and the other installs with a warning. Another
version of the substitute (`esbuild@0.28.0`, `esbuild-wasm@0.25.12`) is refused with
`EINSTALLPATHCONFLICT`.

rifty's own `npm ci` refuses such a lock too: npm's lock of `vite@7.1.0`, then
`npm install -D rollup@4.40.0 && npm ci` ends in `Invalid: lock file's @rollup/rollup-darwin-x64@4.71.1
does not satisfy …@4.40.0`.

A lock edited by hand so that a bundled package of a substitute has `dependencies` is refused with
`EBROKENLOCK` after `node_modules` and the lock are written, not before.

An override of a substituted package does not reach the version the lock pins: `vite@7.1.0` with
`overrides: { esbuild: '0.28.0' }` over npm's lock installs 0.25.12, npm 0.28.0; the lock's pin is
matched against the range of Vite, not of the override (`lockedTriggerPin`).

Direction, decided 2026-12-23: npm's Arborist calculates the tree before any download, with the lock
as input; that replaces the walk's placement, so no row is patched there. See
`eddy-drops-existing-lock-pins.md`, `npm-11-peer-placement-authority.md`.

## Acceptance

- Each row: the lock's `packages` equals npm's, and real `npm ci` takes it.
- The project that pins `y@1.0.0` installs, with one `y`.
- rifty's `npm ci` over that lock installs a working tree; a second `npm install` changes nothing.
- A lock npm wrote for an unchanged package.json stays as it is, a peer out of its range included
  (`npm-real-projects.parity.test.ts`).

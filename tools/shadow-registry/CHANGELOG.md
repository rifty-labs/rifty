# Changelog — @riftydev/shadow-registry

- Without cross-origin isolation `tsx`, `node --import tsx`, `tsx watch`, `mocha --import=tsx` and `esbuild-register` run when the built-in npm installed them: esbuild's `transformSync`, `formatMessagesSync` and `analyzeMetafileSync` answer there as upstream's own process does; they were `NotImplementedError('worker_threads.Worker')`. The substitution catalog changes with it: `npm install` writes the trace of an earlier rifty's `package-lock.json` anew, versions kept; a dependency snapshot an earlier rifty made is refused by name: make it again.
- Internal: `self` in the `esbuild` stand-in is its own name for the global (ADR-0675).
- Twin catalogue: `typescript` `^7.1.2` → same-version `@typescript/typescript-wasip1-wasm` (`lib/tsc.js`, ADR-0614).
- `finalizeToolchainInstallFiles` and `planToolchainInstallFiles` read what is installed from `node_modules/.package-lock.json`, then from `package-lock.json`: after `npm ci` the lock may name `@emnapi/core` that is not there, and the install failed.
- `readInstalledLock` (`runtime/common`): that reading.
- **Breaking:** removed `bakedOverrides` and `OverrideMap`; of `InternalsShim`, `into` and `apiVersion` are gone and `companions` maps a package name to its version (`$version`: the trigger's own).
- `internalsShims.bcrypt`: `bcrypt.js` over `bcryptjs@3.0.3`.
- `check:snapshot-artifact-drift` reads snapshots with links and permission bits, and checks each substitution the snapshot's lock names by its directory.
- Repo tooling: `tools/untrace-lockfile.ts` is gone; an install writes the trace anew.
- `npm install rollup` with no version installs again: rollup 5, the registry's `latest` since 2026-12-22, was refused as `shadow-registry.rollup@5.2.1`. The install-time shim covers `^5.0.0`, the load-time twin (original npm and pnpm trees) too.
- **Breaking:** `runtime` and `runtime/common` no longer export `VITE_CONFIG_FILENAMES`, `DEFAULT_VITE8_CONFIG_PATH` and `DEFAULT_VITE8_CONFIG_JS`: Workbench adds no Vite config. The earlier config's bytes are in the Workbench changelog entry on the Vite 8 default.
- Imports io's `internal/primitives` where nothing in the chunk takes a stream value, so bundlers keep io in one file per stage (ADR-0620). Unchanged behavior.
- Take `@riftydev/vfs` values from `/internal`, which links no OPFS code: a no-COI owner without OPFS storage requests none.
- `planToolchainInstallFiles` takes any reader with `existsSync` and `readFileBytesSync` (`InstalledFilesReader`); it never wrote.
- Use exact-version esbuild browser twins, check fingerprints through 0.28.2 and admit newer 0.28 patches with a real CLI version check.
- Share browser package and entry checks with SDK startup while preserving the installed Rollup shim.
- Select the Rollup and Lightning CSS load-time rules for browser delivery and preserve the installed Rollup companion.
- Export data-only load-time WebAssembly twin catalogue (`TWIN_CATALOGUE`) from `@riftydev/shadow-registry/twins` for `esbuild` (`>=0.21.5 <0.29.0` → `esbuild-wasm`), `rollup` (`^4.2.0` → `@rollup/wasm-node`), and `lightningcss` (`^1.23.0` → `lightningcss-wasm`).
- `DEFAULT_VITE8_VERSION` is 8.4.1 (was 8.0.16). ADR-0592.
- `check:snapshot-artifact-drift` expects a range recipe's shim (the COI `lightningcss` twin) at the version the snapshot's lock applied, so a COI-baked snapshot checks.
- The `@napi-rs/wasm-runtime` 1.1.6 override (ADR-0336) is keyed on exact Vite 8.0.16, where it is proven, instead of on `DEFAULT_VITE8_VERSION`; today the same versions get it.
- New COI recipe `rifty.shadow-substitution.lightningcss.wasm.v1` (requested range → upstream `lightningcss-wasm`, evidence set `lightningcss-verified.json`: 1.32.0, 1.33.0). `rifty.shadow-substitution.lightningcss.v2` is now tiered no-COI. The catalog digest changes.
- Repo tooling: `tools/untrace-lockfile.ts` re-traces the repo's own traced locks after a catalog change. `tools/generate-lightningcss-native-oracle.ts` records the native lightningcss and Vite 8.4.1 oracles.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- No-COI esbuild alias selects upstream Node entry; ordinary preparation has a client-free export. COI generated client retained.

## [Unreleased]

- `dist/THIRD_PARTY_NOTICES.md` carries esbuild-wasm 0.28.0's MIT license and Go's BSD-3-Clause license (its embedded `wasm_exec.js`) for the generated esbuild runtime; was none.
- No-COI esbuild declares the installed twin's unchanged TypeScript declarations; mirror upstream's no-exports resolution shape for Node10, Node16, Bundler and the VFS language service.

- Load generated esbuild only on no-COI activation; reject legacy bindings in COI before import. COI Vite CLI has no version gate; stock Node differential and verified-version inventory own its claim.

- Define same-source tier compatibility centrally; bin placement and acquisition/version stay identical. Generate both host policy identities without an eager runtime hash import (ADR-0543).

- Add requested-range, tier-selected esbuild Node recipe (ADR-0543); retain the no-COI generated-client recipe. Catalog identity changes invalidate earlier traces; generated runtime bytes unchanged.

- The baked `bcrypt` substitution pins `bcryptjs@3.0.3` (the requested `bcrypt` range no longer reaches `bcryptjs`, whose newest is 3.0.3); the install still fails at the lock save (`npm-client/bcrypt-substitution-install`, compat ❌). `NAPI_RS_FORCE_WASI=1` launch preparation declared (ADR-0534).

- **Breaking:** Vite's bundled Chokidar root-watch and root-URL rewrites (`viteRootWatchPatchPolicy`, `viteRootUrlPatchPolicy`) and the runtime exports `planInstalledConsumerFiles`/`prepareInstalledConsumerFiles` are removed (ADR-0533, supersedes ADR-0433): installed Vite chunks are upstream bytes at every project root; the install-artifact recipe drops both entries.

- Removed `viteCliActionPatchPolicy`, its acquisition/validation paths and the Vite action keepalive admission (ADR-0530): installed `vite/dist/node/cli.js` is the upstream tarball member; the install-artifact recipe drops the policy.

- Include npm tar path layout in materialized install identity; retire authority of package-prefix-only extracted trees.


- Preserve Vite module URLs at project root `/`, restoring one React Refresh runtime and live component edits (ADR-0433).

- Forward optional adapter cwd/ref ownership through package entry preparation (ADR-0421).

- Bind reusable esbuild adapters to Node module-acquisition cwd and upstream request/context refs; preserve exact CJS identity and caught-error settlement (ADR-0421).

- Report unavailable runtime adapters at package use, preserving independent Node entry and strict explicit adapter activation; failed slots cannot expose a stale successful esbuild handle.

- Share read-only installed-file preparation planners and explicit filesystem selection across finalizers, snapshot producers and source readiness validation.

- Reuse an already-active esbuild adapter for the same filesystem and cwd after strict installed-byte validation; repeated install/open no longer restarts the service.

- Vite action preparation rejects a missing/non-callable host keepalive tracker before adapter startup or CLI execution; informational and unrelated entries remain valid without it.

- Own existing Vite/esbuild/emnapi runtime, patches, manifest and launch preparation through a closed runtime entry; data catalog stays separate (ADR-0384).

### Changed

- **One registry-twin byte carrier (ADR-0371).** The esbuild recipe now
  acquires exact `esbuild-wasm@0.28.0` with an empty dependency projection and
  a data-only adapter id. The catalog's runtime-asset schema and bytes/source
  metadata are removed; exact member size/hash remain executable source pins.

- The synthetic esbuild CommonJS shim declares upstream's static named-export
  surface, preserving native CJS/ESM namespace identities after installation.
- Snapshot drift validation now requires canonical v3 cache archives; the
  artifact gate verifies their exact shadow-replay SRI closure before accepting
  regenerated identities (ADR-0346).

- Sass closure oracle refreshed against the live registry (2026-09-30):
  `source-map-js` 1.2.1→1.2.2 (published upstream 2026-09-30 inside sass's
  `>=0.6.2 <2.0.0`), fixture tarball swapped with verified integrity/sha256; the
  sass-vite node-build oracle + package-lock fixture regenerated by the real
  Node run (also picks up esbuild 0.28.2, rollup 4.63.5, @bufbuild/protobuf
  2.16.0, nanoid 3.3.19, picomatch 4.0.7, postcss 8.5.28). Version pins in the
  npm-client installer contract test and the packument reference follow.

- Sass closure oracle refreshed against the live registry (2026-08-07):
  `readdirp` 5.0.0→5.1.1 (published upstream 2026-08-06 inside chokidar's
  `^5.0.0`), fixture tarball swapped with verified integrity/sha256; the
  sass-vite node-build oracle + package-lock fixture regenerated by the real
  Node run (also picks up nanoid 3.3.17, postcss 8.5.26). Version pins in the
  npm-client installer contract test follow.

- The builtin catalog now carries exact `sass-embedded@1.100.0` as an
  install-only facade over registry-acquired `sass@1.100.0`; direct CJS/ESM
  compile, initialized compiler lifecycle, importers, logging, errors, and Vite
  7 SCSS are pinned against Node, while direct construction, initialized
  compiler internal reflection, CLI/watch/types, and the async-importer
  deadlock remain explicit gaps (ADR-0344).
- Snapshot drift validation derives Vite package bytes through Workbench's
  final manifest normalizer, matching the bake authority byte-for-byte
  (ADR-0336).
- Builtin substitution recipes now use strict clone-safe schema 2: recipe data
  owns admission features, exact registry dependency projections, and
  user-visible bin maps; one deeply freezing codec admits the generated
  catalog before internal export (ADR-0328).
- Install-artifact identity now hashes only behavior-bearing policy fields
  (`schema`/`api`/`version`/`consumer`/`source`/`wasm`/`patches`); compat prose
  edits no longer invalidate deployed stamps or force snapshot rebakes. One-time
  identity flip; the accompanying rebake changed no package bytes or versions.
- Cold offline Vite 7 now restores the exact in-tree twin with zero registry
  requests; from-scratch acquisition retains the ordinary exact two requests.

- Builtin substitutions come from one generated, strict-decoded catalog with
  canonical catalog/recipe/file identities. Esbuild and LightningCSS use exact
  registry twins; binding data contains no runtime bytes.
- The retired esbuild baked redirect and `@esbuild/wasi-preview1` alias shim are
  removed from the public root tables. Shared catalog primitives live only at
  the declared `./internal` subpath.
- The parallel vendored WASIp1 carrier is retired: no checked-in esbuild blob,
  fetch script, transform wrapper, `./esbuild-binding`, or published
  `./esbuild-transform` export remains. Registry-acquired `esbuild-wasm` is the
  sole product runtime.
- Baked dependency snapshot ids are SHA-256 of the exact uncompressed
  serialized bytes; the drift gate rejects missing, malformed, or stale ids.
- Install-artifact identity now includes the exact Vite CLI patch policy, and
  snapshot drift checks prove every baked Vite CLI is patchable before accepting
  generated metadata.
- Alias shims declare the exact public API version they materialize, allowing
  npm-client to reject incompatible source ranges before applying a baked
  substitution.
- The generated compatibility matrix classifies every loud D4 esbuild API gap
  as unsupported (`❌`), matching its named `NotImplementedError`.
- Snapshot drift checking is read-only. Legacy metadata or current contract
  drift requires `pnpm snapshots:bake`; the former relabeling migrator is
  deleted.

- **Shim data restructured for install-time application (ADR-0188).** New `internalsShims`
  table keyed by the INSTALLED trigger package with package-relative file paths, a proven
  `range`, alias `into` (lightningcss import name), and `companions` (rollup →
  `@rollup/wasm-node`, same-version lockstep). Replaces the `/workspace`-path-keyed
  `browserShimFileSets`/`viteBrowserShimFiles`/`viteBuildShimFiles` exports (removed; the
  npm-client installer is now the only applier). The rollup dev empty-Program stub is deleted —
  ONE mode-independent `dist/native.js` always delegates to the real `@rollup/wasm-node` parser.

### Added

- A deterministic install-artifact identity hashes exact baked overrides,
  internals-shim bytes, esbuild policy, and generated-runtime output identity;
  the PR gate rejects a stale generated identity (ADR-0241).
- A machine-readable esbuild 0.28.0 derivation policy and exact-text patch
  engine pin all twelve ADR-0226/0242 mutation sites. Missing, duplicate, overlapping,
  or reordered anchors fail before generation; the audit records input/output
  spans and SHA-256 digests.
- **esbuild 0.28.0 Vite Contract+RED (ADR-0226).** Row-addressable live oracle
  pins module/plugin identity, transform/diagnostics, config graph, dependency scan,
  default-write prebundle, and write failure before the VFS runtime implementation;
  exact upstream browser-client and Go-WASM SHA-256 pins stop source drift.
- `bakedOverrides` now redirects `lightningcss` to `lightningcss-wasm@1.32.0`,
  and exports a `lightningcssShimFiles` overlay that preserves the package name
  while delegating both ESM and CJS entrypoints to the real WASM implementation.

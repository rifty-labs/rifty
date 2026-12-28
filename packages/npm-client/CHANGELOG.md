# Changelog

## [Unreleased]

- Without cross-origin isolation `tsx`, `node --import tsx`, `tsx watch`, `mocha --import=tsx` and `esbuild-register` run when the built-in npm installed them: esbuild's `transformSync`, `formatMessagesSync` and `analyzeMetafileSync` answer there as upstream's own process does; they were `NotImplementedError('worker_threads.Worker')`. The substitution catalog changes with it: `npm install` writes the trace of an earlier rifty's `package-lock.json` anew, versions kept; a dependency snapshot an earlier rifty made is refused by name: make it again.
- Breaking change. Installed `node_modules/.bin` entries are relative symlinks. Raw VFS stores expose their targets through `readlink`. Per-file OPFS keeps executable import launchers. As with npm, a linked command loses the CR at the end of its `#!` line.
- `install()`'s `registry` is a `PackageRegistry` (`getPackument`, `getTarball`): any object that has both, `RegistryClient` as before. `getTarball` gets the package's name, `packageName`; of an alias, the alias's own. A refused request's error has `code` `E<status>` and the `url` that answered. A registry that throws `KeyNotSentError` for an optional package gets an `onWarning` line for it.
- The install result names the lock paths only rifty asks for that are not on disk (`ownPathsForInstallResult`, internal): what its twins and the packages it picked again need, by Arborist's edges.
- `install()` takes `beforeLock`: awaited once the tree stands and its scripts have run, before the lock. A cancel meanwhile is one during the scripts: an install that ran some takes the tree back.
- A program that loads `rollup` or `bcrypt` while `npm install` writes the same tree gets rifty's patched file. The published one lay there until the end of the install: the starter's Vite, starting beside an `npm install`, downloaded `@rollup/wasm-node` a second time, and did not start where the registry gave no answer.
- No-COI Worker: tarball and lockfile hashes no longer hold the event loop of a program running in it.
- `install()` gives the thread up about every 10 ms while it writes the tree; `InstallOptions.isAlone` answering that no program runs beside: every 100 ms.
- What only a replaced package needs is no longer downloaded or written to `node_modules`: `sass-embedded` brought its own dependencies and `@parcel/watcher` (16 archives, 3.2 MB), `lightningcss` brought `detect-libc`. `package-lock.json` names them, as npm's does; a package something else needs too is installed.
- When several replacements cannot be found, the error names the first one, as npm does, not the one whose answer came first.
- The `sass` command beside `sass-embedded` is the replacement's again, also where Vite lists `sass` as an optional peer; it ran plain `sass`.
- A load-time twin's size limit is its catalogue entry's (`maxBytes`, default 32 MiB).
- `InstallOptions.frozenLockfile`: `npm ci`. Installs exactly what `package-lock.json` says and replaces `node_modules`; a missing lock, or one out of sync with `package.json`, rejects with `EUSAGE` and npm's text before anything changes. The lock is not written.
- `node_modules/.package-lock.json` also names what stands in for which installed package (field `rifty`); a reopened project reads it there.
- A lock entry with `integrity` and no `resolved` (`omit-lockfile-registry-resolved`) keeps what it says; the registry's dependencies and integrity replaced it. Under `npm ci` one without either keeps what it says too.
- A package the last install recorded and the new tree lacks leaves `node_modules` also when the lock does not name it.
- `install()` places packages and writes `package-lock.json` with npm 11.21.3's own code (`@npmcli/arborist`, a chunk of its own, loaded by the first install; ADR-0665): the same tree and the same lock text as `npm install`. Peer dependencies are installed, or the install stops with npm's `ERESOLVE`; an incomplete lock is repaired; `bundleDependencies` of the project and of packages are honoured; a dependency may name any dist-tag (`"react": "canary"`).
- A package rifty replaces (`esbuild`, `lightningcss`, `sass-embedded`, `rollup`'s native part, `bcrypt`) keeps its real lock entry, and its replacement is one more package in the tree, which moves none of the project's own: a locked `bcryptjs` 2.4.3 stays beside `bcrypt`. `bcrypt` is the real package over `bcryptjs`; npm accepts these locks.
- Metadata of several levels of dependencies is requested at once; large projects install faster.
- **Breaking:** a `package-lock.json` an earlier rifty wrote is refused with `NotImplementedError('npm-client.lockfile.earlier-rifty')`: delete it and install again.
- **Breaking:** a tree npm closes with a link is refused (`npm-client.linked-package`).
- **Breaking:** removed `buildLockfile`, `resolveOverride` and `ResolvedOverrideTarget`. New: `jsonLayout`, `serializeWithLayout`, `JsonLayout`.
- New `InstallOptions.npmOptions`: npm's `legacyPeerDeps`, `strictPeerDeps` and `force`.
- `esbuild-wasm` installed beside `esbuild`, and `@rollup/wasm-node` beside `rollup`, take the shared command, as in npm.
- A version whose `engines` refuse Node 24.16.0 is taken only when no other is in range, as npm does.
- An entry in `overrides` for `esbuild-wasm`, `sass`, `@rollup/wasm-node`, `bcryptjs` or `lightningcss-wasm` is about the project's own packages; what rifty installs beside `esbuild` and the others keeps its version. Keys with a range (`"semver@>=5"`) are read as npm reads them.
- An install cut off part-way is completed by the next one in the same place: a directory without `package.json` is no package. A damaged `node_modules/.package-lock.json` no longer stops an install.
- `InstallOptions.scripts` (`InstallScriptHost`): `install()` runs packages’ `preinstall`, `install` and `postinstall` through the host in npm’s order, undoes the install when a required one fails and drops an optional package whose script fails. Without a host a package that has scripts is refused by name, now also when a lock pins it.
- A finished tree is recorded in `node_modules/.package-lock.json`, as npm does. The next install leaves a package that did not change as it is, with what a script or a patch changed in it. `InstallOptions.keptTree`: a record another session wrote may be believed.
- Fix: installing another version of a package removes the old version's files first, as npm does. Packages the new tree does not have, nested copies among them, are removed too. Before, files of both versions stayed, and a leftover nested copy could be loaded instead of the right one. This also works after `package-lock.json` was deleted or replaced, and after an interrupted install. Top-level entries of your own in `node_modules` stay.
- Fix: installing over a linked package (`npm link`) replaces the link. Files in the linked directory are not touched.
- Fix: npm accepts the first `package-lock.json` rifty writes for a project whose packages have optional peer dependencies: the lock now records `peerDependenciesMeta`. Optional peers no longer print "but not installed".
- `InstallOptions.uninstall`: an install after these names left `package.json`. They leave `node_modules` and the lock unless another package needs them, the project's scripts do not run, and Eddy does not pick new versions for what stays.
- An install over a lock no longer adds a copy of an optional peer whose range the lock's version does not meet (`typescript` of `tsconfck`), as npm.
- A lock entry naming a package in both `dependencies` and `optionalDependencies` has it as optional, as npm reads it.
- A required package that an optional one left without a dependency fails the install, as npm's; it was reported as installed.
- `install({ ignoreScripts: true })` installs packages with install scripts without running them; the refusal without it names the package and `--ignore-scripts`. The lock records npm's `hasInstallScript`.
- `bcrypt` installs: `bcryptjs@3.0.3` at `node_modules/bcrypt`; `InstallResult.substitutedVersions` carries the version to save.
- With Eddy configured a failed install says why: the registry's error is in the message.
- `npm install rollup` with no version installs again: it gives rollup 5, which was refused as `shadow-registry.rollup@5.2.1`.
- Fix: rollup installed under an `npm:` alias (`"r": "npm:rollup@5"`, an override to `npm:rollup@…`) gets the WebAssembly build of its own version; it was installed with the native binding a browser cannot load. Another package installed under the name `rollup` (`npm:@rollup/wasm-node`) is no longer patched.
- Fix: with a resolver configured, a repeated install no longer refuses another package's `npm:` alias of `lightningcss-wasm` that the first install took.
- Fix: an update that moves `@rollup/wasm-node` to the top of the tree (Vite 5 with rollup 5, then back to `^4`) removes the older copy nested in rollup; the build found it first and failed.
- `InstallOptions.beforeLink`: called once when every package is resolved, fetched and checked, right before the first tree write. A host that replaces `node_modules` clears it there, so an install that cannot complete keeps the old tree (ADR-0635).
- `InstallOptions.replacesTree`: `beforeLink` clears `node_modules`, so a command several packages claim goes where a clean install puts it.
- A substitute's companion that cannot be downloaded fails the install before its first tree write, and says so instead of blaming package-lock.json.
- A range no longer takes a deprecated version when another one satisfies it, as in npm: `memfs@^3.4.3` (webpack-dev-middleware) installs 3.5.3, not the withdrawn 3.6.0. `*` leaves prereleases out when the package has no `latest`, and `latest` then fails.
- `install()` with `resolverUrl` takes an Eddy bundle only for the request it was made for, overrides included. Bundles of an older Eddy do not name theirs and are declined.
- An exact version with an `x` in its prerelease tag (`1.0.0-next.1`, or `@babel/preset-modules@0.1.6-no-external-plugins` under `@babel/preset-env` 7) matches itself; it used to stop with "No matching version".
- Version ranges are read by `semver` 7.8.4, the library npm uses: hyphen ranges (`1 - 2`), `~>`, partial bounds (`<=8`), empty `||` branches and loose spacing match as in npm (ADR-0633). `d3` installs.
- A range takes the `latest` version when it admits it, as npm does, not a higher one published beside it.
- Two packages with one command (`jest` and `jest-cli`) no longer stop the install, and the launcher goes where npm 11 puts it. Updating or removing a package with a command no longer refuses with `npm-client.bin-collision-reify`; the launchers of a removed package are deleted. Replacing `sass-embedded` by `sass`, or `esbuild` by `esbuild-wasm`, links the new package's command.
- Installing over a `node_modules` that real npm wrote replaces its `.bin` links; it used to write through them into the packages' own files.
- Fix: rollup 2 and 3 install as published, and with them Vite 2, 3 and 4 (COI). They are plain JavaScript, but the installer refused every rollup outside `^4.0.0`. `vite build` works in Vite 2.6, 2.7, 3.1, 3.2 and 4; 2.0–2.5 and 2.8–3.0 install but do not build (reasons in `docs/public/compat/incompatible-packages.md`).
- Fix: a package that a registry manifest lists in both `dependencies` and `optionalDependencies` is optional, as in npm. Such packages stopped the install at their install script: `fsevents` in most Vite 5.0–5.2 and in most rollup 2 and 3 versions.
- Imports io's `internal/primitives` where nothing in the chunk takes a stream value, so bundlers keep io in one file per stage (ADR-0620). Unchanged behavior.
- Take `@riftydev/vfs` values from `/internal`, which links no OPFS code: a no-COI owner without OPFS storage requests none.
- New subpath `@riftydev/npm-client/installed`: tarball cache layout and integrity, the lockfile's shadow plan and its tier projection, the dependency-snapshot envelope — what reading an installed tree needs, without the installer. Root exports unchanged; `./internal` keeps its exports and re-exports `./installed`'s tarball cache names too.
- The dependency snapshot reader parses TAR headers byte by byte instead of decoding every field: same entries, same errors.
- Twin delivery uses npm’s five-minute timeout per HTTP request and limits concurrent downloads across versions.
- Keep npm tarball extraction, twin extraction and prefetched bundle reads on host streams after a guest exits.
- Acquire and verify exact-version Wasm twins on demand, with bounded extraction and a private cache.
- Package tarballs: hard and symbolic link entries (typeflag `1`/`2`) are dropped as npm does (pacote's tar filter), no longer `NotImplementedError('npm-client.tar.symlink')`. Rifty containers (`parseTarEntries`, the eddy bundle stream reader) refuse a link member as `NotImplementedError('npm-client.tar.link')`.
- Dependency snapshot envelope reader: each entry carries its header permission bits (`mode`); a `payload/node_modules/` symbolic link (typeflag `2`, target from linkname or PAX `linkpath`) is carried as `link`.
- Installed files keep the modes npm leaves (ADR-0596): each tarball file's mode through pacote's formula (`(mode | 0o666) & 0o755`, so 0o700 → 0o744, setuid dropped), each linked bin's target and its `.bin` shim 0o755 (bin-links `fixBin`). `extractPackageTarGz` returns the files and those modes; `ResolvedPackage.modes` carries them to the linker.
- Behaviour change, COI (`runtimeTier: 'coi'`): `lightningcss` resolves the requested range to unmodified upstream `lightningcss-wasm` at the same version (recipe `rifty.shadow-substitution.lightningcss.wasm.v1`, ADR-0543). Vite ≥ 8.2 (`lightningcss ^1.33.0`) now installs, where it failed with `NotImplementedError('lightningcss.version')`. A fresh `^1.32.0` gets 1.33.0, not 1.32.0. An npm-written lock replays its own lightningcss pin; a pin outside the twins COI runs (`^1.32.0`, e.g. npm's 1.31.1 under `^1.30.0`), installed as 1.32.0 before, is refused with `NotImplementedError('shadow-registry.lightningcss@<version>')`, nothing written; `npm install lightningcss` re-resolves the declared range (a range that does not reach 1.32.0: `npm install lightningcss@^1.32.0`). No-COI is unchanged: exact 1.32.0.
- A requested-range twin whose tarball `package.json` has no `exports['.'].node` file for each way its facade loads it is refused with `NotImplementedError('<trigger>.node-entry')` before any tree write; an ESM node entry is required as Node 24 does it. The twins COI runs stay bounded first by the `lightningcss-wasm` internals shim's proven range `^1.32.0` (`NotImplementedError('shadow-registry.lightningcss@<version>')` outside it), so this check guards newer 1.x twins.
- No-COI refuses by name a lightningcss lock pin other than 1.32.0 recorded by a COI trace, as it already did for esbuild.
- A package-lock.json traced under an older shadow catalog fails once with `EBROKENLOCK`, as before; the message (was "shadow lockfile trace is malformed or unsupported") now says nothing was installed and names the exit: delete package-lock.json and install again; installed versions may change. Every lock traced before this release that records any shadow substitution hits this once.
- Behaviour change, COI (`runtimeTier: 'coi'`): an npm-written lock's esbuild pin is the version installed, as `npm ci` does (ADR-0361). Before, a pin below the newest in range was replaced by the newest (npm's 0.27.0 under `^0.27.0` installed esbuild-wasm 0.27.7). With an Eddy resolver configured, such a lock now takes the standard install instead of a fresh bundle that moved the pin. A stale pin outside the range and `npm update esbuild` still re-resolve. A pin whose esbuild-wasm version is not published fails with `NotImplementedError('esbuild.version')`. Fixed-version recipes are unchanged and declared as compat ⚠️: no-COI esbuild installs 0.28.0, and lightningcss installs 1.32.0 in both tiers, whatever the npm lock pins.
- A tarball download failure names the tarball: `Failed to fetch tarball <url>: <status>` (was `Failed to fetch tarball: <status>`), as npm's E404 names the URL; the packument error already named its package.
- Lockfile replay of a shadow-substituted pin whose substitute bytes are not in the tarball cache now fetches exactly the tarball the lock's acquisition records (its `resolved`, through the same transport as every lock pin), integrity checked before anything is cached; no metadata read, no re-resolution, lockfile unchanged — as npm does from a lock on an empty cache. Was `EBROKENLOCK` `shadow-replay-cache-miss` whenever the cache was cold. That refusal now remains only when no registry is configured or the download fails; its middle sentence states that cause (`No registry is configured to download it from` / `Downloading it from <resolved> failed (<cause>)`, with `cause` attached) instead of "replay never downloads substitutes"; code and reason unchanged. Its exit now follows the cause: a failed download says the lockfile is unchanged and to run install again once the URL serves the tarball, else delete the lockfile; with no registry it says deleting the lockfile does not help and that it installs once a registry is configured or the cache holds the substitute. Bytes that do not match fail `EINTEGRITY` naming the pin and its substitute. An Eddy-staged lock whose cache lost the substitute fetches it the same way. ADR-0547 2026-12-07.
- Tests: shadow-installer tree snapshots copy each file's bytes into a plain `Uint8Array` (`Buffer#slice` would alias the VFS bytes and leave the two sides of a byte comparison in different classes).
- Tests: shadow-install tree snapshots keep file bytes as `Uint8Array` (compared by bytes) instead of number arrays; the sass-embedded contract file's 60 s `testTimeout` is gone (its rows were the byte comparison: 25–55 s in CI, now < 0.5 s locally); the replay-authority offline replay rows carry an 8 s budget (3.6 s under a CPUQuota=50% scope). No product change.
- Native gate (`assertNativeSupported`, ADR-0051) moved to `native-gate.ts` with a non-throwing `nativeSupported` predicate it is built on; no behaviour change. The lock-lane registry prefetch (`tools/registry`) reads the same predicate.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- Test-only: the shadow-recipe v2 data-authority ledger no longer pins the order of concurrent cross-package `cache:put` (decided by the threadpool's digest completion). The ordered get → tarball prefix and the exact put multiset stay pinned; a registry seam forces each order (host-first, and twin-first as CI hit) and asserts the lockfile, `InstallResult` and substitution reports are identical across them — the "no consumer reads it" claim is now a test.
- `internal`: the dependency snapshot envelope reader (`readDepSnapshotTar`, `readDepSnapshotManifest`; ustar + PAX, envelope paths, manifest v4/v5), moved from `@riftydev/workbench` so `@riftydev/isolate-host` reads the same artifacts; entries carry their `mtimeMs`. Workbench's behavior is unchanged.

- A lockfile's shadow-substituted pin whose substitute bytes are not in the tarball cache fails `EBROKENLOCK` (new `reason: 'shadow-replay-cache-miss'`, was `shadow-trace-drift`) naming the locked package, its substitute and recipe, that replay never downloads substitutes so the lock cannot be reinstalled exactly there, and the exit: delete `package-lock.json` and install again (re-resolves, versions may change). An Eddy-staged lock says the cache lost its intact copy after Eddy seeded it and to run install again. Was `EBROKENLOCK: shadow recipe <id> is missing its pinned cache bytes`. Install behavior unchanged.

- Refused substitutions name the requested package/range, exact substituted version and admission rule; stable feature ids and admission unchanged.

- Current-catalog tier changes replay the same verified registry source offline; one receipt writer also projects snapshot facades without changing acquisition pins (ADR-0543).

- Explicit `runtimeTier: 'coi'` resolves esbuild ranges to unchanged upstream esbuild-wasm plus a versioned facade; offline trace replay validates specialization. Omitted/no-coi tier keeps 0.28.0 and names incompatible ranges/pins.
- Registry and eddy resource requests use host fetch, preserving browser URLs after Node Fetch classes install (ADR-0541).

- Dependency specs naming a dist-tag other than `latest` are a loud ceiling again: `NotImplementedError('npm-client.dependency-spec.dist-tag')` after the packument read, before any tarball or lock write. The alias repair had let `createRegistrySource` consult `dist-tags[spec]`, so a fresh install matched npm but the warm replay re-resolved the moved tag online and rewrote the lock where npm keeps its pin (independent Final C1, widened to all specs by the inline review of PR #375). Real-npm reference: `installer-dist-tag.parity.test.ts`; tracked in `backlog/npm-client/dist-tag-dependency-spec-replay`.

- A present-but-empty (`""`/`null`) `dist.integrity` no longer disarms the declared SHA-1 `dist.shasum`: corrupted archive bytes fail with `EINTEGRITY` before package/lock publication, as pacote selects the checksum by truthiness (ADR-0527); an empty shasum declares nothing. Parity: `tests/integration/npm-alias.parity.test.ts` corrupt-input rows over absent/empty/null SRI. Found by the independent Final review of PR #375.

- Preserve native same-version alias source names/cache keys on no-args replay, including alias→plain manifests; named installs use selected metadata SHA-1 shasum or exact-target pinned proofs (ADR-0527).

- Install root/transitive/scoped npm aliases under alias paths; preserve target manifests, lock identities, override placement and Eddy cache acquisition (ADR-0526).
- Verify legacy SHA-1 lockfile SRI with WebCrypto; reject corrupted archives/cache bytes before install.

- Preserve named root update intent across lock reuse; expose actual skipped optional resolution facts for native saves (ADR-0504).

- Match native npm root dev/optional/prod precedence in direct and Eddy installs; normalize optional duplicates in root lock dependency maps.

- A deferred tarball fetch that rejects while the placement walk is still resolving no longer escapes as an unhandled rejection (owner exit 1); the install reports the failure itself (was: intermittent `Workbench owner exited unexpectedly` when a required tarball failed early).

- User `overrides` values follow npm's reading (ADR-0451): a version/range (node-semver loose grammar) or `latest` is the overridden edge's spec, so `{"vite": "8.0.16"}` pins vite instead of fetching packument `8.0.16`; baked redirects, shadow recipes and the ADR-0051 native gate apply as for a declared `name@spec`; exact `''`/`*` keep the edge spec; `$name` throws `NotImplementedError('npm-client.dependency-spec.override-reference')`. `name@range` and bare replacement names unchanged.

- Match npm tar root stripping for DefinitelyTyped and other named roots; preserve ordinary property-name files and traversal rejection.


- Restore ADR-0023/npm behavior for syntactically invalid package-lock JSON: resolve on explicit install and replace the lock only after success. This overturns the old blanket parse-error throw; preserve I/O, legacy-version and strict parsed-lock failures.

- Optional registry capability retains real local replay across all install overloads; required network misses fail loudly and absent-registry Eddy rejects before effects (ADR-0398).
- Shared installer/Eddy policy retains declared companion origin across caller-lock traversal; producer permission uses the existing companion-only role record and exact installed scope (ADR-0399).

- Share lock-root and attested acquisition/bundled-path validation through the internal capsule for the published Workbench snapshot producer; resolution policy unchanged.

- Installed esbuild facade reads the registry-owned realm carrier; substitution/admission semantics unchanged (ADR-0384).

### Changed

- Test registry tarballs normalize the RFC 1952 OS byte, so fixture integrity
  and shadow replay traces are identical on macOS and Linux CI.

- Move-only decomposition: `installer.ts` (3064 lines) split along its
  existing seams into `installer-walk.ts`, `installer-sources.ts`,
  `eddy-fast-path.ts`, `installer-request.ts`, `installer-bin-claims.ts`,
  `installer-peers.ts`, `internal/shadow/substitution.ts`, and
  `utils/abort-signal.ts`; `installer.ts` keeps only the `install` overloads,
  orchestration, and public types (530 lines). Public API unchanged; the
  file-size ratchet pin is deleted.

- Test ledgers accept scheduler-valid completion order for independent shadow
  cache writes while retaining exact event membership and ordered publication.
- Lockfile root entries preserve the project's declared dependency maps and
  requested ranges; hoisted transitive packages no longer acquire false root
  authority.
- Registry-backed Sass substitution validates and materializes the exact pure
  Sass required closure while suppressing only the attested native watcher.
- Shadow lock traces now use behavior-complete protocol v2 facts. Replay
  strictly checks acquisition maps, bundled children, materialized files/bins,
  and exact pinned cache bytes before registry or project mutation.

- Registry-backed shadow recipes now consume plan-proven bundled dependencies
  from the parent archive, with npm-compatible embedded lock facts and offline
  replay/Eddy completeness at exact install paths.

- Builtin shadow admission now executes the attested recipe policy before
  rejected-package cache, registry, Eddy, or VFS work. Schema-1 substitution
  traces loud-fail with canonical trigger attribution instead of being
  reinterpreted under schema 2 (ADR-0328).

### Added

- Export the pure `tarballCachePath` key function so dependency snapshot v3
  carries registry-shadow replay bytes without duplicating cache-key policy
  (ADR-0346).

- Linker ingresses now run package-bin claim preflight before any VFS mutation;
  the package-private prepared path accepts narrow authoritative-prior sources.

- Added package-private current/prior package-bin claim settlement with exact
  per-scope collision ceilings and no public export or VFS mutation.

- Added package-private ordered package-bin claim aggregation without
  settlement, VFS mutation, or a public export.

- Added package-private, once-read package-bin source normalization without aggregation, settlement, or a public export.

- **Cancellable package acquisition (ADR-0314).** `InstallOptions.signal` plus
  direct `RegistryRequestOptions.signal` propagate through registry, Eddy,
  retry, and streamed-body waits; abort keeps its causal reason and cannot
  degrade into fallback or optional-dependency skip. Registry packument and
  tarball methods accept the new optional request-options argument.

- **Exact in-tree esbuild registry twin (ADR-0371).** The builtin
  `esbuild@0.28.0` recipe acquires exact `esbuild-wasm@0.28.0` through the same
  registry projection, tarball cache, tree materialization, and lock replay as
  other twins, then derives one frozen `{adapterId, packagePath}` binding.
  Runtime-asset catalog fields, CAS manager, member source, and ready/read/
  cancel MessagePort protocol are removed.
- Shadow recipe provenance now round-trips through lockfile markers plus a
  canonical applied trace. Synthetic replay performs zero registry reads;
  registry-backed install-only recipes retain exact acquisition provenance.
- `serializePackageJson()` provides one canonical byte spelling for finite
  plain-data manifests shared by host plans, Workbench definitions, and snapshot
  tooling; lossy object shapes, accessors, cycles, and unsupported JSON leaves
  reject before output.

- **Structured install acquisition provenance (ADR-0258).** Every
  `InstallResult` now reports `lockfile | metadata` resolution, each unique
  package's `cache | eddy | registry` transport, and the exact Eddy fallback
  reason. A validating-registry failure after Eddy declines throws both causes;
  legacy `source` and `onPackage.cacheHit` remain lossy compatibility fields.

- **`resolveEddyClosure`** (stale-pin SWR primitive, ADR-0216): POST the
  canonical request and read the response ONLY up to the manifest member
  (early-cancel via `streamTarEntries` — the tarball tail never downloads),
  returning `{ closureHash, resolvedAt, storeDurable }` (`storeDurable` = the
  `x-eddy-store-durable` proof, required before pinning a never-GET-verified
  hash — mirrors the installer's learnable gate). Bounded on every phase
  through the ADR-0201 chokepoint (header wait, decline-body drain, body
  no-progress); throws on decline/HTTP error/stall/malformed manifest
  (including a non-parseable `resolvedAt`). No wire-protocol change.
- **`InstallResult.resolvedAt` + `InstallResult.resolvedVia`**: eddy-sourced
  installs expose the adopted bundle's validated `manifest.asOf.resolvedAt`
  (the stale-pin honesty line reports the SERVED resolution's age, not the
  pin file's) and the attempt provenance (`'get' | 'post'` — the underlying
  REQUEST KIND: a consumed prefetch reports the kind it rode, pinned GET or
  unpinned POST) — hash equality cannot distinguish a cache serve from a POST
  that recomputed the same closure, and the playground's pin/`as-of` policy
  hangs off the difference. `EDDY_STORE_DURABLE_HEADER` moved to `eddy-request.ts` and is
  exported from the barrel — one wire-protocol home; the eddy server now
  imports it instead of duplicating the literal (no cross-package string
  drift, same rationale as `MANIFEST_FILE`).

### Fixed

- Package `bin` string, array, and object metadata now crosses one npm 11
  normalization authority before linker claims, install results, and lock
  facts; sanitized commands and rooted targets match fresh/offline npm while
  non-string array entries remain a named loud gap (ADR-0364).
- Fresh-install lock writer records the parent's `optionalDependencies` and
  entry `cpu`/`os` from the registry manifest (previously lockfile-replay-only
  fields), so a rifty-written lock justifies every recorded optional subtree
  and passes its own replay coverage gate. Committed baked dep snapshots
  regenerated with the fixed writer. Root cause of the post-#266
  `EBROKENLOCK: unreached-entries` failure on snapshot-restored projects.
- npm-authored lockfile replay now traverses entry `optionalDependencies` and
  lock-pinned `peerDependencies`, applies the shared CPU admission gate, and
  rejects unreached lock entries before publishing install success. Entries
  reachable only through a skipped optional subtree (sharp's
  `@img/sharp-<platform>` → `@img/sharp-libvips-<platform>` shape) count as
  recorded skips: they stay in the rewritten lock and never trip the gate.
  Proven end-to-end in the browser shell against real npm 11.17.0 locks
  (`tests/e2e/npm-lock-replay.spec.ts`): `vite@8.0.16` replay materializes the
  wasm32 rolldown binding and `vite build` completes (#254); a 6-package
  peer-only lock replays 6/6 and the SDK entry module imports (#261).
- Package-bin collision diagnostics now distinguish same-set first/second
  owners from prior/current ownership continuity without changing the loud
  unsupported-reify outcome.

- Registry-backed shadow recipes now reject dependency/bundle projection drift
  before acquisition and validate bundled manifests at the shared fresh,
  replay, and Eddy extraction ingress.

- Shadow substitutions now remove acquired-twin bin claims before the shared
  current/prior preflight, link exact recipe bins after registry aliases, and
  publish ordered substitution lines only after files, bins, internals shims,
  and the lock commit.

- Package linking now settles every prepared package file before one detached
  claim-only launcher pass; retries preserve loud target, abort, quota, and
  permission failures without rereading raw install paths or `bin` metadata.

- Auto-injected Rollup WASM companions retain exact package/result/lock bin
  metadata but contribute no active launcher claim unless an ordinary edge
  reaches the same package identity and install path (ADR-0343).

- Resolved package install paths now pass one byte-canonical `node_modules`
  preflight before target publication, linker, or lockfile effects; target,
  file, bin, and lock consumers share the exact prepared package identity.

- Strict-decode the complete shadow-plan mutation matrix at planner, manager,
  port-server, and port-client ingress; manager/port failures now retain their
  typed boundary errors instead of leaking raw decoder exceptions.

- Concurrent shadow-manager close callers join the same terminal
  storage-close outcome.
- Install cancellation now checkpoints the package linker between settled
  mutation steps, waits for every write in the active batch, and stops before a
  post-abort bin shim write. An abort leaves the claim untrusted and returns its
  causal reason; the next explicit install repairs the partial tree from the
  existing lockfile/cache, matching npm's idempotent repair.

- Shadow-plan object ingresses reject hidden extra or required fields instead
  of accepting data that a structured clone or canonical digest would omit.

- Partial lockfile misses now replay compatible retained edges and resolve only
  changed frontiers, including exact nested-path rebasing and optional rollback.
- Transitive lockfile range drift now follows `npm install`: only the drifted
  frontier re-resolves instead of applying `npm ci`-style strict rejection.
- Direct dependencies reserve root-visible slots before descendant traversal;
  failed optional roots reserve nothing and required demand cannot be suppressed
  by an earlier optional attempt (ADR-0303).
- Structural lock, placement, and tar-path corruption remains loud across root
  and transitive optional boundaries; only ordinary optional acquisition and
  archive failures warn-and-skip.

- Package tarball ingress now rejects absolute/parent-traversal members before
  linking and exposes one host batch preflight over every actual package target.
  Rifty uses that preflight to reject reserved install claims before the first
  `node_modules` write (ADR-0261), for registry and Eddy/cache replay alike.

- Builtin shadow substitution now checks the caller's package range at one
  shared fresh/replay resolution boundary. An esbuild request that excludes the
  exact recipe version fails before network, lockfile lookup, provenance, or
  writes; an explicit user override continues to own its replacement range.

- **Standard-path registry fetches are stall-bounded.** `RegistryClient`
  packument/tarball fetches now bound BOTH phases (headers + body) through the
  shared `bounded-fetch` chokepoint (no-progress window, default 10s + 128MiB
  byte cap); a breach counts as transient (rides the existing retry ladder)
  then fails loudly naming the operation, phase, and bound — a hung registry
  can no longer park `npm install` forever. New
  `RegistryClientOptions.stallTimeoutMs` mirrors
  `InstallOptions.resolverStallTimeoutMs` (type now exported from the barrel).
  Decision record (public API + the no-progress-vs-npm's-300s-total delta):
  ADR-0201. The eddy header-bound twins (`installer.ts`, `eddy-prefetch.ts`)
  melted into the same chokepoint (`unbounded-read` class-kill), and
  never-consumed non-OK bodies (registry retry ladder + the eddy attempt
  pipeline's 404/5xx responses) are now CANCELLED via one `discardBody`
  helper — an unread body holds its h2 stream open.

### Fixed (PR #107 round 22)

- **`InstallResult.closureHash` no longer leaks unproven POST hashes.** Eddy
  installs still report `source: 'eddy'`, but learned-pin hashes are returned
  only for content-addressed GET/prefetch responses or POST responses whose
  `x-eddy-store-durable` header proves the immutable store is servable.

### Fixed (PR #107 round 21)

- **`EddyBundleContents` stays source-compatible.** `memberNames` is now optional
  on the public contents shape; `unpackEddyBundle()` returns the narrower
  `UnpackedEddyBundleContents` when validators need the observed member order.

### Fixed (PR #107 round 20)

- **Eddy adoption proves every seeded tarball survives cache replay.** A bounded
  cache that retained only the last bundle member could pass the old probe while
  earlier packages were fetched from the registry under `source: 'eddy'`. The
  client now reads back every seeded tarball before adopting the bundle.

### Fixed (PR #107 round 17)

- **Eddy JSON declines read under the tarball stream's bounds.** A resolver that
  sent `content-type: application/json` then held the body open parked
  `npm install` forever — `response.json()` has no timeout. The decline body now
  drains through the shared `drainBodyBounded` (no-progress timeout + byte cap),
  so a stalled decline fails the attempt → standard install, never a hang.
- **Eddy adoption proves the tarball cache is retentive.** A no-op/non-retentive
  `tarballCache` seeded nothing yet reported `source: 'eddy'` while replaying
  every package from the REGISTRY (a provenance lie, and a hard failure offline).
  Adoption now reads a seeded entry back; a miss declines to the standard path.

### Fixed (PR #107 round 13)

- **`prefer: 'online'` now really forces a fresh recompute.** The pinned
  GET-by-hash and the prefetch are BYPASSED under online preference (both
  serve a content-addressed cached closure); only the POST — carrying
  `prefer` so the server skips its mutable tier too — runs.
  `startEddyPrefetch` likewise ignores a pinned `closureHash` under online
  and POSTs.
- **Eddy attempts are bounded through the HEADER phase.**
  `resolverStallTimeoutMs` (default 10s) now also covers the fetch itself —
  a resolver whose connection/headers hang fails the attempt (abort + race)
  and falls through to the next attempt / standard install, instead of
  parking `npm install` forever. Same bound added to the prefetch fetch.
- **The eddy bundle lockfile is STAGED, not pre-committed.** Adoption used to
  write `package-lock.json` before link/shims ran — a later failure left the
  resolver's lockfile in the project. The staged lockfile now drives the
  install in memory and the final lockfile is written only at the success
  point (as the standard path always did); any post-adoption failure leaves
  the previous lockfile untouched.
- **`EddyBundleContents.memberNames` + exported `MANIFEST_FILE`/
  `LOCKFILE_FILE`** so eddy's durable store can reject bundle objects with
  unexpected extra members exactly like client adoption does (one container
  contract, no cross-package string drift).

### Added

- **Install-time shadow internals shims + loud substitution lines (ADR-0188).** `install()` now
  applies `@riftydev/shadow-registry` `internalsShims` after linking, into each pinned copy's
  actual install path (nested/hoisted-aware): rollup's `dist/native.js` → real
  `@rollup/wasm-node` parser (companion-injected into the dep walk at EXACTLY rollup's version;
  replay re-derives it — no lockfile format change), plus the `lightningcss` alias package
  materialized next to its baked-override target. Installed trigger version outside
  the shim's proven range → `NotImplementedError('shadow-registry.<pkg>@<version>')`; a replayed
  companion at a drifted version → `EBROKENLOCK`. Every baked substitution prints via the new
  `InstallOptions.onSubstitution` sink (default `console.warn`), on fresh install AND lockfile
  replay. Esbuild's synthetic recipe reports its own materialization provenance;
  `npm: rollup@<v> internals patched from shadow registry` remains the shim shape.
  User `overrides` do not print (`resolveOverride` returns `source: 'user' | 'baked'`).
  Tests live in `installer-shadow-shims.test.ts`.
### Added (eddy v1.2, ADR-0194)

- **`InstallResult.closureHash`.** Set iff `source === 'eddy'` — the adopted bundle's
  `manifest.asOf.closureHash`, threaded out of `consumeEddyResponse` → `tryEddyFastPath`
  so callers can persist learned pins (`requestKey → closureHash`) and turn the next
  identical dep set into a cacheable `GET /bundle/<hash>`.
- **`InstallOptions.packumentCache` widened to `PackumentCacheLike`** (minimal
  `{get, set}`; `Map` satisfies it structurally) so callers — eddy's process-wide TTL
  cache — can inject policy-aware caches without a Map subclass.
- **`closureHashOf(lockfile)` + `canonicalClosureJson(lockfile)`.** The stable content hash
  of a resolved closure (ADR-0182 §6, the immutable-tier key) is now exported here as ONE
  shared async (WebCrypto) implementation — eddy awaits it to stamp the manifest; the client
  re-derives it to verify a bundle's identity. The canonical serialization is exported
  separately so `@riftydev/eddy`'s pre-existing SYNC `closureHashOf` (string API, node:crypto)
  hashes the same bytes and cannot drift.

### Fixed (eddy v1.2 review follow-ups, ADR-0194)

- **Duplicate manifest `file` entries are declined.** Two required
  name@version entries sharing one member file collapsed in the by-file map:
  the single member verified against the surviving entry, the seeded-count
  check compared collapsed sizes and the completeness gate saw both
  name@version in the manifest ARRAY — the bundle adopted as `eddy` with one
  package's tarball never seeded (silently replayed from the ordinary
  registry). Malformed → declined at member 1; the S3 store misses the same
  shape. RED-checked roundtrip + store regressions.
- **`closureHashOf` is DEEPLY canonical.** Only the top-level package keys were
  sorted; entry objects were stringified raw, so the same resolved closure with
  a different `dependencies`/`bin`/`peerDependencies` insertion order hashed
  differently — duplicate immutable objects and cache misses for one closure.
  `canonicalClosureJson` now recursively key-sorts nested records (values
  untouched). Applies before any durable content-addressed store exists in prod,
  so no stored hashes are invalidated. `bundleCompletenessGap` is also exported
  from the public index so eddy's durable store validates objects exactly as
  strictly as the client adopts them. RED-checked nested-order tests.
- **A completed bundle GET reads to TRUE EOF — the browser HTTP cache keeps
  it.** The streaming reader used to stop at the first end-of-archive zero
  block and cancel the body with the terminator tail still on the wire; a
  cancelled body makes the browser DISCARD the response from its HTTP cache,
  silently defeating the immutable `GET /bundle/<hash>` tier (the pinned /
  learned GET is fast BECAUSE the cache holds it). The reader now drains the
  (tiny, still stall/cap-bounded) remainder to true EOF on the success path;
  early aborts (gate declines, bound violations) still cancel. RED-checked
  full-consume-never-cancels regression.
- **A FAILED pinned prefetch falls through to the direct pinned GET, not
  straight to POST.** The attempt pipeline is `prefetch → GET → POST`; a
  dedup condition skipped the GET whenever the prefetch was the same pin's
  fetch — correct for a SUCCESSFUL prefetch (which short-circuits anyway) but
  wrong for a stalled/failed one, which jumped to the origin POST and lost the
  cacheable GET tier exactly when the retry was cheapest. The GET attempt is
  now unconditional (first survivor still wins). RED-checked
  stalled-pin-prefetch → GET-adopts → zero-POSTs regression.
- **Bounded prefetch drain — a never-ending bundle body can no longer hang
  `npm install`.** `startEddyPrefetch`'s deliberate eager drain (h2-stall fix)
  was an unbounded `arrayBuffer()`: a resolver that held the connection open
  parked the installer's consumed prefetch forever — no error, no fallback, a
  hung terminal. The drain now has a no-progress timeout
  (`stallTimeoutMs`, default 10s — the measured h2-stall class) and a byte cap
  (`maxBufferBytes`, default 128MB; the POST fallback streams, so a legit huge
  bundle still installs) — a violated bound rejects, the attempt pipeline falls
  through to its own GET/POST, and the dead stream is cancelled. Unit tests +
  a `client-roundtrip.test.ts` never-ending-prefetch regression, RED-checked
  against the unbounded drain.
- **Bounded DIRECT bundle streams — the same hang class on the pinned-GET/POST
  paths.** `streamTarEntries` now carries a no-progress timeout (default 10s,
  shared constants with the prefetch drain) and a total byte cap (128MB — also
  the guard against a forged tar header claiming a giant member): a resolver/CDN
  that sends a covering manifest+lockfile then stalls mid-tarball FAILS the
  attempt (dead stream cancelled) instead of parking `npm install` forever,
  and the pipeline proceeds to the next attempt / standard install. New
  `InstallOptions.resolverStallTimeoutMs` overrides the bound. Unit + a
  covering-bundle-stalls-mid-tarball roundtrip regression, RED-checked. The
  then-remaining sibling gap — STANDARD-path registry fetches had no bound
  either (pre-existing; real npm has make-fetch-happen timeouts) — is now
  closed by ADR-0201 / the shared `bounded-fetch` chokepoint above.
- **Partial-bundle completeness gate — a covering lockfile with omitted
  tarballs is declined, never adopted as `source: 'eddy'`.** The client only
  verified tarballs the MANIFEST named; a divergent/buggy resolver could send a
  covering lockfile while omitting required tarballs — the adopted lockfile
  would then replay the omissions from the ORDINARY registry on cache miss
  while reporting (and learning a pin for) `eddy`: a provenance lie. Now every
  lockfile package reachable from the request must carry `resolved`+`integrity`
  AND a manifest tarball matching its name@version+integrity
  (`bundleCompletenessGap`), gated at member 2 before any seed/write; an honest
  bundle can never trip it (the server harvests one tarball per resolved
  package from the same install that produced the lockfile). Two roundtrip
  regressions (omitted tarball; entry without replay fields), RED-checked.
- **Content-addressed bundle verification (client).** `consumeEddyResponse` now refuses a
  bundle whose `manifest.asOf.closureHash` (a) ≠ the hash a pinned GET/prefetch asked for
  (a CDN/cache mixup served the wrong object) or (b) ≠ `closureHashOf` of the bundle's OWN
  lockfile (the manifest lies about its identity). Both gate BEFORE any tarball seed or
  lockfile write, so a mis-addressed bundle is declined (→ POST/standard fallback), never
  adopted or learned as a pin. Regressions in `client-roundtrip.test.ts`.

### Added (eddy wire protocol v1.1, ADR-0195)

- **`InstallOptions.resolverClosureHash` — pinned GET-by-hash.** The fast path first tries the
  cacheable `GET <resolverUrl>/bundle/<hash>` (browser-HTTP-cache/CDN friendly, preflight-free);
  any miss/failure falls through to the POST resolve, a POST failure to the standard install.
  Same non-disableable gates on every path — a stale pin degrades, never mis-installs.
- **`InstallOptions.resolverBundleBaseUrl` — split-host CDN base.** The pinned GET may ride a
  SEPARATE hostname from the POST resolve (`bundleUrlFor(bundleBaseUrl ?? resolverUrl, hash)`) —
  real edges (Yandex CDN) refuse POST, so a stale pin on the CDN falls back to the ORIGIN's POST.
  Defaults to `resolverUrl` (single-host). Threaded into `startEddyPrefetch` too.
- **`startEddyPrefetch` + `InstallOptions.resolverPrefetch`.** Start the bundle fetch before
  `install()` runs (e.g. at owner boot) so the round-trip overlaps boot work. The handle is
  keyed on the canonical request (`canonicalEddyRequestKey`; `eddyRequestFromPackageJson`
  mirrors the installer's manifest merge) and consumed at most once — a prefetch for drifted
  deps is ignored, never trusted.
- **Streaming bundle unpack (`streamTarEntries`, internal).** The fast path consumes the
  bundle as a stream: format/v3/coverage gates run on the manifest + lockfile members (a
  decline cancels the download before tarball bytes transfer); tarballs are integrity-verified
  and seeded into the content-addressed cache as each arrives (partial seed leaves only
  verified bytes); the lockfile is still written only after every manifest-named tarball
  landed. Buffered fallback when `Response.body` is unavailable. The reader is an internal
  detail of `install()` — deliberately NOT part of the public API.

### Performance

- **Eddy POST is CORS-simple.** No `content-type` header (string body → `text/plain`), so a
  cross-origin browser client skips the OPTIONS preflight — one RTT off the cold install path
  (ADR-0195 §2). The server always parsed the body unconditionally.

### Fixed

- **Lockfile fast-path replays shadow/user overrides (eddy on override packages).** The
  lockfile-replay source (`createLockfileSource`) now applies `resolveOverride` before the
  entry lookup, matching the live-resolve source. A redirect target is stored under its own
  key (`bcrypt` → `bcryptjs`, ADR-0015 baked table), leaving no
  `node_modules/<source>` entry; `lockfileSubgraph` therefore never surfaces the source name
  so `subgraphFreeOfOverrideDivergence` cannot pre-empt it, and the replay used to look up the
  bare source name, miss, and throw `EBROKENLOCK`. This broke eddy's pre-seeded lockfile for
  ANY override package — including `vite` (→ esbuild), the flagship template: `npm install`
  aborted, so `&& npm run dev` never booted. Regression test in `installer.test.ts`.
- **Lockfile fast-path refuses a stale override target version.** With the override-aware
  replay above, a moved override RANGE (baked table bump or edited `overrides`, e.g. `foo` →
  `bar@1.0.0` becoming `foo` → `bar@2.0.0`) left the fast path silently reusing the locked
  `bar@1.0.0` — `subgraphFreeOfOverrideDivergence` can't catch it (the source name has no entry
  to surface). `createLockfileSource` now throws `EBROKENLOCK` (reason `override-range-drift`)
  when the locked target version no longer satisfies the override range, instead of installing
  stale. Regression test in `installer.test.ts`.

### Added

- **Opt-in eddy fast install (`InstallOptions.resolverUrl` / `prefer`, ADR-0182).** When
  `resolverUrl` is set (env-config only, default OFF) and no covering lockfile already gives the
  zero-network fast path, `install()` POSTs the dep-set to the resolver, verifies the returned
  `EddyBundleV1` (each tarball's bytes against the bundle's integrity — non-disableable,
  mirror-grade trust), pre-seeds the `VfsTarballCache` + writes the lockfile, then the existing
  ADR-0023 fast path installs with **zero packument network**. `prefer: 'online'` is forwarded to
  force a fresh server-side recompute. ANY failure (unreachable, HTTP error, malformed bundle,
  integrity mismatch, lockfile-coverage gap, or a typed `unsupported` decline) → the standard
  verifying install runs (warns, never throws-because-fast-path-down). `InstallResult.source`
  (`'eddy' | 'standard'`) reports which path ran. The determinism walk (`walkAndPin`) is untouched.
- **`EddyBundleV1` codec (`packEddyBundle` / `unpackEddyBundle`) + `parseTarEntries`.** The wire
  format `@riftydev/eddy` produces and the client consumes — a store tar of the manifest +
  lockfile + each original gzip tarball. One format definition, both directions.

### Fixed

- **Registry client retries transient failures (429 / 5xx / network).** `RegistryClient`
  now retries a rate-limited or transiently-failing fetch with exponential backoff,
  honoring a `Retry-After` header (real-npm behavior). A single 429 from the shared
  registry proxy no longer hard-aborts a many-package cold install (the express+sqlite
  "Failed to fetch packument … 429"). Permanent 4xx (e.g. 404) never retries; bounded
  by `maxRetries` (default 3); `sleep` is injectable for tests.
- **Expected native-platform optional skips read as skips, not errors.** An optional
  `@rolldown/binding-<platform>` (or any `cpu`/`os`-pinned native sibling) that
  `ENATIVEUNSUPPORTED`-skips per ADR-0051 now logs a calm
  `npm: skipped optional native dependency <name> (expected — rifty runs JS+WASI only)`
  instead of `… could not be installed: ENATIVEUNSUPPORTED …` — a pack of platform
  bindings no longer looks like a wall of install failures. Genuine optional failures
  (network/missing) keep the louder "could not be installed" wording.
- **Eddy fast path refuses a non-v3 bundle lockfile.** `tryEddyFastPath` now declines to the
  standard install if the bundle's `package-lock.json` isn't `lockfileVersion: 3`, BEFORE seeding
  the cache or writing the lockfile. A divergent resolver returning a v1/v2 shape no longer
  clobbers the user's lockfile or makes `install()` throw `NotImplementedError` on the post-seed
  re-read — honoring both the never-throw and lockfile-untouched promises (ADR-0182).
- **Eddy decline diagnostic names the feature.** A typed `422` decline now warns
  `resolver declined (<feature>)` instead of the opaque `resolver returned HTTP 422`: the JSON
  decline body is parsed before the `!response.ok` gate that previously shadowed it.

### Added

- **Native policy accepts WASI packages (`cpu: ["wasm32"]`, ADR-0156).** Rolldown's
  `@rolldown/binding-wasm32-wasi` optional dependency is now installable while
  platform-native siblings still skip/abort via `ENATIVEUNSUPPORTED`.

- **`InstallOptions.onPackage` per-package progress hook (ADR-0134).** Optional
  callback firing once per unique `(name, version)` when its tarball resolves
  (cache or network), with `cacheHit`; fires on both the lockfile fast path and
  live resolve, never for failed fetches (incl. skipped optionals). Callback
  throws are caught + warned. Event order is fetch-completion order. Consumer:
  the playground terminal streams `npm: + <name>@<version>` lines (ADR-0135).

### Performance

- **npm install: bounded-concurrency packument prefetch (ADR-0175).**
  `walkAndPin` now warms sibling registry packuments through a bounded in-flight
  pool (cap 8) as soon as dependency names are discovered. The placement walk
  remains strictly serial and request-ordered (`resolve -> choosePlacement ->
  recurse`), so first-wins-flat layout is unchanged; the express diamond still
  installs `ms@2.1.3` flat and `ms@2.0.0` nested under `finalhandler`.
  `InstallOptions.packumentCache` is still the success cache, with failed
  packuments staying loud when the serial visit reaches them. Guard:
  `src/installer-concurrency.test.ts` asserts packument `peakInFlight > 1` while
  pinning the diamond layout.
- **`pickBestVersion` is a single linear max-scan, not filter+sort (#8).** Was `versions.filter(matchesRange).sort((a,b)=>compare(b,a))[0]` — an O(n log n) sort plus an intermediate candidate array per resolution. Now one forward pass keeping the running max via `compare(v, best) > 0`. Selection is byte-identical for every input: `Array.prototype.sort` is stable, so the old descending sort kept the EARLIEST input occurrence among `compare`-equal candidates at `[0]`; the strict `> 0` scan also keeps the earliest-encountered max (a `>= 0` would pick the last — a divergence the parity test pins via a `2.0.0` / `2.0.0+build` tie). Empty/no-match → `null`, as before. `matchesRange`/`compare` unchanged. Behavior-preserving / contract-stable (ADR-0081 rule 5; CHANGELOG-only). Guard: `src/semver.test.ts` parity oracle (large unsorted list × releases/prereleases/ranges asserted equal to the old filter+sort pick; stable tie-break; empty-candidate null). Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` (#8).
- **Linker dedups parent dirs + parallelizes file writes (#7).** `link()` did, per file, `mkdir(parentDir,{recursive})` then `writeFile` — serial, re-resolving every path segment per file (O(M*D) `getDirectoryHandle` round-trips on OPFS). It now collects the DISTINCT parent dirs of a package's files into a `Set`, pre-creates ALL of them FIRST (serially — closes the shared-parent double-create / ENOENT-on-write race), then fans out the writes via `Promise.all`. The writes are an independent write-only fan-out into already-created dirs, so order-independent; final filesystem state (dirs, files, bytes) is identical. mkdir count drops from O(files) to O(distinct-dirs). No public-API change. Behavior-preserving / contract-stable (ADR-0081 rule 5; CHANGELOG-only). Guard: new `src/linker.test.ts` (mkdir count == distinct dirs, not file count; every file lands byte-exact across nested dirs). Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` (#7).
- **npm install: bounded-concurrency tarball fetch (#24).** `walkAndPin` awaited each `fetchAndUnpackToCache` inline, fully serializing the network wait. It now defers the fetch through a zero-dep counting `Semaphore` (`src/utils/semaphore.ts`, default cap 8 — a pure perf knob, any value yields the identical tree) and awaits the collected tasks after the walk; concurrent same-`(name,version)` fetches collapse to one network call via an in-flight map. **Determinism-vs-throughput invariant (non-negotiable):** the placement walk (`resolve → choosePlacement → flatByName claim → recurse`) stays STRICTLY SERIAL and request-ordered — first-wins-flat is claimed after `await source.resolve` (version known only post-resolve), so running placement concurrently would make the flat-slot winner depend on resolve-completion order, breaking the express-diamond contract (`ms@2.1.3` flat, `ms@2.0.0` nested). ONLY the tarball fetch is parallelized; bytes feed `extractTarGz`/`files` alone, never the dep walk. **One exception preserves a subtle old semantic:** an OPTIONAL-boundary node (a dep reached as a direct optional child) awaits its OWN fetch BEFORE recursing — exactly like the old serial walk — so a failed optional fetch warn-and-skips its WHOLE subtree (the dep AND its transitive required children) before that subtree is ever walked. Required deps keep the deferred/concurrent fetch; only the optional boundary trades concurrency for this correctness. Tree + on-disk layout (including the optional-subtree-skip-on-fetch-failure case, which matches real npm: no orphaned required grandchild) identical → behavior-preserving (ADR-0081 rule 4 does not fire; CHANGELOG-only). The invariant is recorded as a code comment at the semaphore site. **One observable delta among genuinely-broken inputs:** with multiple concurrent REQUIRED-dep fetch failures, which error surfaces first is no longer deterministic (siblings already in flight run before the first rejection lands); a single failure throws the same error as before, and optional-dep fetch failures are still caught-and-warned with the exact message (via `Promise.allSettled` + per-task required/optional tagging). Guard: existing `src/installer.test.ts` express-diamond determinism gate (UNMODIFIED) + new `src/installer-concurrency.test.ts` (byte-identical layout 20×; one network call per distinct `(name,version)`; in-flight dedupe; optional non-fatal / required-fatal under concurrency; optional-subtree fully skipped on fetch failure — no orphaned grandchild, lockfile keys exactly `['', 'node_modules/main']`) + `src/utils/semaphore.test.ts` (cap never exceeded, FIFO, release-on-reject). Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` (#24, gate G5). **Dedup-gate correctness fix (#24 follow-on):** the old serial gate (`pinned.has`, set only AFTER a successful pin) could not survive the deferred fetch (pins land post-walk), so it became a synchronous `scheduled` set claimed pre-fetch. That set was never cleaned when an OPTIONAL-boundary fetch REJECTED — so a name that failed as optional via one parent, then was REQUIRED via another (later-visited) parent, hit `scheduled.has` → early-return → silently dropped a required dep (and its subtree) while the install reported SUCCESS; real npm and the old `pinned.has` walk ABORT. Fix: on optional-boundary fetch rejection roll back the synchronous claims this visit made (`scheduled` entry, plus the `flatByName` first-wins claim iff this visit owns it) before re-throwing to the parent's optional catch, so a later required visit re-attempts and aborts as npm does. Guard: new `src/installer-concurrency.test.ts` ("a failed OPTIONAL-boundary fetch does not poison a later REQUIRED visit of the same name") — graph root→a(req)→shared(OPTIONAL, fetch rejects), root→b(req)→shared(REQUIRED)→deep(req), a-before-b ⇒ install MUST throw.

### Added

- **Package.json-driven install + `.bin` launcher shims (M11).**
  `install({ vfs, cwd, registry })` now reads `<cwd>/package.json`, deriving the
  root name/version, `dependencies`, `devDependencies`, root
  `optionalDependencies`, and string-valued `overrides`. Root optionals keep the
  existing warn-and-skip semantics, while `file:`/local paths, `workspace:`,
  git/GitHub shorthand, URL tarball, and npm-alias specs throw named
  `NotImplementedError`s. Package
  install-time lifecycle scripts (`preinstall`, `install`, `postinstall`) also
  throw named `NotImplementedError`s instead of being silently skipped. Registry
  `prepare` metadata is ignored because published tarballs are already prepared.
  Registry manifests and lockfile entries now preserve `bin`; `link()` writes
  containing-scope `node_modules/.bin` LAUNCHER shims (no symlinks per
  ADR-0050) — `#!/usr/bin/env node` + `import('../<pkg>/<bin>')`, not a byte
  copy: a copy breaks bins that resolve relative imports (vite/tsc). Lockfile
  replay recreates them without refetching packuments. The first M11 cut only
  wrote the shims; shell-side `.bin` PATH lookup and owner-worker execution
  landed later, so installed CLIs are now invokable by name. The playground
  `npm install` wrapper and Real Vite worker bootstrap call the
  package.json-driven API.
- **Native-dependency install policy (ADR-0051).** The installer now throws
  `ENATIVEUNSUPPORTED` (with `packageName`/`version`/`reason`/`platform`) when a
  resolved package pins `cpu` to a non-`wasm` set (a compiled artifact rifty
  can't run) and has no shadow substitution. Required natives abort; **optional**
  natives skip-with-warning (inherits `walkAndPin`'s optional catch — esbuild's
  `@esbuild/*` platform optionals skip, Vite still installs); shadow-substituted
  (`bcrypt→bcryptjs`) and pure-JS packages are unaffected. `cpu`-keyed (not `os`)
  to avoid false-positives. `VersionManifest` gains additive `os?`/`cpu?`. New
  `docs/compat/incompatible-packages.md`. Forcing consumer: `opencode-ai`
  (native binary). Tests: `src/installer-native-policy.test.ts`.

### Fixed

- **Unconstrained installs prefer the registry `latest` dist-tag over higher prereleases.**
  `npm install prettier`/`{ prettier: '*' }` now resolves the package's
  `dist-tags.latest` first, matching npm's bare-install behavior, instead of
  letting `pickBestVersion('*')` choose a newer alpha such as
  `4.0.0-alpha.13`. Explicit ranges still never silently fall back to
  `latest`; a non-matching range keeps throwing "No matching version".
- **Registry tarball `prepare` metadata no longer blocks installs.** Published
  registry packages can carry `scripts.prepare`, but npm does not run that hook
  when installing dependency tarballs from the registry. The live Vite bootstrap
  hit this on Netlify (`NotImplementedError: npm-client.lifecycle.prepare`) and
  stopped before the dev server could start. Registry packages still hard-fail
  on `preinstall`, `install`, and `postinstall`; root package lifecycle handling
  is unchanged. Guard: `src/installer.test.ts`.
- **Builtin esbuild substitution runs before lifecycle gating.** The installer
  applies the exact synthetic recipe without acquiring the native package, so
  its binary `postinstall` never enters the admitted tree. This covers the Vite
  install path used by the Netlify playground smoke. Guard:
  `src/installer.test.ts`.
- **Semver prerelease-exclusion (node-semver rule).** A version carrying a
  prerelease tag now only satisfies a range when some comparator in the matching
  branch shares its exact `[major,minor,patch]` AND carries a prerelease.
  Previously `^4` matched `5.0.0-beta.3` (it sorts below the `<5.0.0` bound), so
  `install({express: '^4'})` resolved to an **express 5 beta**, dragging in
  `body-parser@2-beta` + `raw-body@3-beta` and breaking express@4's body parser.
  This mis-resolved *any* `^X` / range request whenever a next-major prerelease
  existed. Found running real express@4 end-to-end; covered by
  `packages/npm-client/src/semver.prerelease.test.ts`.

### Changed

- **M11 nested install — fast-path replay for nested entries (ADR-0042
  follow-on).** Lifts the temporary opt-out the M11 first cut shipped:
  `createLockfileSource` now resolves each `(name, range, parent)` via
  the new `pinnedEntryForParent` walk-up, so a lockfile carrying
  diamond-conflict nested entries replays entirely from cache instead
  of falling through to live resolve. The walk-up mirrors Node's
  resolver, applied to v3 lockfile keys: starting from the parent's
  install path, check `<scope>/node_modules/<name>` at each ancestor
  scope, take the first hit; root-scope requests (`parentInstallPath
  === ''`) reduce to the previous bare-name lookup. `chooseSource`'s
  `lockfileHasNestedEntries` opt-out is removed. Verified end-to-end
  against the live `express@^4` opt-in: second install over the same
  vfs is 86 packages / 44 ms / 0 packuments / 0 tarballs (first
  install: 18 100 ms / 72 packuments / 83 tarballs).
  - New helpers in `installer-lockfile-reader.ts`:
    `pinnedEntryForParent(lockfile, name, parentInstallPath) →
    { installPath, entry } | undefined` and the `PinnedEntryLookup`
    interface. `lockfileCovers` and `lockfileSubgraph` are routed
    through the walk-up so transitive subgraph divergence checks see
    nested copies too.
  - `ResolutionSource.resolve` signature changes from
    `(name, range, parent: string | undefined)` to
    `(name, range, ctx: { parentName, parentInstallPath })` — the
    lockfile source uses `parentInstallPath` for walk-up; the
    registry source keeps using `parentName` for `parent>child`
    override scope.
  - `ResolvedPin` gains an optional `installPath` field. When set
    (lockfile-source replay), the walk honours it verbatim, which
    keeps on-disk placement matching the lockfile even if the
    operator reorders `dependencies` between installs. When absent
    (live-source), the walk computes placement via the existing
    first-wins-flat + nest-on-conflict rule (now extracted as
    `choosePlacement`).
  - `EBROKENLOCK` messages on missing or malformed entries now
    include the resolved install path / the parent path used for
    walk-up, surfacing which scope the lookup gave up on.
  - Behavioural regression-detector lives in
    `tests/integration/nested-install.test.ts` test #2: it now
    asserts `second.calls.packument === 0` (previously
    `toBeGreaterThan(0)` — the opt-out cost) and adds a sorted-deep-
    equal on the resolved set's `installPath` shape across the two
    installs.
- **M11 nested install (ADR-0042).** The flat-only linker is replaced
  with first-wins-flat + nest-on-conflict placement, driven by
  `walkAndPin` in `installer.ts`. Diamond version conflicts no longer
  throw `EVERSIONCONFLICT`; instead the second version installs at
  `<parentInstallPath>/node_modules/<name>` and both placements coexist
  on disk and in the lockfile. Lockfile entries are now keyed by
  install path (`node_modules/<name>` for hoisted, full path for
  nested) — npm-v3 compatible shape. The opt-in live `express@^4`
  install now succeeds end-to-end (86 packages, `ms × 5`, `debug × 3`,
  `statuses × 3`, etc.); closes M9's "Nested install for version
  conflicts" open-acceptance item.
  - `ResolvedPackage` gains an optional `installPath` field; `link()`
    writes by that path; `buildLockfile` keys by it.
  - `createRegistrySource.resolve` no longer throws
    `EVERSIONCONFLICT` — placement moves to the walk.
  - `chooseSource` opts out of the lockfile fast path when the
    existing lockfile contains any nested entry (the fast-path
    resolver still does bare-name lookups); falls through to live
    resolve, which knows how to re-derive nesting. Lifting that opt-
    out is a follow-on (superseded by the entry above on
    2026-05-27).
  - Semver `matchBranch` now strips operator-trailing whitespace
    (`>= 2.1.2 < 3` ≡ `>=2.1.2 <3`) — npm packuments emit the spaced
    form for transitive constraints and the live express graph hit it
    immediately.

### Fixed

- **Algorithm-aware integrity verification.** `computeIntegrity(bytes)` was
  hard-coded to SHA-256, but every modern npm packument carries a
  `sha512-…` `dist.integrity` since npm@5. The live-express smoke run on
  2026-05-27 failed with "expected sha512-…, got sha256-…" for every real
  package fetched from `https://registry.npmjs.org`. The function now
  accepts `(bytes, algorithm)` with `algorithm` defaulting to `'sha512'`,
  and `fetch-and-unpack` parses the algorithm from the supplied
  `spec.integrity` so the verifier and the spec always agree. New
  exports: `IntegrityAlgorithm` (the supported alphabet) and
  `parseIntegrityAlgorithm(string)` (returns `null` on unrecognised
  prefixes, which `fetchAndUnpackToCache` surfaces as a loud
  `EINTEGRITY` "Unsupported integrity algorithm" — never a silent fall
  through to a wrong-algorithm comparison). The vendored
  integration fixtures (ADR-0021) keep their `sha256-…` pins; the
  algorithm parser handles both transparently.
- **Partial-version ranges in semver.** `parse('4')` returned `null`
  because the regex required three dotted components, so `matchesRange('5.2.1', '^4')`
  evaluated to `false` and the installer fell through to a silent
  `dist-tags.latest` (resolved express to 5.x instead of the requested 4.x).
  Added a new internal `coerce(base)` that zero-fills missing minor / patch
  for comparator bases; `parse()` itself stays strict for fully-qualified
  released versions. `matchCaret` / `matchTilde` now derive `[min,
  maxExclusive)` bounds per npm semver semantics — including the corner
  cases `~4 ≡ ^4 (>=4 <5)`, `^0 ≡ >=0 <1`, `^0.0 ≡ >=0.0 <0.1`, and
  bare `'4'` acting as the `4.x.x` x-range. `>=` / `<=` / `>` / `<` / `=`
  partial bases zero-fill via a `compareToBase` helper (slightly
  permissive vs node-semver's `>4 ≡ >=5.0.0` interpretation, accepted
  trade-off for installer use). 8 focused regression tests added in
  `semver.test.ts`.
- **No silent `dist-tags.latest` substitution on explicit ranges.** When
  `pickBestVersion(_, '^4')` returned `null` the installer fell back to
  `packument['dist-tags'].latest` regardless of whether the operator had
  asked for a specific range. That silently violated the operator's semver
  intent — exactly what masked the partial-range bug above. The fallback
  now only fires when the range is genuinely unconstrained (`null`, `''`,
  `'*'`, `'latest'`); explicit ranges that match no published version
  throw `No matching version for <name>@<range>`. New `rangeIsUnconstrained`
  helper keeps this symmetric with `matchesRange`'s special-cases. Two
  new tests in `installer.test.ts` pin the contract.

### Changed

- **Hard-throw on malformed lockfile entries (follow-ups doc item #21).**
  `createLockfileSource.resolve` now throws `EBROKENLOCK` when an entry is
  missing or missing `resolved`/`integrity`. Previously the lockfile fast
  path returned `null` on these and the walk silently stopped with a
  partial pinned set — corruption that looked like network slowness in
  user reports. `ResolutionSource.resolve` return type narrows from
  `Promise<ResolvedPin | null>` to `Promise<ResolvedPin>`; the
  silent-stop branch in `walkAndPin` is removed.
- **Test fixtures consolidated.** Five npm-client test files
  (`installer.test.ts`, `installer-lockfile.test.ts`,
  `installer-peer-optional.test.ts`, `installer-pipeline.test.ts`,
  `unpacker.test.ts`) shared a hand-rolled `buildHeader` +
  `makePackageTarball` helper that had drifted across copies. They now
  import from `packages/npm-client/src/_test-fixtures/tar-builder.ts`;
  ~290 lines of duplicate test code deleted. The shared module is
  test-only (no public re-export).

### Added

- `fetchAndUnpackToCache(spec, ctx)` — single source of truth for the
  `cache → fetch → integrity-check → write` trio used by both the lockfile
  fast path and the live-resolve path. Lives in `src/fetch-and-unpack.ts`;
  exported as an internal helper (not part of the public API, no
  `src/index.ts` re-export — these call sites are intra-package). Closes
  D-F from the 2026-05-26 architecture review: previously the two pipelines
  had been copy-pasted (`installer.ts:96-121` vs `:189-211`) and had
  already drifted. See `### Fixed` below for the behavior unification.
- `LockfileEntry.peerDependencies` (optional). Persisted on each
  non-root entry so the lockfile fast path can run the same
  missing-peer warn pass as the live-resolve path without re-fetching
  every packument. Backward-compatible: pre-existing v3 readers (including
  npm itself, which has stored this field on `lockfileVersion: 3` entries
  since npm 7) ignore unknown fields; consumers that don't care simply
  skip the warn pass. **Peer-warning strategy choice (D-F):** we picked
  *persist on lockfile entry* over *recompute from packument*. Recomputing
  on every fast-path install would have required a packument round-trip per
  package, defeating the ADR-0023 cache benefit and re-introducing exactly
  the latency the lockfile reuse exists to avoid. Persisting in the lockfile
  is O(1), backward-compatible, and what npm itself does.
- Semver matcher (`matchesRange`, `pickBestVersion`) supporting exact, `x`-ranges, caret/tilde, comparator sets.
- `RegistryClient` with pluggable fetcher; `getPackument(name)` and `getTarball(name, version)`.
- gzip + tar unpacker (`extractTarGz(bytes) → Record<path, bytes>`).
- `install(name, range, opts)` end-to-end: resolve → fetch tarball → unpack into `node_modules/<name>/`.
- Lockfile reader/writer (npm v3 shape).
- Shadow-registry override hook (D-005) ahead of resolution.
- `getRegistryBaseUrl()` factory: single source of truth for the registry URL,
  reads `globalThis.__RIFTY_REGISTRY_URL__` (playground bootstrap),
  `globalThis.import.meta.env.RIFTY_REGISTRY_URL` (Vite build env),
  `process.env.REGISTRY_BASE_URL` (Node/test harness), falls back to
  `/npm-registry`. Closes the D-004 / ADR-0028 hardcode.
- Peer-dependency check: after resolve, every package's `peerDependencies`
  is matched against the installed set; missing peers are warned via
  `console.warn` (one line per missing peer). Range checking is left for the
  full peer-resolution milestone.
- Optional-dependency support: `optionalDependencies` entries are attempted
  during resolve; failures are warned and skipped instead of aborting.
- Tar unpacker: GNU long-name (`L`) and long-linkname (`K`) extension blocks
  are now decoded. Symlink entries (typeflag `'2'`) throw
  `NotImplementedError('npm-client.tar.symlink')` instead of being silently
  dropped, so the failing package is visible in the trace.
- Proper pre-release version comparison per semver §11.4 (numeric identifiers
  compare numerically, non-numeric lexicographically, numeric < non-numeric,
  shorter set < longer set). Fixes `1.0.0-alpha.2 < 1.0.0-alpha.10`.

### Changed

- Install pipeline unified — single traversal driver (`walkAndPin`) with two
  pluggable `ResolutionSource` implementations (`createLockfileSource` /
  `createRegistrySource`). The lockfile-fast-path and live-resolve pipelines
  no longer carry two copies of the traversal loop, the `Pinned =
  (lockfileEntry | manifest) → PinnedPackage` adapter, or the peer-deps
  hydration check; one `pinToPackage` adapter is reached from a single
  place. `install()` is now ~30 lines orchestrating four collaborators
  (`chooseSource` → `walkAndPin` → `link` → `writeLockfileIfChanged`).
  Public API (`install`, `InstallOptions`, `InstallResult`) is unchanged.
  Closes the P0 finding from the 2026-05-26 npm-client audit. No new
  external dependencies and no new files.
- Built-in override table moved out of `src/overrides.ts` into the new
  `@riftydev/shadow-registry` workspace package (ADR 0015). Public API
  (`resolveOverride`, `OverrideMap`) is unchanged.
- `RegistryClient` default `baseUrl` now resolves through `getRegistryBaseUrl()`;
  explicit `baseUrl` option still wins. Existing tests that pass a `baseUrl`
  are unaffected.

### Fixed

- A corrupt `package-lock.json` now throws
  `Error('lockfile corrupt at <path>: <message>', { cause })` instead of being
  silently treated as missing. The previous behaviour quietly re-resolved and
  overwrote the corrupted file.
- `readExistingLockfile` now throws
  `NotImplementedError('npm-client.lockfile.v{1,2}')` when it encounters
  npm 5/6/7-era lockfiles (`lockfileVersion: 1` or `2`) instead of silently
  returning `null`. The previous fallthrough caused `install` to do a full
  fresh resolve and overwrite the user's lockfile with a v3 — data loss
  disguised as caching. Callers see the gap loudly.
- `install` no longer rewrites `package-lock.json` when the serialized
  content is byte-identical to what's already on disk. Both the cache-hit
  fast path and the live-resolve path now go through
  `writeLockfileIfChanged`, which honours the ADR-0023 promise of a stable
  user-visible mtime when the install was a functional no-op.
- Lockfile fast path now re-applies overrides (user + baked-in) before
  replaying pins (P1 semantic divergence fix, ADR-0023 §"Implementation
  notes (2026-05-26)"). Previously, adding an `overrides` entry that
  redirected a locked package to a different name silently no-op'd until
  something forced a full live resolve — the fast path replayed the
  original pin and ignored the override. Now each top-level request and
  every transitive subgraph entry is walked through `resolveOverride()`;
  any redirection (different name, or a tighter range that the locked
  version no longer satisfies) triggers a fallthrough to live-resolve,
  treated as a cache miss. Coverage: 3 unit tests in
  `installer-lockfile.test.ts`.
- **Live-resolve path now verifies fetched-tarball integrity** against the
  pinned hash (manifest's `dist.integrity` or, on a partial re-resolve,
  the lockfile entry's `integrity`). Previously the live path's silent
  acceptance of any bytes the registry returned was a "no silent stubs"
  violation — a registry returning the wrong tarball for a (name, version)
  pair would propagate unnoticed into `node_modules`. Throws
  `EINTEGRITY` (matching the fast path's behavior) on mismatch. This is
  the network-side half of the D-F drift; the cache-side half (existing
  ADR-0023 "tampered cache → refetch" corruption guard) is preserved
  verbatim — `VfsTarballCache.get` still returns `null` on integrity
  mismatch so that operationally common disk corruption stays
  self-healing instead of being a hard failure. The trade-off (loud-throw
  on network bytes vs self-heal on cache bytes) is documented inline at
  the top of `fetch-and-unpack.ts`. Coverage: 5 unit tests in
  `fetch-and-unpack.test.ts` + 2 pipeline tests in
  `installer-pipeline.test.ts`.
- **Lockfile fast path now emits the missing-peer warning pass.**
  `peerDependencies` is hydrated from the lockfile entry into the
  in-memory `PinnedPackage` record before `warnUnsatisfiedPeers()` runs.
  Previously the fast path silently skipped the warn pass because v3
  lockfile entries did not carry `peerDependencies`; user-observable
  behavior thus diverged between an install that hit the cache and one
  that didn't. Both paths now produce the same `console.warn` output for
  the same input. Coverage: 1 pipeline test in `installer-pipeline.test.ts`.

### Dependencies

- Added workspace dependency on `@riftydev/io` for `NotImplementedError`. No new
  external npm dependencies.

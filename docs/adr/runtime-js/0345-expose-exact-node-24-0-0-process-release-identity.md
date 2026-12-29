# ADR 0345: Expose exact Node 24.0.0 process.release identity

Status: Accepted
Date: 2026-08

> TL;DR: every rifty Node process exposes the exact non-LTS Node v24.0.0
> `process.release` object, including descriptors and per-process isolation.

## Context

ADR-0164 fixes Node 24 as rifty's parity target and the runtime already exposes
`process.version === 'v24.0.0'` plus `process.versions.node === '24.0.0'`.
Official Node v24.0.0 reports:

```js
{
  name: 'node',
  sourceUrl: 'https://nodejs.org/download/release/v24.0.0/node-v24.0.0.tar.gz',
  headersUrl: 'https://nodejs.org/download/release/v24.0.0/node-v24.0.0-headers.tar.gz'
}
```

The outer property and all three fields are non-writable, enumerable, and
configurable. The release object remains extensible and is not frozen. v24.0.0
was not an LTS release, so it has no `lts`; non-Windows builds have no `libUrl`.

Exact `sass@1.100.0` uses two Node selectors. Its bootstrap checks
`process.versions.node`, then its path API checks
`process.release.name === 'node'`. Rifty had the first field but not the
second, so real Chromium reached the exact facade yet `compile()` rejected with
`The compile() method is only available in Node.js.`. Faking this inside the
Sass facade would leave every other Node consumer with the same runtime gap.

## Decision

- Add the exact Node v24.0.0 release values to the shared process identity.
- Every `NodeProcess` owns a fresh release object. Match Node's outer and inner
  descriptors; preserve extensibility and configurable deletion without
  leaking mutation across processes.
- `name: 'node'` is the same compatibility identity already carried by
  `version`/`versions.node`, not an OS claim. ADR-0026's honest
  `platform: 'rifty'` and `arch: 'wasm'` remain unchanged.
- Keep the release version coupled to the single identity constant. A future
  parity-target change updates version, URLs, tests, and public changelog
  together.

## Consequences

- Node packages can use the standard release identity instead of a
  package-specific selector shim.
- Node v24.0.0 values and descriptors become public compatibility commitments.
- The separate `process.versions.node` honesty question remains in
  `runtime-js/process-versions-node-honesty`; this decision does not change its
  value or ADR-0026's platform/architecture boundary.

## Corrections

- 2026-11-17 — every guest `process` (each `NodeProcess`, the same-realm child
  object) carries Node's own brand: own `Symbol.toStringTag: 'process'`
  (writable, non-enumerable, non-configurable) → `String(process) ===
  '[object process]'`. Compatibility identity like `name: 'node'`, not an OS
  claim; ADR-0026's `platform`/`arch` unchanged. The same-realm object also owns
  a fresh `versions` copy, which brand-based detectors read next. Consumer:
  pdfjs-dist@6.5.438 / pdf-parse@2.4.5 `isNodeJS`. Proof: parity
  `process/to-string-tag{,-same-realm,-eval}`.
- 2026-12-11 (ADR-0601) — guest `arch` amended from `'wasm'` to `'wasm32'` across `process.arch`, `os.arch()`, and `os.machine()` (`NODE_PROCESS_IDENTITY`); `process.platform === 'rifty'` and `process.release` remain unchanged.
- 2026-12-23 — the claimed release is **v24.16.0**, not v24.0.0 (manager decision; the user may
  overturn it). Everything else rifty claims is that Node: the parity oracle and every shipped lib
  source (ADR-0573–0580). 24.0.0 was a second, older claim, and packages acted on it: of the 4348
  installed by a scan of the 2026-12-23 ecosystem surveys (275 of the 295 cases), 204 exclude 24.0.0
  in `engines` and admit 24.16.0 (Babel 8, Angular 22, Nuxt 4, jsdom 31, tsup 9, Prisma 8), and tsx,
  Sentry, import-in-the-middle and alchemy pick their module-hook API by it.
  - One constant (`machine-identity.ts`) for every host, isolate guest included: `version`,
    `versions`, `release` with `lts: 'Krypton'` and the v24.16.0 URLs, key order as Node.
  - `versions` names only what is true here. `node`: the claim. `zlib` `1.3.1-e00f703`: rifty
    computes zlib with that very source (ADR-0573). `v8` stays `13.6.0`: that Node's V8 line without
    its build (`13.6.233.17-node.49`), because the engine is the host's, not that build. core-js picks
    polyfills by it (13.6 → "136"); Chromium 148 is newer, so it understates, never promises
    a missing feature there. The other 26 keys stay absent: this constant answers for every
    host, so a key needs Node's own library whole on each of them. `modules`/`napi` would advertise
    native addons rifty cannot load; `openssl` 3.5.6 (ADR-0630) is not in the isolate guest. Which
    libraries rifty has, and where: `runtime-js/process-versions-dependency-keys`.
  - `platform`, `arch`, `argv0` unchanged (ADR-0026, ADR-0601). A claimed version moves this constant
    too (`toolchain-build/claimed-node-version-move`). A member Node 24.16.0 has and rifty lacks
    stays a loud throw; the version makes no promise about it.
  - Closes the honesty question this ADR left open: `versions.node` names the Node whose behaviour
    rifty is proven against; `platform: 'rifty'` and `versions.rifty` say that it is not that binary.
- 2026-12-28 — The program's name is Node's (manager decision, reversible): `argv0` and `title` `node`, `execPath`
  `/usr/local/bin/node` (were `rifty`, `/usr/local/bin/rifty`). A warning's hint, a usage line and a program that
  looks for `node` by its `execPath` name a command that exists; no `rifty` command ever did. The path is the one
  the machine already ran, so the special cases for the old path are gone. `platform`, `arch` and `versions.rifty`
  stay: a program that asks what it runs on is told.
- 2026-12-28 — `versions.openssl` (manager decision): `3.5.6` where `node-crypto.wasm` loads, that Node's own
  OpenSSL (ADR-0630); no key in the isolate guest, which has no such file. So the constant is one for each host.
  The number is read from the built wasm (`generate-node-crypto.mjs`), so it moves with it. Consumer: `ssh2`
  `install.js`, which takes its first digit for `node-gyp` and died of a TypeError without it.
- 2026-12-29 — `versions.modules` is `137`, Node 24.16.0's (undoes its part of 2026-12-23). Programs read it as Node's age,
  not as leave to load addons, and an absent one as an ancient Node, silently: `spdy` 4.0.2 then puts `util._extend`
  in `Object.assign`'s place for the whole program (shields: `joi` fails in another place each run), webpack
  (`FileSystemInfo.js`) holds that Node has no ES modules. An addon's loader asks for a build of `rifty-wasm32` and finds
  none, as before. `napi` stays absent: only such loaders read it.

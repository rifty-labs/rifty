# Incompatible packages

rifty runs **JavaScript + WASI WebAssembly only**. It can never load native
`.node` addons (node-gyp) or execute native compiled binaries (ELF / Mach-O /
PE). This is a fundamental limit of the architecture, not a bug — see
`CLAUDE.md` non-goals and D-005 (`docs/adr/npm-client/0006-shadow-registry.md`).

## What the installer does (ADR-0051)

At resolve time, `@riftydev/npm-client`'s installer flags a package as
native-incompatible when its manifest pins a **`cpu`** constraint to a non-empty
set that excludes the WebAssembly targets rifty can execute (`wasm`, `wasm32`)
— the reliable marker of a compiled native artifact. (`os`-only is *not* a
trigger: many pure-JS packages pin `os` for soft warnings, and `cpu`-less
natives are rare.)

- **Required** native dep (or a native top-level request) → the install
  **aborts** with `ENATIVEUNSUPPORTED` (`err.code`), carrying `packageName`,
  `version`, `reason`, and `platform: { os, cpu }`.
- **Optional** native dep (`optionalDependencies`) → **skipped with a warning**,
  matching npm's non-fatal-optional contract. This is why esbuild's `@esbuild/*`
  platform binaries (optional) are skipped and Vite still installs.
- A package with a **shadow-registry substitution** (a user `overrides` value
  naming a package, or the builtin recipe table, D-005) is materialized from
  its exact synthetic or registry-backed recipe *before* the check, so it
  never trips. A user override npm reads as a version/range (`"pkg": "1.2.3"`,
  `"pkg": "^1"`, `latest`) is the dependency's spec, not a substitution: the
  check and the builtin recipes apply as for a declared `pkg@1.2.3` (ADR-0451). Baked
  substitutions are **never silent**: the install output names the shadow
  registry for every materialization
  (ADR-0188). An installed version outside a shim's proven range (rollup: only
  one with native builds) fails loudly
  with `NotImplementedError('shadow-registry.<pkg>@<version>')` — a stale shim
  is never applied silently.

## Known native-incompatible packages

| Package | Why | rifty status |
|---|---|---|
| `opencode-ai` | Distributed as a native binary (`bin: opencode.exe`, `os`/`cpu`, platform-binary optional deps). | ❌ `ENATIVEUNSUPPORTED` — cannot run; no JS port. |
| `better-sqlite3` | node-gyp native addon. | ❌ — use `sql.js` / `@sqlite.org/sqlite-wasm` via an `override` (D-005). |
| `bcrypt` | Native addon. | ⚠️ ceiling: every `bcrypt` range installs, with its native binding replaced by `bcryptjs@3.0.3` beside it (the install says so). Your own `npm:` alias for `bcrypt` is installed as written. `package-lock.json` has both, and real `npm ci` takes it. `hash`/`compare` and their sync forms run, from ESM and CommonJS, over a string or a `Buffer` (any bytes, a raw digest too): with a well-formed `$2a$`/`$2b$` salt or hash of cost 4–30 and well-formed text, the same hashes and answers as native `bcrypt` 6.0.0 (`tools/shadow-registry/src/bcrypt-shim.parity.test.ts`). ⚠️ Unlike native: a string with a lone surrogate, or of 255 and more bytes with a `$2a$` or `$2$` salt, can hash to another string (a `Buffer` does not); a cost of 31, or rounds above it, runs 2^31 rounds, in the sync forms on the calling thread, where native refuses at once or takes the low 8 bits; a malformed 60-character hash makes `compare` throw or reject where native answers `false`; `hash` without a salt takes 10 rounds in the sync form and, given only a callback, never calls it, as `compare` without a hash; negative, infinite and fractional rounds differ; a string or a `Buffer` of 128 MiB and more throws (a `Buffer` with a `$2a$` or `$2$` salt does not); a `$2y$` salt hashes where native throws, and compares `true` where native answers `false`, a `$2$` hash compares `false` where native answers `true`; `genSalt` and `genSaltSync` ignore the minor (`'a'` gives `$2b$`); `getRounds` of a non-hash is `NaN` or a number, not an error; argument errors carry bcryptjs's texts (`Illegal arguments: …`, `Invalid salt version: …`), and some are thrown at the call where native rejects (`backlog/npm-client/bcrypt-shim-native-divergences`). `tests/browser-unit/npm-real-project.spec.ts` |
| `fsevents` | macOS-only native; always an `optionalDependency`. | ⏭️ skipped with warning (non-fatal). |
| `prisma` / `@prisma/client` 6 | The CLI starts, then downloads a native `.node` engine from a host without CORS. | ❌ installs, but no `prisma` command and no query runs. Prisma 7 has no native query engine and installs as npm installs it; running it is untested. |
| `@esbuild/<platform>` | esbuild's native platform binaries. | ⏭️ substituted: The requested upstream `esbuild-wasm` version is installed and its stock Node API delegated to; with COI its bin too. Verified 0.21.5/0.25.12/0.28.2; other versions ⚠️ not verified. ❌ Without COI the synchronous calls of 0.14.27 and older are refused by name. ❌ `esbuild-wasm` 0.14.28–0.15.14 does not start, in Node 24 either (`Cannot set property crypto`). No-COI runs it through SW children; its CLI is the facade gap `esbuild.cli`. No preview1 alias. Vite 8 uses oxc/Rolldown. Load-time twin catalogue (`@riftydev/shadow-registry/twins`): ⚠️ `esbuild` `>=0.17.0 <0.29.0` redirects `lib/main.js` and `bin/esbuild` to same-version `esbuild-wasm` on unmodified npm/pnpm trees (`require.resolve('esbuild')` returns the twin path; the sync API runs as on Node, over a `worker_threads` Worker or, with `ESBUILD_WORKER_THREADS=0`, `execFileSync`; out-of-range/absent/drifted twins throw `NotImplementedError('twin-catalogue.esbuild@<ver>.{range,missing-twin,entry-drift}')`). |
| `lightningcss-<platform>` | lightningcss's native bindings. | ⏭️ substituted by upstream `lightningcss-wasm` of the requested version, see [lightningcss.md](./lightningcss.md). Only twins of the proven range `^1.23.0`; outside it `NotImplementedError('shadow-registry.lightningcss@<version>')`. A lock pinning an older lightningcss: `npm install lightningcss` re-resolves the declared range; a range that does not reach 1.23.0: `npm install lightningcss@^1.33.0`. Load-time twin catalogue (`@riftydev/shadow-registry/twins`): ⚠️ `lightningcss` `^1.23.0` redirects `node/index.js` → `wasm-node.cjs` and `node/index.mjs` → `wasm-node.mjs` on same-version `lightningcss-wasm` (`require.resolve('lightningcss')` returns the twin path; inherits upstream `projectRoot` CSS-module hash ceiling; out-of-range/absent/drifted twins throw `NotImplementedError('twin-catalogue.lightningcss@<ver>.{range,missing-twin,entry-drift}')`). |
| `@rollup/rollup-<platform>` | rollup's optional native binaries. | ⏭️ skipped. ⚠️ ceiling: rifty-patched bytes, `rollup` 4 and 5 only (install-time shadow shim patches `rollup/dist/native.js` to `@rollup/wasm-node` of the same version, under an `npm:` alias in `package.json` too, ADR-0188). Two rollups side by side (`"r": "npm:rollup@5"` beside `"rollup": "^4"`) install, each with its own parser. `npm install rollup` with no version gives 5.x: 5.2.1 with `@rollup/plugin-{node-resolve,commonjs}` builds the same bytes as Node, COI and no-COI, rifty's npm and the original one (`tests/{browser-unit,no-coi}/rollup-5.spec.ts`). ✅ Rollup 1, 2 and 3 are plain JavaScript: they install and run as published (`tests/browser-unit/rollup-before-4.spec.ts`: rollup 2.80.0, Vite 4.5.14). Vite over them with COI (without it by hand, 2026-12-29: 2.7.13, 3.2.11 and 4.5.14 build Node's files); latest patch of every minor tried 2026-12-23: ✅ `vite build` works in 2.6, 2.7, 3.1, 3.2 and 4.0–4.5; ❌ 2.0–2.5 install but do not build (terser: `NotImplementedError('worker_threads.Worker.eval')`); ❌ 2.8, 2.9 and 3.0 install but do not build (`esbuild-wasm` 0.14.54, row above). A later major with native builds: `NotImplementedError('shadow-registry.rollup@<version>')`. Load-time twin catalogue (`@riftydev/shadow-registry/twins`): ⚠️ `rollup` `^4.2.0` and `^5.0.0` redirects only `dist/native.js` to same-version `@rollup/wasm-node/dist/native.js` on unmodified npm/pnpm trees (pure-JS rollup files load untouched from the original tree; `require.resolve('rollup/dist/native.js')` returns the twin path; `<=4.1.6` refused as `twin-catalogue.rollup@<ver>.range`). Vite 8 parses via `rolldown/parseAst`, not rollup — no rollup shim in a Vite 8 tree. |
| `@rolldown/binding-<platform>` | Rolldown's native platform bindings. | ⏭️ skipped for native platforms; `@rolldown/binding-wasm32-wasi` installs automatically under `cpu=wasm32` (no load-time redirect/fallback hook needed) and runs through `node:wasi` + kernel-backed `worker_threads`. ⚠️ ceilings: requires threads that share memory: without COI the binding is refused where it runs (`worker_threads.Worker.shared-memory`), the program ends with exit code 1, and `npm install` warns of it; Vite 8 and what is built on it do not start there (`backlog/npm-client/rolldown-wasm-shared-memory-ceiling`) and reserves 1 GiB initial shared linear memory per COI process (`initial: 16384` pages); also proven in the Vite 8.0.16 (`@emnapi/core@1.10.0` backport, `@napi-rs/wasm-runtime@1.1.6` override) and Vite 8.4.1 closures. |
| `@tailwindcss/oxide-<platform>` | The scanner of Tailwind CSS 4, native. | ⏭️ skipped for native platforms; `@tailwindcss/oxide-wasm32-wasi` installs and runs with COI (browser-unit `vite-tailwind`). ❌ Without COI Tailwind 4 installs and does not build: the scanner starts threads that share memory, and `vite build` exits 1 with `Not implemented: worker_threads.Worker` (`@tailwindcss/vite` 4.3.5 on Vite 7.3.8, no-COI `no-coi-vite-older`). No way around it without other bytes (probe 2026-12-29, oxide 4.3.5): its rayon 1.13.0 would work on the current thread if starting one gave `Unsupported`, but wasi-libc turns every refusal of `thread-spawn` into `EAGAIN`; `RAYON_NUM_THREADS=1` still starts one thread; Tailwind publishes only `wasm32-wasip1-threads` (`backlog/npm-client/no-coi-tailwind-4-scanner-needs-threads`). |
| napi-rs packages that declare a WebAssembly build and do not list it: `oxc-parser` `>=0.143`, `rolldown` 1.2.2–1.2.18, `unrs-resolver` 1.13, `@node-rs/*`, `snappy`, … | Their `napi` field names the build; `optionalDependencies` does not, so npm installs none. | ✅ `npm install` and `npm ci` add it at the package's version, say so in one line and leave `package-lock.json` as npm writes it (ADR-0745). `npm ls` marks it and what it needs `extraneous` and exits 0; `npm prune` would remove it, the next install brings it back. Declared and not on npm (`nx`): a warning by name. COI, as Node: Storybook 11.1 `build` and `dev` (Vue, React; an edit reaches the page), Storybook 8.6 of `bulletproof-react`, Vite 8 with UnoCSS 66 (icons, attributes, `@apply`; `vitesse-lite`), knip 6 (`shadcn-admin`), Express with argon2 and bcrypt, `@node-rs/{argon2,bcrypt,xxhash}`, `snappy`, `rolldown` 1.2.18 (`tests/browser-unit/wasm-bindings.spec.ts`). No-COI: knip and UnoCSS (Vite 7) run, `oxc-parser` having a build without threads. ⚠️ The others have only one with threads: the synchronous functions of `@node-rs` run (`tests/no-coi/no-coi-wasm-bindings.spec.ts`); an asynchronous one prints `NotImplementedError('worker_threads.Worker')` and does not end by itself; `rolldown` is refused where it runs (row above). |
| `@parcel/watcher` | Native filesystem watcher addon. | ⚠️ ceiling: 2.2.0 and later 2.x. The package runs as published over rifty's own binding (ADR-0730); a `@parcel/watcher-rifty-wasm32` you install wins. `subscribe`, `unsubscribe`, `writeSnapshot`, `getEventsSince`, `ignore`, argument checks and error texts as its Linux build: a write (one that leaves size and times too), a new file, a removal, `chmod`, `chown` and `utimes` of a file, `mkdir`, `rm -r`, a rename and a link give the same events (`tests/{browser-unit,no-coi}/parcel-watcher*.spec.ts`). It looks every 250 ms and sees only what a step left: a file saved through a temporary one, or renamed onto, is `update` (native `create`); a renamed directory lists what is in it too (native: the two names); a file written at once into a new directory is told of (native may miss it); a file made and removed between two looks is not; nor is a write in the same millisecond as the last one seen that leaves the file's size and time (the store's clock counts milliseconds); `utimes`, `chown` or a same-mode `chmod` of a directory gives nothing (native `update`); an edit under a renamed directory has its new name (native the old one); a root renamed and made again between two looks is told of with all that was in it. A snapshot has all that its own `ignore` leaves (native, while the directory is subscribed to: what that subscription's leaves). `backend` is not read: there is one (native `brute-force` ends the process). A write anywhere has it read its whole tree again, so leave out `node_modules` by `ignore`, as the tools do (with isolation a directory of some 13 000 names cannot be read: `subscribe` is refused, a running subscription ends with that error, `backlog/runtime-js/readdir-of-large-directory-over-ring`): 20 000 files hold the watching process for 1 s at each write (without isolation: 45 ms in the main program, but 3 ms a file in a child process: 1 200 files, 3.3–4.3 s, `backlog/perf/no-coi-child-watch-reads-tree-per-file`; Chromium 148). Inside a jest test `require('@parcel/watcher')` fails with `No prebuild or local build of @parcel/watcher found`: jest looks for the binding as a file, by its own resolver. A `RegExp` in `ignore` that C++ `std::regex` does not know (lookbehind) works; natively it ends the process. 2.2 and 2.3 build their addon at install: `npm install` ends with 1 and `gyp ERR!` that names the package and its version, and leaves no `node_modules`; `npm install --ignore-scripts` works. ❌ 2.0 and 2.1: `npm install` fails in `node-gyp rebuild`, and with `--ignore-scripts` the package throws `NotImplementedError('@parcel/watcher@<version>')`. |
| `parcel` 2 | Its other addons: `lmdb`, `@parcel/source-map`, `@parcel/rust`. | ❌ 2.15.4: `npm install` fails in `node-gyp rebuild` of `lmdb`; with `--ignore-scripts` `parcel` exits 1 with `Cannot find module './artifacts/index.rifty-wasm32.node'` (`@parcel/source-map`). |
| A CommonJS file that re-exports a native package (`module.exports = require('lightningcss')`) of a version with no WASM twin, taken by `import` | The package is asked for while the export names are collected, reached or not. | ❌ `NotImplementedError('twin-catalogue.<package>@<version>.…')` before the file runs (an `import()` of the file itself: after it); Node loads it where that line is not reached, and so does rifty under `module.registerHooks()`; there `import { name }` of what the package exports is a `SyntaxError` of a missing export. `require` of the file runs it. |
| `typescript` `>=7` | `bin/tsc` execs a native Go binary from `@typescript/typescript-<os>-<arch>`. | ⚠️ ceiling: `^7.1.2`. `tsc` runs Microsoft's own wasip1 build of the same version and commit, `@typescript/typescript-wasip1-wasm` (upstream: experimental, layout may change), fetched on first use (14 MB); see [TypeScript 7](#typescript-7). 7.0 and prereleases (`rc`, `next`) have no build or no stable one: `NotImplementedError('twin-catalogue.typescript@<ver>.range')`; use `typescript@^7.1.2`, `@6` or `@5`. |
| `next` `>=16`, Turbopack | Turbopack exists only in the native `@next/swc-<platform>` bindings; Next has no wasm build of it and falls back to `@next/swc-wasm-nodejs`, which lacks it. | ❌ `next dev` (Turbopack by default) exits 1 with Next's own `Turbopack is not supported on this platform (rifty/wasm32) because native bindings are not available. … Use the --webpack flag instead.` Pass `--webpack`. Tailwind 4 of `create-next-app` 16.5 comes with Turbopack's loader alone, so under `--webpack` no class of it reaches the CSS, in Node either: `npm install -D @tailwindcss/postcss` and a `postcss.config.mjs` with `export default { plugins: { '@tailwindcss/postcss': {} } };`. No-COI: `startBin` of `next dev --webpack` serves the page (16.5.3, `tests/no-coi/no-coi-ports-event.spec.ts`; `/tmp` made by hand). `next build --webpack` ends there and builds the page in Chromium (`no-coi-next-build.spec.ts`); in Firefox and WebKit it fails on `v8.getHeapStatistics.heap_size_limit`. Left: `backlog/runtime-js/next-dev-webpack` |
| Docusaurus `>=3.10` with `@docusaurus/faster` (what `create-docusaurus` makes) | It bundles with Rspack, whose WASM build does not find the project's `browserslist`: `loadBrowserslist(null, dir)` is empty (1.7.12 and 2.3.7, in Node too), the native one reads it from `package.json`. | ❌ as made: `start` and `build` end with `Rspack cannot parse the browserslist query`. With `future: { v4: true, faster: false }` in `docusaurus.config.js` it bundles with webpack: ✅ COI, by hand 2026-12-29, 3.10.2: `start` with an edit shown, `build`, `serve`. |
| `@astrojs/starlight` | Its search index is made by `pagefind`, a native program without a WASM build. | ⚠️ `astro dev` works, `astro build` ends with 1 (`Failed to install either of [pagefind_extended, pagefind]`). With `pagefind: false` in `starlight({ … })` the build and `astro preview` work, the site has no search (COI, by hand 2026-12-29, 0.43.4). |
| `gatsby` 5 | `lmdb`, a native addon it cannot do without. | ❌ `npm install` ends with 1: `spawn node-gyp ENOENT` (5.16.2, 2026-12-29). |
| `sharp`, `next/image` | `sharp`'s native `@img/sharp-<platform>`. | ✅ COI: npm installs upstream's own `@img/sharp-wasm32`; PNG, WebP and AVIF as that build gives them in Node (the native one differs in PNG bytes). `next build --webpack` and `next start` serve `/_next/image` resized and compressed: `tests/browser-unit/next-image.spec.ts` (16.5.3). A made picture is kept on disk and served from there the next time. ⚠️ Not in a project kept in memory: there Next logs `⨯ … fs.promises.statfs` for each ([fs.md](./fs.md)). ❌ No-COI, a ceiling: `sharp` needs threads over a `SharedArrayBuffer` (one small PNG starts 4 Workers; in Node without them it does not answer); it stops at `NotImplementedError('fs.fstat')`, in a child process at the start of its Worker, and `next build` earlier, at `fs.fsyncSync`. |

## Load-time twin substitution ceiling (disk-readers)

⚠️ COI Workbench Node commands load same-version Rollup `^4.2.0` and
Lightning CSS `^1.23.0` twins for original npm trees (ADR-0614). Set
`packageAcquisition.registryOrigin` and `registryUrl`. First resolution
fetches through that route and checks the twin's own SHA-512. Only requested
packages mount read-only at `/.rifty/twins` in the requesting Worker.
A public project root under `/.rifty` conflicts with this mount.
Durable verified hits work offline. A cold miss names the package and
version. Chromium coverage in `tests/browser-unit/npm-twins.spec.ts`
includes Rollup 4.63.1/4.63.2 and Lightning CSS 1.32.0/1.33.0.

⚠️ In the no-COI SDK set `toolchain.registryOrigin` and `toolchain.registryUrl`.
The SDK finds versions in `node_modules/.package-lock.json` in the entry
directory, working directory and their ancestors. Children request only the
binding they load. In-place commands, linked bins and resident servers prepare
all matching hints before startup. Even `node -e 1` can wait 30 seconds for a
cold binding if the registry stalls. Unrelated launches reuse a failure until
the lock or registry changes. Loading the binding reports the error and lets
the next launch retry. See `backlog/distribution/nocoi-twin-delivery-and-w3`.
The SDK reserves the `/.rifty-twins+` prefix
for its read-only cache. Verified hits work offline with the same registry
configuration. An ephemeral restart can lose a cache populated by a bin
(`backlog/distribution/no-coi-bin-memory-restart`). A package outside those locks fails by name and version.
Run `npm install` or start the program from the project directory.
TypeScript's 14 MB wait for a program that is `tsc` itself.
See `tests/no-coi/npm-twins.spec.ts`.

⚠️ Original npm in both browser hosts uses a rifty adaptation for esbuild
`>=0.17.0 <0.29.0` (ADR-0614; `pnpm install` of 0.18.20 and 0.19.10:
`tests/browser-unit/pnpm-terminal.spec.ts`; an older one ends by its own
`Unsupported platform`). A CommonJS `install.js` main checks the
package CLI in a child. The SDK can discover it before npm writes the hidden
lock. The CLI and `lib/main.js` load the exact-version `esbuild-wasm`.
Through 0.28.2, edited installers, launchers and API files run as written.
**Newer in-range releases use the twin without detecting edits** until
fingerprinted. The API's persisted binary override still takes precedence.
Imports of the installer and an explicit `ESBUILD_BINARY_PATH` keep upstream
behavior. A missing twin fails installation by name and version.
The original tree and public lock stay free of the twin. Run `npm ci` on
the destination machine to restore its own native binaries.

For standalone loaders the caller opts into `@riftydev/shadow-registry/twins` and supplies
`ensureTwin(name, version)` with preinstalled VFS roots. Separate loaders,
including child workers, need their own configuration. The originating
loader's `require`, `import`, `require.resolve`, `import.meta.resolve` and
`createRequire` use the real file's package manifest, including npm aliases
and pnpm links. Only redirected files resolve to twin paths. For example,
`require.resolve('rollup')` stays original and `rollup/dist/native.js` redirects.

- ⚠️ `node_modules`, `package-lock.json` and `pnpm-lock.yaml` stay unchanged.
  The project lock attests the installed packages. It supplies no integrity
  pin for twins supplied separately. The hook checks name, version and target
  file. The caller owns byte integrity. A wrong package or version gives
  `missing-twin`, a missing entry in the matching twin gives `entry-drift`.
- ⚠️ Supply a distinct immutable real root per twin package and version.
  Node and rifty cache loaded modules by filename. Fully invalidate the
  loader before repurposing a root.
- ⚠️ Rollup's WASM binding parses synchronously inside `parseAsync` and
  ignores its cancellation signal (checked at 4.64.5 and 4.70.1).
- ⚠️ Direct disk readers and bundler resolvers see the native wrapper.
  Vite starter builds matched Node hashes. The optimizeDeps probes compared lengths and markers.
  Inlined wrappers can fail at execution. Keep native dependencies external
  to route loads through the hook. See `backlog/runtime-js/load-time-substitution-disk-readers-ceiling`.
- ⚠️ pnpm 11's default `#!/bin/sh` launchers run (`pnpm exec`, the `.bin` path, the bare name),
  node options of the bin's `#!` line included; with 11.5.2 `pnpm run`, `pnpm dlx` and `pnpx` too.
  11.29.1's `pnpm run` needs `trap` and `kill` in its own sh line (`shell.builtin`); its `pnpm dlx`
  runs (by hand, 2026-12-29). The direct Node loader still refuses the launchers
  (`runtime-js.bin-launcher`, `backlog/shell/shell-script-support-surface`).
- ❌ Vite 8.4.2 `build().then(...)` without await exited 0 with no files in
  the npm kernel Worker probe. Awaited builds matched Node on both layouts
  (`backlog/runtime-js/vite8-unawaited-build-exits`).
- ⚠️ Lightning CSS 1.33.0 WASM adds a default initializer in CJS and ESM.
  Native Node exposes only named bindings. Use the named `transform` export.
  Selecting `css.default || css` on the twin loses `.transform`.
- ⚠️ esbuild's sync API was tested in kernel Workers. Same-realm execution
  can block in `Atomics.wait` before an asynchronous worker can respond.

## TypeScript 7

`tsc`, `tsc --noEmit`, `tsc -b` (project references, incremental) and npm scripts give native `tsc`'s
output and exit codes, colours on a terminal included, with the built-in npm and the original one,
with and without COI: `tests/browser-unit/typescript-7.spec.ts`,
`tests/no-coi/no-coi-typescript-7.spec.ts`. `node_modules` and the lock keep the original package.
Needs `registryOrigin`, as every load-time twin.

- ⚠️ Speed is TypeScript 6's in rifty, not native's: `--noEmit` of the create-vite react-ts app 2–5 s
  (native 0.4 s), of hono's 268 files 22–26 s (native 1–4 s, TypeScript 6 in rifty 20–26 s), one
  thread; renderer peak about 1 GB, as TypeScript 6's (2026-12-23, loaded machine).
- ❌ `tsc --watch`: `NotImplementedError('typescript.tsc.watch')`; the wasip1 build has no file watcher.
  `-w` inside an `@file` ends in the Go runtime's own dump instead.
- ❌ The API (`typescript/sync`, `typescript/async`) starts a server through `process.getBuiltinModule`
  and the platform binary: TypeScript's own `Starting or connecting to a TypeScript API server
  requires Node.js 20.16 or later`. Tools on the TypeScript 5/6 API keep needing `typescript@6`, as on Node.
- ⚠️ `tsc --lsp --stdio` starts and answered a hover as native does; no gate covers it. Without COI a
  child has no synchronous stdin ([wasi.md](./wasi.md)): the server sees its end and exits 0 unasked.
- ❌ Without COI, `import('…/typescript/lib/tsc.js')` from inside another program is a loud
  `missing-twin`: the build is fetched for a program that is `tsc` itself.
- ❌ `contentMappers` (tsconfig): the mapper is a process tsc starts, and the wasip1 build starts none:
  its own `pipe: Not implemented on wasip1`.
- ⚠️ `--listFiles` names the standard library `bundled:///libs/lib.*.d.ts`, not a path in the
  platform package; `--help` does not wrap to the terminal's width and `--init` shows no TS logo; `tsc -b --verbose` prints UTC times.
- ❌ Without COI the `vite build` half of a create-vite project's `npm run build` fails, with any `tsc`:
  Vite 8's rolldown needs threads and says `Not implemented: worker_threads.Worker.shared-memory`
  (`backlog/npm-client/rolldown-wasm-shared-memory-ceiling`). `tsc` itself runs.

## Escape hatch

If a package is flagged but you have a pure-JS/WASM replacement, add an npm
`overrides` entry in your `package.json` (or, for broadly-useful cases, a baked
entry in `@riftydev/shadow-registry`):

```json
{ "overrides": { "better-sqlite3": "sql.js" } }
```

A self-map (`"pkg": "pkg"`, or rifty's `"pkg": "pkg@1.2.3"`) bypasses the check
if you're certain a `cpu`-pinned package is actually pure-JS (rare); npm's own
version spelling (`"pkg": "1.2.3"`) does not. See `docs/adr/npm-client/0051-native-dependency-install-policy.md`.

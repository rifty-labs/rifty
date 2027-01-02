# ADR 0622: The no-COI owner's entry holds its composition

Status: Accepted
Date: 2026-12

> TL;DR: the no-COI owner core names no builtin group and no optional part; the module that
> starts it hands `startNoCoiOwner()` (2026-12-29: `noCoiOwner()`) one composition of loaders. The stock owner module lists
> everything and keeps the owner's file and chunk names; an op whose part is absent throws
> `NotImplementedError` naming the capability.

## Context

Epic `no-coi-composable-sandbox`, map item 5. ADR-0616 put the builtin lists at the entry, but
`no-coi-toolchain-owner.ts` and `no-coi-owner-program.ts` still imported every group and every op's
chunk: no entry could leave one out, so no set could be smaller than the stock owner.

## Decision

1. The core is `no-coi-owner-core.ts` (`startNoCoiOwner(composition)`; 2026-12-29: `noCoiOwner(composition)`) and
   `no-coi-program-core.ts` (`install(list)`). `NoCoiOwnerComposition`
   (`no-coi-owner-composition.ts`) holds:
   - `program`: one `import()` of a module that lists the builtin groups and the shell installer
     and installs the program core with them;
   - `childEntry`: base (2026-12-29: gone, below);
   - optional `install` (`installer`, `claims`: capability `npm-install`) and `projectCommand`
     (`shell`).
   Only a part some set leaves out is a field, added by the row that cuts it. The rest stay the
   core's own `import()`: saved toolchain and snapshot application (no row cuts them), twin
   preparation (row 7), `npm-shell-command` (row 5 splits it), the npm image.
2. The stock modules keep the owner's names: `no-coi-toolchain-owner.ts` starts the core with every
   part at its top level, `no-coi-owner-program.ts` lists every group and the shell. The worker entry
   is unchanged. So the core starts while the owner graph evaluates, inside the entry's `import()`,
   as before (2026-12-29: the dispatch starts it, once that `import()` settles, below); the composition is in the owner's chunk, not in the entry every child loads; chunk
   names, the error texts that carry them and the tools keyed on them are unchanged. A set's module
   (fixture: `tests/no-coi/fixtures/no-coi-frontend-build-*`) does the same with its own lists.
3. Each loader is that module's `import()`; the core calls it where it called its `import()`
   before, so ADR-0620's order stands: what is asked beside the runner, what is awaited after it,
   the deadline, `opened()`, the runner's failure first, the busy claim.
4. Absent part → `NotImplementedError`, message ADR-0621 §3, from one string table (op → feature,
   what, capability): `install` → `sandbox.toolchain.install`, `command` → `sandbox.project.run`:
   `Not implemented: sandbox.project.run (the shell is not in this sandbox: add the 'shell' capability)`.
   `install` is checked at the top of `dispatch`, `command` at the top of its branch: before
   anything waits or is claimed. The page sees a rejected
   promise; `project.run()` a `failed` outcome. `npm install` in a composed shell without the
   installer is a shell builtin's throw, so it renders as every builtin's `NotImplementedError` does
   on main (`shell.ts` command catch): stderr `npm: <message>`, exit 1, `exited`. Main differs by
   route: a declared gap thrown by a program the shell runs fails the command with the named error
   (ADR-0445; `no-coi-agent-sdk.spec.ts`, declared gap behind a throw), and so does a shell syntax
   gap. Unifying the two is not this ADR's.
5. No catalog, ids, derivation, protocol field or public export. A typed capability value
   (`{ id, groups, absent, ops }`) is item 7's, when an embedder types names or the owner's and
   child's lists are shown to drift (item 6).

## Consequences

- Stock requests (bench `--runs 0`, base 7aed0eea0, both routes, memory and OPFS): the same files
  under the same names at every stage; the entry and every child's loads byte-equal. Order: the
  same up to siblings of one module's static imports (one batch, asked in one task), which esbuild
  emits in another order because the core's `import()`s are now found before the stock loaders';
  the owner's first six (HTTP/1.1's limit) are the same set. For the same reason the top-level code
  of modules inside shared chunks, and sibling chunks, evaluate in another order (e.g.
  `worker-fs-rpc.ts` first in the kernel/runtime start chunk); what moved only captures primordials
  and sets idempotent `Symbol.for` slots, and no moved module patches a global another reads at load. Bytes, min/gzip: start set
  +0.65/+0.21 KB of 551.3/174.9, all in the owner chunk (refusal table and checks, the
  composition's loaders); the program chunk +0.08.
- Not composed yet, all reached by the stock and every set alike:
  - child processes (row 8): `childEntry`, `installNoCoiChildFsOwner`, the kernel `twin.prepare`
    handler;
  - twin preparation (row 7): on `twin.prepare` from any child, or a project command's twin
    trigger; it imports npm-client itself;
  - the npm image: a project command with `npmImageUrl` runs original npm, `npm install` included,
    whether `install` is composed or not;
  - `#!`/PATH exec for child processes: in the program module's list (`installShell`); `sh` is cut
    with the shell (row 5, Consequences);
  - OPFS storage is composed since row 6, net (resident bin, registry route) since row 4
    (Corrections).
- The core keeps module state; `startNoCoiOwner` (2026-12-29: `noCoiOwner`'s `start`) runs once per Worker.
- 2026-12-20, row 5: shell is the program module's executor value, not a loader: stock hands
  `installProjectShell` (exec lookup + this shell as `sh`), a set without shell hands
  `createExecChildCommands()` (`@riftydev/shell` `exec-commands.ts`), same call, same place, no
  `import()` or await. Exec lookup (`execvp`, `#!`, `reach`) stays in the shell package, under the
  full executor, which hands it the shell as a part: runtime-js cannot import the shell
  (`check:arch`) and the seam (`installChildCommandExecutor`) already takes a value; it imports no
  shell source, so the set requests none (`no-coi-frontend-build-set.spec.ts`). Without shell,
  `/bin/sh` by any spelling and a sh file throw at the call `NotImplementedError` `sh` naming
  'shell', plus that with it sh answers as on stock, which refuses some sh invocations and a sh
  file outside a COI Worker (deferred to, not listed); a command of sh
  (`ls`, `npx`) throws `child_process.spawn.shell-command` naming 'shell', on stock it runs (ADR-0595). A file, `PATH` name, `node`, ENOENT, EACCES, the npm image's `npx` as on stock
  (`no-coi-uncomposed-module.spec.ts`, owner and child; `exec-commands.test.ts`). Open:
  `spawnSync`/`execFileSync` of sh look up first, so 'shell' comes before their own refusal, which
  the shell does not lift; the tier's first is a stock reorder (runtime-js). No package export
  (item 7). Row 4's command runs without net (drain, listen) take the set's `?command` variant: the
  set with the project command.
- 2026-12-20, row 3: `vmEngine: 'quickjs'` on a composition without vm refuses nothing at start
  (not a refusal of every program, as the cut plan's row 3 planned). QuickJS loads only through the
  vm group's hook, so a realm listing `vmAbsent` fetches none of it, a program without `vm` runs,
  each `vm` use throws by name (ADR-0621 §3), owner and child (`no-coi-uncomposed-module.spec.ts`).
  The page's `capabilityReport` still states `node:vm` from the selected engine, not the
  composition: map item 7.

## Corrections (active)

- 2026-12-20 — row 6: `opfs` (capability `opfs`) is a composition field, a value, not a loader: ready
  awaits storage, so the stock owner module imports `opfsStorage` statically and the core hands it to
  `bootRuntimeWorker(source, composition.opfs)` (ADR-0072 correction). No new `import()` or await;
  the OPFS code moved from the runtime-worker boot's graph to the stock owner module's, both before
  ready. Without it: storage omitted or `preferred` runs in memory, `toolchain-ready` `vfsReason` =
  `sandbox.vfs.reason` = "OPFS storage is not in this sandbox: add the 'opfs' capability";
  `required` rejects `createSandbox` with `StorageCapabilityError` of that text; `restore` takes its
  existing memory path. The owner's graph takes `@riftydev/vfs`'s values from `/internal`: a dev
  server serves `.`'s OPFS re-exports as requests. The set fixture leaves it out (no `opfs/*`
  request until built: `no-coi-frontend-build-set.spec.ts`).
- 2026-12-20 — row 4: net is a value in the program module's list (`net`: registry route, resident
  bin and its preview, listening ports; `no-coi-net.ts`), not a loader: the stock program module
  imports it statically, same chunk as before, so no request, `import()` or await is added. The core
  learns it with the program: `start-bin` refuses (`sandbox.toolchain.startBin`, capability `net`)
  after the program it waits for on stock too, before its claim; the refusal keeps the Worker (a
  failed launch closes it). Without net: the host's registry is not installed (owner and child:
  `installNoCoiChildWorker` is handed `undefined`), a project command waits on no port, base's
  `tls.connect` (net's route) throws naming net (`netAbsent` installs it). Global `WebSocket` and
  `EventSource` are the browser's, not net's: base, as Node's `fetch` (cut plan F3); `WebSocket` to a loopback address
  throws naming net, or `fetch` when only that is missing. The page's
  preview and `capabilityReport` are item 7's (map), the shipped child entry item 6's.
  `channelNameFor` moved to `@riftydev/io` (net re-exports it): the snapshot port no longer reaches
  net.
- 2026-12-20 — cut U1: Node's fetch (capability `fetch`, apart from net: cut plan F3, taken by the
  manager, reversible) is a value in the program module's list (`fetch`) and the second argument of
  `installNoCoiChildWorker(installRegistry, fetch, …)`, not a loader: stock's program and child
  modules import runtime-js `nodeFetch` (`./internal/worker-realm`) statically and hand it where
  `installRuntimeGlobals` and the child's install ran it, so no request, `import()` or await is added,
  install order unchanged. Required, not `fn | undefined`: the absence is io's `fetchAbsent` (ADR-0621
  amendment), listed as `netAbsent` is; base holding the stand-ins would ship them in stock (#969).
  Every realm keeps (`builtins/fetch-globals.ts`): the host's fetch at `HOST_FETCH` (io `fetchHost`:
  snapshot asset, twin registry, QuickJS; twin delivery uses the boot's captured `host.fetch`), Node's
  web stream globals, the Blob keepalive, the streaming-Wasm ceilings (independent of the classes:
  they reject by name whatever `fetch` is, a rejecting source's reason first: ADR-0541 2026-12-21). io's `host-fetch.ts` is rifty's resource I/O, not a guest
  value. Net is built on Node's fetch classes, client and server: its `node:http` egress
  (`NODE_NETWORK_FETCH`, unset without fetch, falls back to `globalThis.fetch`), the registry route,
  `IncomingMessage`/`ServerResponse` and the preview port construct `Request`/`Headers`/`Response`.
  Run once (2026-12-21, stock composition with `fetchAbsent` swapped in, owner and child alike):
  `http.get` egress, the registry route and a local `http.get` each emit `'error'`, a
  `NotImplementedError` naming `fetch` / `Headers` / `Request` and 'fetch'; no hang, nothing
  unhandled, no browser fetch behind it; `startBin`'s preview answers 502 naming `Request`; the
  owner's `install` (npm-client, the host's fetch) as stock. No set has net, so no row: F3 is
  one-way, a composition with net needs fetch (map item 7). The generic `startRuntimeWorker(opfs, fetch)` takes it too; a missing one
  throws a `TypeError` naming `nodeFetch` and `fetchAbsent` before anything installs (manager,
  2026-12-21: a host written for #963's `startRuntimeWorker(opfs)` is told what to hand). Stock, bench `--runs 0` at 231ff5a9f against base a68b13edd, both
  routes, memory and OPFS: same files at every stage (16 / 39–44 / child 18), the owner's static
  imports in the same order; start set +4 B min / +3 gzip (in io's generated-exports code, not fetch's rows); until built −0.84 KB
  min / +0.23 gzip: code moves between runner chunks (undici's classes, 0.11 MB min, owner and
  child both fetch until built). Generic packed consumer (`generic`): +0.39 KB min / −0.25 gzip (the
  `startRuntimeWorker` message 0.21 KB); COI prebuilt assets 109 files, −1.3 KB; isolate guest
  bundle byte-identical; SharedArrayBuffer-only code unchanged; no refusal text, no `fetchGlobals`
  rows in a stock bundle (grep of the built no-COI sandbox and prebuilt assets). Set (stand report's method, snapshot · memory, base a68b13edd): before
  ready +0.41 KB min / +0.14 gzip (`fetchAbsent` 0.31 and its shape rows 0.15 come with io's root,
  as every absence group's), until built −113.7 / −34.1 (forecast −114.1 / −36.5), none of Node's
  fetch source fetched; `dist` equal to Node's. Kept: `fetch-globals.ts`
  0.9 KB min. The scenario reads one global, once: esbuild-wasm's Go runtime reads `fetch` in the
  child at load, never calls it; Vite reads none.
- 2026-12-21 — cut U3: readline (capability `readline` of its own: the manager's default,
  reversible) is a group (ADR-0616 correction 2026-12-21); stock lists it in owner program, child
  module, kernel worker and runtime worker, the set fixtures list io's `readlineAbsent` in owner
  and child. No new loader in either: `FileHandle.readLines` reaches the group synchronously, at call time,
  through io's `readLinesInterface` slot. Seam (main 3860b55ca): `builtins/readline.ts` had two importers,
  `groups/base.ts` (the registry's factories) and `fs-filehandle.ts` (`readLines`); no other package
  imports it. The scenario touches it once: Vite's owner imports it at load and calls none of it (stand
  report's trace); on the set, with the absence, the build is green and `dist` equal to Node's.
  Stock, bench `--runs 0` at f314c41fc (code as 802c45eeb) against base 3860b55ca, both routes,
  memory and OPFS: same files at every stage (16 / 39–44 / child 18), same order; start set +53 B
  min / +16 gzip (io's slot 27; 26 in io code whose stock part is unchanged: minifier names); until
  built +0.70 KB min / −0.46 gzip: lib/readline moves from one runner chunk to another (741.9 KB →
  391.5 KB file, both fetched until built, by owner and child), the group object 0.16 KB, the rest
  minifier names. Boot not slower (5 runs per side per pair, verdict at 10 quiet pairs): memory
  head/base 0.951 / 0.979 / 1.003, OPFS 0.979 / 1.006 / 1.015. Packed consumers: toolchain start set +53 /
  +18 gzip, runner +0.79 KB / −0.44; generic +0.28 KB / −0.63; isolate guest +451 B unminified /
  −258 gzip; COI prebuilt assets 112 files, −4.1 KB. Stock's only new string is the slot's
  bare-name throw (`FileHandle.readLines`, a realm with neither group nor absence); no refusal
  text, no readline rows in a stock bundle (grep of the built no-COI sandbox and prebuilt assets).
  Set (stand report's method, snapshot · memory, base 3860b55ca): before ready +0.25 KB min / +0.08
  gzip (`readlineAbsent` 0.21 and its shape rows 0.07 come with io's root, as every absence
  group's), until built −64.3 / −22.2 (forecast −64.1 / −20.5), none of readline's source
  fetched; `dist` equal to Node's; the group restored: +4 B against base.
- 2026-12-23 — row 7: twin preparation (capability `native-twins`) is a required loader, `twins`:
  the module with `createTwinPreparation`, called where the core imported `no-coi-twin-preparation.ts`
  (first launch, the project command's `prepareTwins`, the kernel's `twin.prepare`), so no request,
  `import()` or await is added; the handler stays registered at start. The stock child keeps
  `installNoCoiChildWorker`'s twin hook; the set's child hands `twinsAbsent`. Required, not
  optional: only the trigger test knows a tree needs a twin, and the core holds none of it;
  without it a native package fails with its own error, not by name (I5). The absence (set fixture
  `no-coi-twins-absent.ts`, no package home until item 7) keeps the trigger test
  (`no-coi-twin-detection.ts`: `needsBrowserTwin && accepts`, the same place stock throws
  `missing-twin` with no catalogue) and throws `NotImplementedError` `twin-catalogue.<name>@<version>`
  naming 'native-twins' at the native module's load: owner launch (`runBin`, `startBin` after net),
  a project command's node, a set child's launch, and a stock child's `twin.prepare` to an owner
  without it. Cost against removing both parts outright (snapshot · memory): +4.05 KB min until
  built (esbuild fingerprints 3.1, trigger table 0.6, absence 0.4, detection 0.3). The npm installer
  leaves the set too (`toolchain.install` refuses naming 'npm-install', §4's table). Set, base
  ce5ab82e0: before ready −2.70 KB min / −1.21 gzip (20 → 19 files), until built −10.9 / −5.7
  (44 → 37), child −20.9 / −7.3 (18 → 15); `?zlib=none` alike; `dist` equal to Node's. Not
  02946fa3d's −28.6: main since brought semver (~18 KB) into the set's worker graph through
  npm-client, so twin substitution is no longer its only importer. Stock: same files per stage,
  start set +20 B min (the loader), until built +46 (snapshot and install), child +26; `dist` 0; no
  refusal text.
  Ruled out: absence in the core or REFUSALS (stock start bytes / one more set start file);
  detection inside `no-coi-twin-rules.ts` (the set emits unfetched substitution and semver chunks);
  an optional field (bare errors).
- 2026-12-26 — web streams (capability `web-streams`, map item 7): a group (runtime-js
  `webStreamsBuiltins`: `node:stream/web`, the 17 globals, `stream.*.toWeb/fromWeb`, transfer
  between realms, `Blob.prototype.stream`); stock lists it in owner program, child module, kernel
  worker and runtime worker, the set fixtures list io's `webStreamsAbsent` in owner and child (ADR-0621
  amendment 2026-12-26). No new loader, request, `import()` or await; install order unchanged. A list
  naming neither takes the group from `nodeFetch` (`NodeFetch.webStreams`), as base carried them;
  `nodeFetch` beside the absence throws a `TypeError` at install. Machinery reads the host's classes
  in every realm (`captureHostStreams`). Stock, bench `--runs 0` (both routes, memory and OPFS, base
  2729c3fb5f → e79a8176fa): same files at every stage (20 / snapshot 48, install 55 / child 22), same
  names, npm requests 0 / 167 as base; start set +67 B min / +27 gzip; until built +915 / +845 (code
  moved between runner chunks; the group 72, fetch's default 274, `fetch-globals.ts` 270). Set (stand
  report's method, snapshot · memory): before ready −141 / −31 gzip, until built −81.7 KB min / −21.2
  gzip, `?zlib=none` the same; same files per stage (19 / 37 / child 15); no web-stream or
  `fetch/install.ts` source in any emitted file; `dist` equal to Node's. Packed start set + runner
  1831488/613706 → 1832491/614492 B (local run; caps 1843000/617500 unchanged).
- 2026-12-26 — I2's artifacts clause, from sources: the core no longer imports `glue/npm-shell-command.ts`
  (§1's list): the not-kept warning of an install whose script changed `package.json` takes
  `installNotKeptReason` through the installer module the core has already awaited for that install
  (`no-coi-toolchain-install.ts`'s `notKeptReport`, the core's former `import('../glue/npm-shell-command.ts')`),
  called at the same point (identity drift, after `promote`), so same request, module and await; the
  `install` part's shape is unchanged. The set's entries, composed without `install`, emit no source the
  set's table gives the installer (npm-client's installer and arborist, twin delivery, net's registry
  route); the project command still emits them through its own imports. The set fixture's run-time
  variants (`?zlib=none`, `?command`) became entries, each a static composition sharing
  `no-coi-frontend-build-start.ts` by import (on the dev server one more module per realm, before the
  core; bundled, inlined): `no-coi-frontend-build-worker.ts`, `-no-zlib-worker.ts`, `-command-worker.ts`.
  Row `tests/integration/no-coi-set-artifacts.test.ts` (node lane): each entry built as a host would
  (esbuild, `splitting`), every emitted file, by the set spec's table (now
  `tests/no-coi/fixtures/frontend-build-set-capabilities.ts`) over `packages/<name>/src`; what it holds
  from elsewhere (`tools/shadow-registry` files, third-party packages by name) pinned per entry; both
  realms built (core, program and child modules). The set and the set without zlib emit no source of an
  uncomposed capability (base: npm installer 33 sources / 339.3 KB min, net 36 B; head 0; 43 → 31
  emitted files, −376.3 KB); the set with the project command still emits net and the installer
  (pinned, `stillEmitted`). Not judged: a `packages/<name>/src` file no pattern names (the installer's
  `glue/npm-*.ts` beside `npm-shell-command`: on base, emitted with it), a third-party package's
  further files. Stock, bench `--runs 0` (d1e3f9e3e0 → c259130641, both routes, memory and OPFS): same
  files and names at every stage (20 / 48, install 55 / child 22), npm requests 0 / 167, start set
  −31 B min / −14 gzip (the core's `import()` gone from the owner chunk), until built −31 (snapshot) /
  +49 (install: the installer chunk +80), child ±0; `dist` equal to Node's. Set (stand report's method,
  snapshot · memory, same commits): before ready −1.03 KB min / −0.45 gzip (19 → 17 files), until built
  −6.0 / −5.2 (37 → 29), child −1.9 / −2.9 (15 → 11), without zlib alike (until built −6.4 / −5.3,
  36 → 28); no source at a stage it was not at on base; emitted 64 → 50 files, −377.4 KB; `dist` equal
  to Node's.
- 2026-12-26 — map item 6, the service worker: three parts, one implementation, an entry composes
  them. Lifecycle and ping (`sw-lifecycle.ts`: install/activate/claim, `SW_CLAIM`, `SW_PING`),
  preview routing (`createPreviewInterceptor`: net's part in the SW), the sync-fs bridge (child
  processes'). `./sw` composes all three; a composition without preview routing calls the lifecycle
  and the sync-fs bridge alone (the set's fixture `tests/no-coi/fixtures/no-coi-frontend-build-sw.ts`;
  no package entry: its name and home are item 7's). Its file holds no source of preview routing:
  `preview-bridge.ts`, `route-preview.ts`, the three owner bindings, `owner-resolver.ts`,
  `ready-clients.ts`, `preview-configuration.ts`, io's `preview-protocol.ts` (`preview-owner-binding.ts`
  is types); its PONG carries no prefix and no transport-error token. The no-COI page sends no ping:
  the one SW answer it gets before ready is the sync-fs handshake's, which states `parts`
  (`['sync-fs', 'preview']` from `./sw`). Additive (ADR-0040: an optional field with a documented
  default; `rifty-sync-fs-open/v1` unchanged): an old page reads `endpoint` only; an answer without
  `parts` (an old SW) routes previews. Beside a SW without preview routing the page refuses `startBin` at
  its preview seam (`previewRefusal`, beside the scope refusal), before any message reaches the owner:
  `Not implemented: sandbox.toolchain.startBin (the service worker's preview routing is not in this
  sandbox: add the 'net' capability)`, whatever the owner's composition (a set without net too: the
  page's check comes first); `capabilityReport` states `toolchain.dev-hmr` `throwing` from the same
  seam. The page knows the parts before ready and after a restart (the handshake is awaited in both;
  a restart's relaunch refuses as `startBin` does); a SW of another composition that takes the page
  between handshakes is not seen until the next restart;
  owner protocol and worker graph unchanged. No new request, message, `import()` or await. Bytes, esbuild from sources (min, chrome148), min/gzip:
  `./sw` 17072/6043 → 17261/6065 (the stated parts, the lifecycle's preview argument);
  without preview routing 2860/1376 (−14401/−4689 against `./sw`). Weak spot: a workbench page's
  control proof does not name the missing part (it times out on a PONG with no token).
- 2026-12-26 — item 6, the child realm (#1706): its composition is one value,
  `NoCoiChildComposition` (runtime-js `ipc/no-coi-child-worker.ts`), every part a value: `builtins`,
  `installShell`, `fetch`, net's `installRegistry` and `portsHoldLoop` (`undefined` where the entry
  has no such part: the set both, the without-net fixture the ports), `prepareTwins` (twin
  preparation's hook or its absence; `undefined` only in the browser-floor harness), each stated, so
  a part left out is a compile error as with positional parameters; optional `enterProgram` (the npm
  entry; absent, node runs it), as on base. Its starter is `installNoCoiChildWorker(composition)`:
  the list registered, the shell installed, then the launch listener, the order each entry wrote by
  hand. Stock's `no-coi-child-entry.ts` is its list and that call inside `startNoCoiChild()` (a
  call: the owner caches the module), same file and chunk; the set's child module and the
  without-net / without-zlib fixtures call it with theirs. The starter is in the module every child
  already loads, which imports no part: no new module, request, `import()` or await on any route
  (served unbundled, the stock child reaches io through net, one level deeper: same modules, 559 on
  8a476f43f1 and 561 on 448283f794, same graph depth 7). Not shared: the Worker entry's dispatch
  (child name, storage mark, the owner's import) stays written twice (`no-coi-toolchain-worker.ts`,
  the set's start module): a helper both import is a value import in the stock entry, one more
  request before either graph in every realm wherever the entry is served unbundled (dev server),
  which the entry's rule forbids; bundled, 0 files. Stock, bench `--runs 0` (8a476f43f1 →
  dc553468d0, both routes, memory and OPFS; the stated parts emit the same bytes): same files and
  names at every stage (20 / 48, install 55 / child 22), npm requests 0 / 167, start set ±0, until
  built and child +169 B min / +111 (install +115) and +110 gzip (the starter's destructuring and
  two calls +100, the stock list's field names +81, the bundler −12); `dist` equal to Node's. Set
  (stand report's method, snapshot · memory, 8a476f43f1 → 9cc56a7b0a): same files per stage (17 / 29
  / 11; without zlib 17 / 28 / 11), before ready ±0 min, until built and child +167 (without zlib
  +162: the starter +100, the list's field names and its two `undefined`s +74, the bundler −7 /
  −12), 50 emitted files as base; `dist` equal to Node's.
- 2026-12-28 — item 7, capability ids: the owner's composition states its capabilities once,
  `capabilities` (`NoCoiCapability`: `child-process`, `worker-threads`, `readline`, `web-streams`,
  `vm`, `wasi`, `zlib`, `net`, `fetch`, `shell`, `git`, `npm-install`, `native-twins`, `opfs`; stock
  lists all 14). Every part carries its id: a builtin group `capability` (io `BuiltinGroup`, set on
  each group and by `absentBuiltins`), an absence `absent: true` (`absentBuiltins`, `fetchAbsent`,
  the set's shell and twins absences), every other part is its field's (`install` npm-install,
  `projectCommand` and `installShell` shell, `twins` and `prepareTwins` native-twins, `opfs`, net's
  `net` / `installRegistry` / `portsHoldLoop` / `watchPorts`). `undefined` is the absence of the
  owner's `install`, `projectCommand`, `opfs` and of net's fields, whose refusal is somebody else's;
  of `fetch`, `installShell`, `twins`, `prepareTwins` it is nothing listed, since their absence is
  what refuses by name. Each field stated, so a part left out is a compile error where TypeScript
  sees it; a JS host's part that disagrees with the list, or is not there, is a named `TypeError`
  (but `program` must hand a program module: without the core's `check` every program fails unnamed).
  Two moments, one implementation each, no new request, `import()` or await:
  - before ready (`compositionError`, the owner's start graph): the requires table — `net` needs
    `fetch` (net's http is built on Node's fetch classes), `fetch` needs `web-streams` (its bodies),
    `git` needs `shell` (a shell command), and `shell` "in this build includes" `git` only until the
    shell composes without git (goal Decisions, 2026-12-26: such a shell answers `git` by name), the
    pair goes with it — then the owner's own parts against the list both ways (`npm-install`,
    `shell`, `native-twins`, `opfs`). The owner posts the error as its terminal close, the path
    `StorageCapabilityError` takes: `createSandbox` rejects with an error named `TypeError`
    (`capability 'opfs' is in the composition, but the owner lists its absence: add its part`).
  - at landing (the program core's `check`, in the `Promise.all` that already holds the program
    module and the child's): the program's groups, `installShell`, `net`, `fetch`, and the child's
    groups, `installShell`, `fetch`, net's three, `prepareTwins`, against the list, each group and
    each field on its own (a field never answers for a missing group; net's are named, `the child
    module's watchPorts`); an id the realm has no part for (`git`, `npm-install`, `opfs` in both,
    `native-twins` in the program) is not checked there. A mismatch fails every program (`runBin`,
    `startBin`, `project.run`, `eval`) with the same named `TypeError`; base file ops still work.
    Checked is the module `childEntry` loads: one without a `composition` is named, one that did not
    load is not checked (the child that needs it reports it), and a Worker entry that starts its child
    realm with another module is not seen. The program module now exports its `list` beside the core's
    `install` and `check` (the check's code is in the runner chunk, the owner only formats its result
    with `mismatch`); the child module its `composition` beside `startNoCoiChild()`.
  The declared list stays (manager, 2026-12-28): 10 of the 14 ids have no owner part to derive them
  from. Fixtures: the set states its list (`['child-process', 'worker-threads']` + `zlib` or not, +
  `shell`, `git` with the project command), its shell's and twins' absences tagged; the base
  composition fixture (`no-coi-base-composition-*`), the without-zlib and without-net fixtures
  (`no-coi-without-*-{program,child}.ts`, started by `no-coi-stock-without.ts`) are legal
  compositions, the owner, program and child agreeing; the without-net fixture's owner, which had
  net while its child had none, now has none either, so its owner line reads `http.STATUS_CODES` as
  net's absence (the closed way in, "owner with net, child without", is a landing row). A stock
  child's `twin.prepare` beside a set owner without twins is closed the same way (landing row).
  Rows: `tests/no-coi/no-coi-composition-checks.spec.ts`, `no-coi-program-core.test.ts`. Not here:
  the list in the ready message, `capabilityReport` / `checkSandboxSupport` following it, any public
  name; an unknown id in a JS host's list is not refused.
  Stock, bench `--runs 0` (c34cd53f16 → d04fe772c5, both routes, memory and OPFS): same files and
  names at every stage (22 / 52, install 69 / child 21), npm requests 0 / 167, start set +1084 B min /
  +418 gzip (the stock list +156, the rest the check before ready and the owner's call), until built
  +2038 / +854 (the landing check +750 in the runner chunk, the ids on the groups, net and the child
  entry +196), child +196 / +85; `dist` equal to Node's. Set (stand report's method, snapshot ·
  memory, same pair): same files per stage (20 / 34 / 11; without zlib 20 / 33 / 11), before ready
  +1058 / +427 (without zlib +1051 / +425), until built +2045 / +913 (+2020 / +904), 68 emitted files
  as base; `dist` equal to Node's.
- 2026-12-28 — item 7, the Worker dispatch is one, `startNoCoiWorker({ owner, child })`
  (`no-coi-worker.ts`: child name, `SharedArrayBuffer`, storage mark, the owner's stage): stock's entry
  and the set's start module call it, each stage imports its realm's module and starts it. It awaits
  nothing of its own (`no-coi-worker.test.ts`). The set gains the `SharedArrayBuffer` it lacked
  (`no-coi-shared-memory.spec.ts`). This reverses the 2026-12-26 refusal of a shared helper: the copies
  had drifted (the set and three more fixtures, which keep theirs, never got ADR-0694's
  `SharedArrayBuffer`), and the price, one more module per realm, is the dev server's alone, where the
  Worker runs from sources (`?source`, the set's fixtures: #1946) (manager,
  2026-12-28: the launch rule reads bundled graphs, as for zlib and the twin stages). The parts' package
  entries are the next PR.
  Stock's entry stays one file: esbuild gives a chunk holding a file with `export` a static import of
  its runtime chunk wherever the graph has CommonJS, one request ahead of both graphs in every realm,
  and stage totals do not show it. `dist/assets`: `tools/publishing/inline-worker-entry.mjs`, an esbuild
  plugin, inlines the listed entries' static imports, which must import nothing (else a named throw),
  and leaves their `import()`s to the outer build. `dist`: tsup needs no plugin, no other entry shares
  the dispatch and no CommonJS is in that graph. Row: `check:no-coi-worker-entry` (build stage, both
  files: no static import, no export). The child's `import()` first: the order base's bundler met the two
  graphs in. Limit: a host bundling stock's entry from workspace sources, not a published form, with its
  own esbuild gets 2 files (742 + 544 B; was one, 638).
  Bare effect entries (worker and SW scripts, builtin registrations, runtime-js `install-process`) are in
  `sideEffects` from sources as from `dist` (#1740's cause; `effect-entries.test.ts`; a package root is
  not one: imported for its names).
  ebf5556af9 → 37557d0c5e, closures read by names, bytes and the order of each chunk's static imports:
  every package's `dist` and the playground byte-equal but stock's entry (`dist` 1,077 → 1,258 B, its
  map, `dist/assets` 845 → 973 B). Packed `dist` through the bench consumer: entry 1 file, 656 → 732 B,
  no import; page 8, owner 12, program 16, child 14, SW 1, order as base; under Vite 5 too
  every closure and its order are base's. Bench `--runs 0`, both routes, memory and OPFS: same files and
  names (content hashes aside) at every stage (22 / 52, install 69 /
  child 21), npm 0 / 167, each stage +76 B min (+22…28 gzip); `dist` equal to Node's. Set from sources:
  entry 2 files as base, 1,160 → 1,563 B, owner 10, program 11, child 10, order as base (without zlib
  and with the command too); stand report's method, snapshot · memory: 20 / 34 / 11 files (without zlib
  20 / 33 / 11), each stage +76 B min (+27…35 gzip), 68 emitted files as base.
- 2026-12-28 — item 7, package homes: every no-COI part a composition imports, but net's owner value
  and the stock child's inline parts (a later PR), has an entry, all internal (no public promise):
  workbench `internal/no-coi/{worker,owner,program,shell,project-command,npm-install,
  npm-install-claims,native-twins,native-twins-absent}`, shell `internal/exec-commands`
  (`createExecChildCommands`), service-worker `internal/{sw-lifecycle,sw-sync-fs,sw-preview}`
  (`installPreviewRouting`: what `./sw` composed inline). A part is an entry of its own: sharing one,
  a host taking the one emits the other. `owner` is `no-coi-owner-part.ts` (the core and its types,
  named: the d.ts bundler made values of `export type *`), `exec-commands` is `exec-commands-part.ts`
  (`createExecChildCommands` alone, not the class `Replaced`: below). Twin preparation's absence is one product
  module for both realms (`no-coi-twins-absent.ts`, was a test fixture). Fixtures import package
  specifiers only, but stock's two stage modules and its Worker entry from sources (`?source`, where a
  fixture patches a source class), and write no dispatch: the three that kept a copy
  (no `SharedArrayBuffer`) call `startNoCoiWorker` (`no-coi-fixture-imports.test.ts`).
  Two graphs. As entries of stock's tsup graph the nine moved esbuild's split of stock's `dist` (#1893
  review: a Vite host requested runtime-js's `IP4D4YJM` after `LBYHC46O` and `FQTJ5Y35` at the program
  stage, two sibling pairs swapped in `project.run` and `applySnapshot`; no order of the entry list gave
  base's). User's rule (2026-12-28): stock's launch order is not touched. So a package's parts are a
  tsup graph of their own (`sync-publish-config` `partsGraph`: `tsup.parts.config.ts` into
  `dist/<prefix>`, after the first); shell and service-worker, measured with one graph, changed stock
  files too (shell root and `child-commands`; `sw.js` into chunks), so both have one. Stock's `dist` is
  base's byte for byte in every package, `dist/assets` and the playground, but `sw.js`, whose source
  calls `installPreviewRouting` (`dist` +78 B, the same one chunk import; `dist/assets` +83, playground
  +89; its listeners in base's order, the preview prefix and token computed after the sync-fs
  listener, neither observable).
  Cost: each graph has its own copy of what it uses (workbench 77 sources in both, shell 4, SW 14):
  unpacked workbench +1.40 MB (js +367 KB, maps +969 KB, d.ts +62 KB), tarball +337 KB; shell +65 /
  +14 KB; service-worker +215 / +56 KB. No check caps a package's size.
  Proof they run: `tests/integration/packed/no-coi-parts.spec.ts` (packed lane), a host on the tarballs
  composes a Worker and a service worker of all but `native-twins`, whose child part has no home yet.
  A host's set is split otherwise than from sources (esbuild, owner / program / child files): 11 / 11 / 10
  against 10 / 11 / 10, without zlib 11 / 11 / 10 against 9 / 10 / 9, with the command 13 / 15 / 13 against
  12 / 16 / 14.
  Two copies in one realm: a composition takes every workbench and SW value from the parts' graph;
  stock's stage modules are no entries and stock's Worker entry exports nothing
  (`check:no-coi-worker-entry`), so no host file mixes a stock stage with a part. A page has no use
  for a part (they are Worker and SW modules): it loads stock's graph. A child takes one executor (one
  slot per realm): `child-commands`' or `exec-commands`'. `Replaced`, which `runShFile`'s caller tells by
  `instanceof`, would be a second class from the part's graph: the part does not export it
  (`exec-commands-entry.contract.test.ts`). Open: a realm that runs stock's Worker entry beside a
  part's dispatch starts two owners; one graph or two, no early refusal by name: the mark is redefined
  silently, kernel handlers are replaced, then the second fails at runtime-js's `runtime Worker
  filesystem composition already set` (its state is one for both graphs). Stateful
  modules checked: `no-coi-owner-core.ts` (module state), `glue/shell-processes.ts` (`npmListeners`),
  `glue/install-stamp-authority.ts` (`authoritySequence`), SW `owner-resolver.ts` (`fallbackWarned`);
  classes: `workbench/errors.ts`, `package-acquisition-types.ts`, `dep-snapshot.ts`,
  `install-stamp-authority.ts`, `sync-mirror-vfs.ts` / `install-mirror-vfs.ts`, shell `Replaced`.
- 2026-12-28 — item 7, the list at the page (map item 7; user, 2026-12-28: "existing Node-feature rows
  turn `throwing`, plus a row per absent capability that has none"): the owner's `capabilities` ride
  the `toolchain-ready` it already posts (no new message, request, `import()` or await): the page has
  them at ready, before the program lands (ADR-0620's order stands). `NoCoiCapability` moves to
  runtime-js's protocol (the page and the owner both type it from there; one copy of the ids).
  Mixed versions, by the protocol's own rule (ADR-0377 §5: a frame's shape is its version's): the
  frame is `rifty.sandbox-toolchain/v10`; a peer of another version, so a Worker file older than the
  page (v9, no list) or newer, is refused at the handshake, `NotImplementedError('sandbox.toolchain.worker')`
  and the Worker terminated; the list is never assumed (unit `host.test.ts`, real Workers
  `no-coi-capability-report.spec.ts`). `capabilityReport` reads one table, capability → row: an
  existing row whose capability is absent turns `throwing` (`node:vm` whatever `vmEngine`,
  `toolchain.dev-hmr` without `net`, `npm.install` without `npm-install`, `child_process.spawn` and
  `.stdio` without `child-process`), a row stock has `throwing` anyway gains the capability its call
  then names (`child_process.execSync`: `child-process`, else `shell`, whose command line it takes;
  `worker_threads.Worker`, `toolchain.threaded-wasm`: `worker-threads`), each absent capability with no row gets one after stock's
  (`node:worker_threads`, `node:net` — `toolchain.dev-hmr` may name the page's own refusal —, `fetch`, `node:readline`, `node:stream/web`, `node:wasi`, `node:zlib`, `sh` and `project.run` without `shell` —
  `child_process.spawn` stays `working`, a file runs —, `git`, `npm.native-twins`, `storage.opfs`).
  Each `error` is the call's: `name`, `feature` (a module's: what each member's starts with, ADR-0621
  §3; `twin-catalogue` for a package's twin), `capability` the one that error names, read from the
  real error of each way in (`git`'s names `shell`: without the shell `git` is a command of sh;
  `sh`'s and `git`'s name `child-process` where that is absent too, `spawn` refuses first;
  OPFS's is `StorageCapabilityError`, no feature). Order as the calls': a program's absent module
  before the children's bridge; for `startBin`, the page's preview refusal before the owner's (the
  SW-scope refusal stays as it was, it comes first). While a restart opens the next Worker, and after one that failed, the list
  is the last opened Worker's, as `sandbox.vfs`; the children's and preview rows read the bridge as before. Stock lists all 14: its report is unchanged.
  `checkSandboxSupport({ capabilities })` (workbench; before any Worker, so the host states it):
  without `vm` `nonCoiVmEngine: 'quickjs'` adds no `wasm` (`wasm: true`, e.g. esbuild-wasm, still
  does); without `opfs` the `opfs` row is `not-applicable` and `persistence: 'required'` throws
  the owner's refusal of that storage, `StorageCapabilityError` (same code and text); omitted: as before. Not done here: #1657's
  seam (net composed beside a SW without preview routing) stays named at `startBin`, not refused at
  open (map item 7). Rows: `no-coi-capability-report.spec.ts`, `sandbox-support.spec.ts`,
  `sandbox-capability-report.test.ts`, `check-sandbox-support.test.ts` (its refusal is the storage owner's).
  Bytes (`main` + #1877 → this, clean trees): file names same in each entry's static closure, stock
  and set; page +1,707 min / +500 gzip (all in `page.js`, most of it the report table), toolchain
  Worker +29 / +2, the set's +6 (the list in ready), sw 0, program and child +1 (the version string); packed `main`
  +1,705 / +511 (25,276 / 26,000 gzip); `checkSandboxSupport`'s refusal stays in workbench support.
- 2026-12-29 — the child module stated once (user, 2026-12-29: one entity, stated once; goal I4, I5).
  `childEntry` named it to the owner, the dispatch's child stage to the realm, and nothing compared the
  two: a Worker entry that started its child realm with another module was not seen. Now the child
  stage is the one statement. `startNoCoiWorker({ child, owner })`: each stage loads its realm's module
  and the dispatch starts it. A child module is its `composition` beside the `installNoCoiChildWorker` it
  exports (one `import()` gives both, as the program module's `list` beside `install`, ADR-0620); an
  owner module is `start: noCoiOwner(composition)` (was `startNoCoiOwner(composition)`), which the
  dispatch hands the child stage itself (until then `noCoiOwner` does nothing: check, listeners and
  requests are `start`'s); the core caches and checks it where it called `childEntry`
  (gone). A stage is handed no loader, a composition has no field for one, `noCoiOwner` no argument.
  Not caught, by types or at run time: a child stage that answers the two realms differently (it runs in
  each: `self.name`, a counter), and a function a host writes in place of a shipped one or around it: a
  child module's starter, a program module's `check`, a `start` that calls `noCoiOwner(c)` with a loader
  of its own (`() => noCoiOwner(c)(other)`). What is checked is the `composition` the child stage returned
  in the owner's realm. A stage of the wrong form (JS) fails with the engine's `TypeError`, not a refusal
  by name; a child module without a `composition` is still named at landing, one without the starter
  passes it and fails each child.
  Smallest: the dispatch is the only code both realms run and imports no value, so the statement is its
  input. Rejected: `owner(child)` handing the loader on to `startNoCoiOwner(composition, child)`, a second
  place for it (a JS host's own loader ran unchecked; a type brand on it let `Object.assign` and a `Proxy`
  through); an owner module of `composition` beside `startNoCoiOwner`, the dispatch calling one with the
  other: a Vite host's build of stock then swaps two static imports of a chunk of the snapshot and install
  stages. Rollup writes a module's imports in the order tree-shaking included them, which moves with how
  the core gets its composition: a literal in a direct call from the module that writes it, the core's
  body in the function called (Vite 5.4.21, Rollup 4.60.4; 14 forms built over stock: the 5 with a direct
  call keep base's order, the 9 without swap; of 7 more, over the packed host too, only the body in
  `noCoiOwner` keeps both; no row holds it); a loader or starter in a realm global (a channel the types
  do not show).
  Launch order (user, 2026-12-29: the owner may start a few microtasks later; nothing else). Measured in
  a Chromium Worker on the emitted files (stock's `dist/assets`, stock and the set as a host bundles
  `dist`, esbuild and Vite; the page flooding the Worker with messages): base starts stock's owner
  inside its module's evaluation; now after the microtask drain that follows it and the `import()`'s
  resolution, in the same task: no message event, posted task, request or foreign callback between.
  A page message sent before the owner listens is lost on both. Stock's child starts in the import's
  reaction job as before (under Vite one microtask earlier: its `import()` wrapper picks no export now).
  A stage that composes its module after an `await` (the set's, the packed host's) starts at most one promise
  hop later, owner and child, its failed load reported at most one later; nothing in the window, and a
  child's init answers its `no-coi-child-ready`, posted once it listens (manager,
  2026-12-29: accepted as named).
  72ba3c72a0 → this, every chunk's static imports, closure and evaluation order: base's in every package's
  `dist`, `dist/assets`, the playground, stock and the set (with and without zlib, with the command) as
  a host bundles `dist` under esbuild and Vite, the set from workspace sources too, the packed host under
  Vite, the set as the bench builds it. A child module binds the starter or calls it in a function (the set's),
  never re-exports it: Rollup writes a re-export as one more import statement. Every `.js`
  byte-equal but stock's entry (`dist` 1,206 → 1,262 B, map line aside), owner and child chunks and
  `internal/no-coi/{worker,owner}`.
  Bench `--runs 0`, both routes, memory and OPFS: same files per stage, start set −11 B min / +1 gzip,
  until built −17 / −27 (install −48), child +20 / +6, npm 0 / 167, `dist` equal to Node's. Set (stand
  report's method, snapshot · memory): 20 / 33 / 11 files as base (without zlib 20 / 32 / 11), before ready
  −11 / −5, until built −17 / −18, child +20 / +4. Packed: `main`, `sw`, `generic` equal, toolchain −11 /
  +6 (167,906 / 58,722), + runner −17 / −1 (598,792 of 608,000 gzip).
- 2026-12-29 — the service worker's parts stated by what is installed. `installSyncFsInterceptor` took them as a
  list (2026-12-26 above) nothing compared with the installed parts: a list with `'preview'` and no routing, or no
  list, gave a page whose `startBin` ran, `toolchain.dev-hmr` `working`, and `/preview/<port>/` answered by the
  host's server; the reverse refused a working preview. Now `createPreviewInterceptor` marks the scope it listens
  on (`ROUTES_PREVIEW`, cleared by its teardown) and the handshake reads the mark as it answers; a host lists
  nothing. A registered symbol, not module state: a host may take one part from the package root and one from
  `internal/*`, two graphs, two copies. Not a value handed from one part to the other: sync-fs listens first
  (ADR-0690), preview routing is installed after it.
  Wire unchanged (`parts`). An answer without it still reads as routing: stock's older `sw.js` routes; a host's
  own SW built on 0.15.0 without a list and without routing reads so too, until rebuilt. Left (map item 7): a SW
  with neither part answers no handshake, and the page takes it for one that routes.

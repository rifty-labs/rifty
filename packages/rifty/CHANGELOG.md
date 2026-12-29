# Changelog

## [Unreleased]

- msw 2, nock 13 and nock 14 answer a program's requests as on Node, in vitest too. Their first use reads `http-parser.wasm` (25 KB gzipped) from beside the Worker's files (ADR-0705).
- Without cross-origin isolation `tsx`, `node --import tsx`, `tsx watch`, `mocha --import=tsx` and `esbuild-register` run when the built-in npm installed them: esbuild's `transformSync`, `formatMessagesSync` and `analyzeMetafileSync` answer there as upstream's own process does; they were `NotImplementedError('worker_threads.Worker')`. The substitution catalog changes with it: `npm install` writes the trace of an earlier rifty's `package-lock.json` anew, versions kept; a dependency snapshot an earlier rifty made is refused by name: make it again.
- `toolchain` sandboxes: `runtime.eval` and later code of your own Worker file no longer see the browser's global names (`self`, `postMessage`, `XMLHttpRequest`); see README, "The global names in the Worker".
- Without cross-origin isolation a program run by the toolchain, `runtime.eval`, `new Function` and `vm` text included, finds no `XMLHttpRequest` and no `EventSource`: a request by them to the page's origin carried the user's cookies, `HttpOnly` ones too.
- New file `node-members.js` beside the Worker's own (README «Files read on first use»): the first call of a rare member of `util`, `dns`, `tls`, `cluster` or `process` reads it.
- One more file read on first use, `parcel-watcher.js` (3 KB gzipped): the first `require` of `@parcel/watcher` in a program reads it. Where your bundler does not emit such files, copy it with the others (README "Files read on first use").
- dd-trace starts with a program and finds a request's client among its proxies (`net.BlockList`, `process.config`).
- New file `node-sockets.js` beside the Worker's own (README «Files read on first use»): the first `net.BlockList` or `net.SocketAddress` reads it.
- The no-COI toolchain reads `node-comparisons.js` (6 KB gzipped) at a program's first deep comparison: serve it with `zlib.wasm` (README, "Files read on first use").
- no-COI: `sandbox.runtime` tells `{ type: 'ports', ports: [{ port, previewUrl }] }`, every port its programs have open, on each change; so `project.run('npm run dev')` has a preview. A second `startBin` no longer takes the first one's preview away (ADR-0706).
- no-COI: `sandbox.fs`, `runtime.writeFile` and `project.fs` work while a project command runs (were: busy), so the page can edit what `npm run dev` serves. A host that relied on `flush()` being busy then, as the README's namespace recipe did, marks its commands in `isBusy` (ADR-0418).
- no-COI, memory storage: a page's write is where it was made after a forced Stop or a restart, also when a program had changed a link or put a directory in a file's place since. It came back over another file, or the sandbox was lost (ADR-0418).
- no-COI: `project.fs` follows links (was: `ELINK`); a readonly path stays readonly through one.
- `sandbox.runtime.on`: a listener that causes the next event (`stopResident()`) no longer has the others hear them in the wrong order.
- `sandbox.runtime.writeFile` that fails (a directory at the path) is told on `stderr`; it ended the program that ran as an error nobody handled.
- no-COI: `startBin` and `restart()` resolve once the Service Worker knows the port: a `fetch` of `previewUrl` right after was at times 503 beside another preview (ADR-0706).
- A link with `download` in the preview saves the program's file. It saved the host page's HTML under that name (ADR-0690).
- The no-COI toolchain reads `fs-cp.js` (4 KB gzipped) at a program's first `fs.cp`: serve it with `zlib.wasm` (README, "Files read on first use"). `zlib.wasm` and `brotli.wasm` now carry their JS: serve the ones of this release.
- After built-in `npm install`, `npx nodemon --exec ts-node src/index.ts` starts Express and restarts it on edits in the Workbench.
- **Type change:** `sandbox.dispose()` now returns `Promise<{ unflushedWrites: boolean }>` (was `void`); everything it did within the call it still does within the call (methods refuse, in-flight calls reject `WorkerTerminated`, a call still awaiting readiness `RUNTIME_NOT_RUNNING`, preview and events stop; the page sends the Worker nothing new). A running project command's completion now settles once the Worker is let go (was: at the call); a `restart()`/`stopResident()` that `dispose()` cuts rejects "Sandbox was disposed during restart" at its next step (`WorkerTerminated` while it awaits an answer of its replacement Worker; a rejecting `beforeStart` callback's own error) (was: past its replacement's boot it could still resolve, with a report). `SandboxDisposeReport` is exported.
- On OPFS storage `dispose()` now lets the Worker go only once its files are on disk, as `restart()` and `stopResident()` do: a write a running resident bin, `eval`, `runBin` or `runtime.writeFile` made before the call (plain, or one whose `fsync` returned) is no longer lost. Same bounds from the call: 1 s for the Worker to answer, 30 s in total for its files; `unflushedWrites` is `true` past them, on a failed write, when a project command still runs, a `startBin` launch owns the Worker, or when it crashed; also when a `sandbox.fs` or `project.fs` write was in flight at the call or a `beforeStart` fs was called past it (unknown effects, though nothing may be lost). Memory storage and generic mode let the Worker go within the call, as before; generic mode counts no writes and resolves `{ unflushedWrites: false }`.
- **Behavior change:** an opening of the same namespace started before an unawaited `dispose()` finished waits at the writer guard; a flush that outlasts its `startupTimeoutMs` rejects it, retryable once disposed: `occupied` when it was waiting at the guard, the handshake timeout when that deadline passed while its Worker still imported. Await `dispose()` before reopening.
- Declared: until the `dispose()` promise settles, as in the `restart()`/`stopResident()` wait, the guest's servers still answer the origin's other realms and keep their ports (usually milliseconds, up to 30 s); a write such a request makes may be lost without counting in `unflushedWrites`. Await `dispose()` before reusing the port or the namespace.
- A redirect with an absolute localhost address (`Location: http://localhost:3000/login`: Next's `NextResponse.redirect`, sign-in flows) works in the preview, also to another port the project listens on. The page was sent to the user's own machine.
- New asset `node-assert.js` (12 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm`. A program's first `node:assert` reads it, Vite 5 and 7 at every start: without the file they do not run.
- `npm install` and `npm uninstall` without `package-lock.json` keep the installed versions and their addresses, as npm: rifty's own mark in `node_modules` no longer makes npm's record of the tree look out of date.
- no-COI `toolchain.startBin`: the port may be opened by a process the bin started, at any depth, so `next dev --webpack` starts and its page is in the preview; a bin that opens and closes the port first, looking for a free one (`react-router-serve`), is waited for. They were refused: `did not listen on port`, `is not live` (ADR-0693).
- no-COI `toolchain.startBin` waits 30 s for the port, not 10 s, or its new `startupTimeoutMs`, which the refusal names: real `next dev` needs up to 11 s on a slow machine. A bin that ends first is still refused at once (ADR-0693).
- A page in the preview sees the address it has on localhost, not `/preview/<port>/…`, so client-side routers find their routes. **Breaking:** if your page reads the preview frame's address (`frame.contentWindow.location`), it no longer finds `/preview/<port>/` there: it gets the program's own path. Do not compare it with the preview URL and do not take the port from it: keep the URL rifty gave you. Setting `frame.src` to that URL works as before. Serve the `sw.js` of the same release (ADR-0690).
- A new sandbox has `/workspace` and `/tmp`. Before, `runtime.eval` started in a directory nothing had made: a relative write and `fs.mkdtemp(os.tmpdir() + …)` failed with `ENOENT` (`mkdtemp` in `project.run` too), and `fs.mkdirSync('a/b', { recursive: true })` never returned. Both now show in `readdir('/')`; `mkdir('/workspace')` without `recursive` is `EEXIST`.
- **Security:** `@scope:registry=` and `registry=` of `.npmrc` were ignored without a word, and the package of that name came from the common registry. If a project of yours has them, look at what `package-lock.json` says under `resolved`: an installed package stays until it is installed again.
- `npm install` and `npm ci` take packages from the registries of `.npmrc` (the project's and `~/.npmrc`), `npm_config_*`, `--registry` and `--@scope:registry`. The page asks such a registry itself: it has to allow the page, and the `authorization` header, to read it (CORS). Its key goes with the request (`//host/:_authToken`, `_auth`, `username` with `_password`, `user:pass@`), to its own host alone; before Chromium 119 the browser takes it along where that registry redirects. What the registry proxy serves, npmjs.org too, goes through it without a key: private packages of it are not found. The error says that the key was not sent; without an optional one the install goes on and `npm warn` says it, unless the command names it (ADR-0685).
- `npm config get registry` and some more settings work without the npm image: Next 16 asks for it before it downloads its compiler.
- `~/.npmrc` is read for `ignore-scripts`, `loglevel` and the peer settings too.
- Brotli in `node:zlib` works as in Node 24.16: `brotliCompress`, `brotliDecompress`, their `Sync` forms, `createBrotliCompress`, `createBrotliDecompress`, parameters, dictionaries, flushes and errors, with Node's bytes. Express with `compression` answers a browser in `br` where it answered 500, `got` and `axios` read a `br` answer, `vite-plugin-compression2` writes its `.br` files. It threw `NotImplementedError`. New asset `brotli.wasm` (168 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm`; a program's first Brotli call reads it, and without it only that call fails, by name.
- `createSandbox`: a program of `startBin` that ends itself (`process.exit()`, `server.close()` with nothing left, an uncaught error) ends as in Node: its port is free, what a page has open breaks at once, and `sandbox.runtime` tells `{ type: 'exit', reason: 'exited', exitCode }`. It went on serving and told nothing. **Changed:** `exit` events have a third `reason`; an uncaught error of the program is `exited` with 1, `error` is a crash of the Worker (ADR-0691).
- `createSandbox`: the preview of a program streams its answers, server-sent events too, and has no 30 s limit (ADR-0688).
- A page that imports `@riftydev/sdk` loads less at its start: the exchange with a program's port comes once a program has a port. `@riftydev/sdk/net` no longer has `bridgeCrossRealmPreview` and `getPreviewTransportError`: the SDK mounts the preview itself.
- `stopResident()` on OPFS storage now waits for the old Worker's files to reach disk before replacing it, as `restart()` does: a write a running resident bin made (plain, or one whose `fsync` returned) is no longer lost by a `stopResident()` that came before its commit. Same bounds from the call: 1 s for the Worker to answer, 30 s in total for its files. Memory storage and `dispose()` do not wait.
- **Behavior change:** `stopResident()` now takes up to that wait, and its `unflushedWrites` is now also `true` when a bound runs out, storage reports a failed write, a project command, a `startBin` launch or a `project.fs` call still owns the Worker, or the Worker crashed; these calls reported `false` before. A `startBin()` still launching when `stopResident()` was called and answering during the wait now resolves, and the stop ends that bin too (before, it rejected with `WorkerTerminated`). A write running code makes after the flush was asked may still be lost without being counted.
- A no-COI sandbox whose service worker states it has no preview routing (sync-fs handshake answer) refuses `toolchain.startBin` on the page (and a restart's relaunch), naming the part and the 'net' capability, before any message reaches the owner; `capabilityReport` states `toolchain.dev-hmr` `throwing` for the same reason. Stock service workers, and ones from before, are unchanged.
- Removed from `@riftydev/sdk/io`: `browserWebStreams`; it is at `@riftydev/io/internal/web-streams`. `@riftydev/sdk/io` re-exports `@riftydev/io`'s root, and that root dropped it. A consumer importing it from here breaks. Added, from the same root: `captureHostStreams`, `registerWebStreams`, `webStreams`, `WebStreamsPart`, `webStreamsAbsent`. A worker entry that leaves Node's web streams out lists `webStreamsAbsent`; Node's fetch needs Node's web streams.
- A host that serves `dist/` file by file: `dist/index.js`'s closure goes 112 → 114 files (+4.9 KB), io's `internal/web-streams.js` (219,643 B, out of io's shared chunk) and runtime-js's group chunk (6,833 B); `dist/io.js` keeps its 10 files and takes 216 KB less.
- `node --enable-source-maps` maps error stacks as Node 24 does. Serve `node-source-map.js` beside the worker, as `zlib.wasm`; the first stack that has a source map reads it.
- No-COI SDK with OPFS storage: `fs.fsyncSync`/`fdatasyncSync` answer as Node instead of `NotImplementedError`; `fsync` answers at once and its writes go in the next spaced batch (ADR-0682); after a failed save, until it is healed, it waits for the drain before it, as before, and `fsyncSync` answers in the call, `EIO` if that save was of its file, a directory above it or `/` (it neither holds the program nor sees a healing rewrite until its batch lands). `dispose()` inside that window loses them without a report.
- Programs that need `node:domain` run: gulp 5, hapi 16, raven 2.
- New file `node-domain.js` beside the Worker's own (README «Files read on first use»): the first `require('domain')` reads it.
- The no-COI toolchain reads `module-hooks.js` (6 KB gzipped) at a program's first `module.registerHooks()`: serve it with `zlib.wasm` (README, "Files read on first use").
- **Breaking:** children of a no-COI program see Node's global names only: no `self`, `postMessage`, `XMLHttpRequest`; what is left beside Node's is listed in compat process.md, "Global names". Your own page and Worker keep their global (ADR-0675).
- Programs in `.ts` run as in Node 24. Serve `amaro.wasm` with the worker's other `.wasm` files; only a program with a `.ts` file reads it.
- `project.run(...).stop()` ends a program without a SIGINT listener at once with 130, as Ctrl-C does in Node, and keeps the project's files in memory storage: a stopped `node server.js` no longer empties the project.
- After `stop()`, `exitCode` is the program's own when its SIGINT listener let it finish or exit (`process.exit(5)` gives 5), as in Node; it was always 130.
- In memory storage a replaced Worker has what the host wrote before the first install or command.
- No-COI: an async `fs` call made after a program began to exit (a promise job of its `'exit'` listener, or one queued behind `process.exit()`) no longer runs at the end of the next program, where its relative path overwrote or deleted that program's file. It is dropped with the program that made it.
- Without cross-origin isolation, a server in a child process (`spawn('node', ['server.js'])`, `concurrently`) stays up and answers the other processes, as in Node; it ended right after `listen()`.
- Without cross-origin isolation, an `async` `'exit'` listener's output, files, `exitCode` and throw are no longer lost, as in Node.
- `vmEngine: 'rewrite'` is now `vmEngine: 'host'`; the old name throws a `TypeError`.
- OPFS storage commits writes in far fewer replica batches (ADR-0643); a write no barrier covered (a running resident bin's, `runtime.writeFile`'s) that follows the last commit admission by less than 100 ms is admitted when 100 ms have passed since that admission, on the Worker's timer (or when the commit then running lands, if later) — `restart()` waits for it within its bounds; `stopResident()`/`dispose()` before it lands loses it without a report (README).
- The no-COI toolchain reads `vm-engine.js` (11 KB gzipped) at a program's first `node:vm` context: serve it with `zlib.wasm` (README, "Files read on first use").
- `npm ci` in project commands and from programs, as `npm install`; it leaves `package-lock.json` as it is.
- `toolchain.npmImageMode: 'fallback'`: the original npm answers only the commands the default client does not have, and its image is fetched by the first of them. Programs of a sandbox find `npm` on `PATH`.
- Programs of a sandbox can run `npm install` and `npm uninstall`.
- `npm install` in a sandbox runs install scripts of packages and of the project, as npm does; `toolchain.install` still refuses a package that has some.
- `createSandbox` works after a hard reload (Shift+Reload): it asks the active service worker to take the page, and lets a deployed one replace it, before the toolchain Worker starts. Before, the opening took 3 s longer, child processes threw `child_process.spawn.service-worker` and a preview answered `No client to serve preview port …`. Serve the new `sw.js` with it. The same for a page opened after the service worker was unregistered while another tab lived.
- `capabilityReport` says `toolchain.dev-hmr: degraded` on a page the rifty service worker does not control (it said `working`), and is read live: a service worker that takes the page later changes it.
- `fs.glob` and `path.matchesGlob` work in programs. They read `node-glob.js` on first use: with a bundler other than Vite and webpack copy it with `zlib.wasm` and `node-crypto.wasm` (README, Files read on first use).
- `restart()` on OPFS storage now waits for the old Worker's files to reach disk before replacing it, writes no flush covered included (`runtime.writeFile`, a running resident bin's): such a write is no longer lost by a `restart()` that came before its commit. Bounds from the call: 1 s for the Worker to answer (a CPU-wedged Worker is replaced then), 30 s in total for its files. Memory storage and `stopResident()` do not wait.
- **Behavior change:** `restart().unflushedWrites` is now also `true` when a bound runs out, storage reports a failed write, a project command, a `startBin` launch or a `project.fs` call still owns the Worker, or the Worker crashed; these restarts reported `false` before. Code still running during the flush (an awaiting `eval`, `runBin`, `toolchain.install`, a resident bin) is terminated once it answers: what it had written when the flush was asked is kept, a later write may be lost without being counted.
- A program in the SDK sandbox sees Node 24.16.0 instead of 24.0.0 (`process.version`, `process.versions`, `process.release`, `node -v`; ADR-0345 correction 2026-12-23).
- Forward out-of-band `transportError` provenance (`getPreviewTransportError`) from `bridgeCrossRealmPreview` onto `SerializedResponse` in the no-COI SDK preview adapter (`mountToolchainPreview`) so rifty-synthesized bridge/no-listener 502/503 responses receive the controlling SW's per-SW-instance nonce while leaving real upstream guest headers untouched.
- The no-COI SDK starts with 35 KB (gzipped) less: `zlib.wasm` is read by a program's first compression. Serve it with `node-crypto.wasm`; README names the one step for the Vite 5 and 7 dev servers.
- **Breaking:** `globalThis.__RIFTY_ASSETS_URL`, the URL of the directory that has both files, replaces `__RIFTY_NODE_CRYPTO_WASM_URL`, which is no longer read.
- `sandbox.toolchain.startBin` rejects as soon as the bin ends without listening, with `SandboxResidentExitError` (`exitCode`, `stdout`, `stderr`, the stderr also in the message). Fixes a start that never settled when the bin exited at startup, e.g. a Vite config that does not load.
- Programs on the no-COI SDK sign and verify (`node:crypto` keys and signatures): serve `node-crypto.wasm` beside the worker chunk, or name its URL in `globalThis.__RIFTY_NODE_CRYPTO_WASM_URL`.
- `createSandbox` (generic mode) takes `maxCpus`: guests see `min(host logical cores, maxCpus)` CPUs, default 4; invalid values reject before any effect; toolchain mode refuses it. ADR-0629.
- README §One namespace across tabs: host recipe to hand a `storage.namespace` between tabs over a `BroadcastChannel` (owner answers busy, or flushes and disposes; the asker's `createSandbox` waits for the writer guard), with measured release timings; run as is by the no-COI lane.
- `sandbox.fs` and `project.fs` methods take an optional `signal`: abort rejects the caller with Node's `AbortError` at once (or before sending, if already aborted) without terminating the Worker; an operation the Worker started still completes and may apply (#634).
- `sandbox.fs`/`project.fs` `readFile(path, null | {} | { encoding: null })` reads bytes, as Node; a `project.fs` call aborted in the same tick sends nothing.
- `serviceWorkerScope` (toolchain mode): register the rifty Service Worker at a scope that does not contain the host's pages; no-COI child processes work when `toolchain.workerUrl` is inside it and are refused (`child_process.spawn.service-worker`) when it is not. Unless the scope holds both the page and `/preview/`, `startBin` throws `NotImplementedError('sandbox.preview.service-worker-scope')` and the capability report marks `toolchain.dev-hmr` throwing. Default scope `/` is unchanged (ADR-0539 amendment, #914).
- The no-COI sandbox is ready sooner: ready no longer waits for what runs a Node program (module loader, Node's globals and builtins, the child's module). The toolchain Worker fetches it from its start, beside opening. Opening and `fs` (the sandbox's or a project's) do not wait for it; the first `runBin`, `startBin`, `project.run` or `runtime.eval` does, and so does an `install`, `open` or `applySnapshot` that starts before it lands. `startupTimeoutMs` still binds it, counted from the Worker's start. If it fails (offline, a 503) or has not landed by then, each program call fails with `SandboxProgramLoadError` (`sandboxErrorKind`: `program-load`) naming the reason and `sandbox.restart()` (`runtime.eval` resolves `ok: false` with it); `fs`, `install`, `open` and `applySnapshot` keep working (ADR-0620).
- Behaviour change, `vmEngine: 'quickjs'`: ready no longer waits for the QuickJS WASM; the first program does. A failed load still fails only the `vm` call that needs it; `sandbox.restart()` loads it again.
- Snapshot progress: `entries` arrives at each 1% of the total and once all are written; flush counts arrive once per OPFS commit. Counts stay native, the last one still reaches the listener.
- The no-COI sandbox opens sooner: the toolchain Worker starts while the Service Worker registers, not after it. The opening still settles after both, with the same result, `swError` and error; a log line about a failing Worker can now come before the one about a failed registration. The `worker-spawned` event comes right after the call. With a `blob:` Worker URL the order stays as it was.
- A toolchain Worker that stops while `createSandbox()` is still opening rejects it; the sandbox could resolve with a dead runtime.
- README: what a failed load of the installer or the project command leaves, and how to retry.
- Add provisional `toolchain.npmImageUrl` for original npm and npx in new no-COI sandboxes.
- `import { createSandbox } from '@riftydev/sdk'` adds 50.5 KB min (17.1 KB gzip) to the page's eager bundle under esbuild, was 114.3 KB (35.7 KB). Generic mode still loads the VFS on demand.
- Document when no-COI commands replace the Worker and what state can persist across commands.
- Add optional `toolchain.registryOrigin` for public guest registry access through the no-COI toolchain registry URL.
- Update copied no-COI toolchain Worker assets with the SDK for protocol v8. `runBin` preserves its `{ exitCode }` result across replacement after a guest locks a changed process identity.
- `project().run(command)` without `env`: the guest gets the login environment (`HOME=/home/rifty`, `USER=rifty`, `SHELL=/bin/sh`, `PATH=/usr/local/bin:/usr/bin:/bin`) — was an empty one; a given `env` is still taken exactly.
- README: a tarball download failure in the shadow cold-cache refusal names the tarball URL (`Failed to fetch tarball <url>: 404`).
- README: frozen snapshots on a cold shared cache now reinstall the kept lockfile by fetching the substituted pin's recorded tarball; the documented `EBROKENLOCK` text is the registry-cannot-serve-it case. ADR-0547 2026-12-07.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- README links point at `github.com/rifty-labs/rifty`.
- A project command whose realm retires after completing (`retire`, ADR-0581) reports its own effects; the Worker is still replaced.
- Document frozen prepared snapshots (`profile: 'frozen'`, named `compact` before release) for no-COI apply/build/saved reopen/reapply and the cold-cache install refusal text; no install policy change (ADR-0547).
- README and `SandboxCommandOptions.env` state that every no-COI `node` shares the toolchain Worker's JS realm: earlier commands' globals, builtin-module patches and state, intrinsics and `process` properties persist; rifty's `__rifty`/`__riftyImport` globals are visible (compat process.md).

- No-COI child processes require a controlling rifty Service Worker; report missing transport explicitly while SW-free file/command APIs remain available. Toolchain protocol v7 requires matching Worker assets (ADR-0539).

- Link the shared no-COI agent reference host with explicit initial preparation and saved open; remove automatic snapshot identity/force/reconciliation policy (ADR-0489/0490).

- Add captured toolchain.registryUrl and readonly registryConnected; project/agent npm install reports registry-missing without a connection. Toolchain protocol v6 requires matching copied assets (ADR-0487).

- Add early SandboxOpening.runtime.on, structural sandboxErrorKind and real boot/snapshot progress; preserve awaited readiness and restart subscriptions (ADR-0486).

- README links the browser support matrix (ADR-0469).
- Report no-COI Worker/threaded-WASM capability as the explicit worker_threads.Worker gap; shared memory allocation remains native (ADR-0470).

- Clarify checkCapabilities as synchronous realm presence; link active Workbench diagnostics without changing SDK behavior.

- Add stopResident: reuse whole-Worker replacement without resident replay,
  preserving activation recovery and dirty reporting; restart keeps its replay. ADR-0426.
- Document distinct namespaces for same-origin Workbench and SDK toolchain writers, including preferred-policy contention rejection.

- Deliver startup storage diagnostics to the existing logger on initial boot and restart; keep default backend loading separate from host namespace exports.

- Report a never-admitted command as failed even after Stop; a settled command's failed/unknown persistence marks the next restart's unflushedWrites.

- Add no-COI project filesystem methods and stateless command handles with streamed output, owned Stop and explicit Worker replacement.

- No-COI toolchain protocol is now v5 (v3/v4 never shipped). Upgrade the SDK and self-hosted toolchain Worker together; mismatched versions reject the handshake.
- Add explicit applySnapshot with validated input/conflict force and registry-free ordinary saved open; interrupted applications never impose install-status admission (ADR-0417/0420).

- Expose captured no-COI storage namespace/policy and startupTimeoutMs; report fallback reason and preserve configuration on restart; `sandbox.vfs` keeps the last booted report while a restart replacement starts (ADR-0419).

- Add toolchain.open({cwd, registryUrl}) for compatible saved installations; preserve dependency edits and require explicit install for missing/incompatible proof.

- Load the page VFS backend only for generic sandbox creation; import failure retains the visible memory fallback.

- No-COI toolchain defaults `node:vm` to rewrite; `vmEngine: 'quickjs'` restores
  real-realm execution. Selection reaches boot and survives restart; capability
  report discloses rewrite divergences (ADR-0383).

### Fixed

- Keep no-COI recovery in its controller; retain a detached fallback only during Worker replacement, preserving recovery after failed restart attempts.

### Added

- **No-COI resident tools and explicit restart (ADR-0377).** Toolchain
  sandboxes expose package-generic `startBin`, SW preview wiring and
  `restart({preview,beforeStart})`; restart restores the installed runtime
  binding snapshot without network and reports an unacknowledged public write.

- **Explicit shared-memory-free toolchain sandbox (ADR-0375).**
  `createSandbox({requireCrossOriginIsolation:false, toolchain:{workerUrl}})`
  handshakes one Workbench Worker and exposes frozen capability reporting,
  manifest install, and run-to-completion installed-bin execution. The
  toolchain option requires literal `false` plus only its nested Worker URL;
  union-typed options remain callable while specific overloads narrow returns.

- **`@riftydev/sdk/ts-language-service`** — subpath re-export for `@riftydev/ts-language-service`.

- **ADR-0131 — `sandbox.fs` for AI-agent file IO.** `createSandbox()` now exposes
  the runtime Worker-backed `fs.readFile()` / `fs.writeFile()` surface while
  keeping `sandbox.runtime` unchanged. PR #21 review: TSDoc now states the two
  load-bearing gotchas — `fs` paths anchor at the VFS root (not the guest cwd
  `/workspace`), and `sandbox.vfs` reports the PAGE-realm backend probe while
  the runtime Worker's backend can independently fall back to memory.

- **ADR-0071 — umbrella `@riftydev/sdk` package (EPIC B).** One-install front door over
  the `@riftydev/*` scope.
  - **B1 — subpath re-exports.** `@riftydev/sdk/vfs`, `@riftydev/sdk/io`, `@riftydev/sdk/kernel`,
    `@riftydev/sdk/runtime` (→ `@riftydev/runtime-js`), `@riftydev/sdk/wasi` (→ `@riftydev/runtime-wasi`),
    `@riftydev/sdk/net`, `@riftydev/sdk/npm-client`, `@riftydev/sdk/shell`, `@riftydev/sdk/terminal`,
    `@riftydev/sdk/service-worker`. Each re-exports the matching package verbatim, kept
    `external` at build time so the singleton state in io/kernel/vfs is shared,
    not duplicated (ADR-0070 D4, DD-1).
  - **B2 — `createSandbox(options)` façade.** Framework-free boot pipeline
    (capabilities → COI guard → VFS backend with memory fallback → service-worker
    registration → runtime worker) returning a live `RuntimeController`. The
    host-specific `workerUrl`/`serviceWorkerUrl` are inputs (EPIC E owns the
    template that produces them). Unit-testable via the `SandboxDeps` seam.
  - **B3 — `checkCapabilities()`.** Preflight gate wrapping runtime-js
    `detectCapabilities`.

### Changed

- `createSandbox` rejects a non-boolean `requireCrossOriginIsolation`, including
  explicit `undefined`, before VFS, service-worker or Worker boot;
  omitted/true/literal-false behavior stays unchanged.

- Corrected Vite host-wiring examples to use a production-emitted
  `@riftydev/runtime-js/worker?worker&url` asset with an ESM Worker build instead
  of an indirect package URL that Vite could not bundle.
- Clarified the SDK README host-wiring boundary: consumers still own COOP/COEP
  headers, bundler-resolved runtime Worker URLs, bundled same-origin `sw.js`
  from `@riftydev/service-worker/sw`, and same-origin WASM assets for
  sqlite/WASI use.
- Documented the SDK trust model and current resource-control limits; no runtime
  behavior changed.

### Fixed

- Public runtime, fs and toolchain operations fail fast with
  `SandboxRestartBusyError` while restart owns the replacement generation;
  `beforeStart` still receives a restored-generation-bound fs surface.
- Retained and fire-and-forget writes through `beforeStart` RuntimeFs share the
  public pending-write ledger, so a replacement reports them dirty when killed.

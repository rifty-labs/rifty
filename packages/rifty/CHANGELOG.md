# Changelog

## [Unreleased]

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

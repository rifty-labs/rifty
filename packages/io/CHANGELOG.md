# Changelog

## [Unreleased]

- Internal: `takePort(port, use)` tells what for: to answer requests, to read bytes, to connect from. `portBind` tells one `listen` on a port from the next (ADR-0707).
- Internal: the seam through which `node:http` asks for `http-parser.wasm`, and `_http_common` among the built-in names.
- Internal: `hideBrowserGlobals(names, true)` leaves on the global what the embedder assigned there under a name of its own (ADR-0703).
- Internal: Node's names a Worker has on a prototype (`queueMicrotask`, `structuredClone`, `crypto`, …) become the program's global's own.
- What `performance.eventLoopUtilization()` and `process.getActiveResourcesInfo()` read: the time between a program's stretches of work, and the registry's `netHandles`.
- `registerNetAddresses`, `netAddresses` (how `net` reaches its address classes) and `fileGetters` (getters an `import` leaves unread until their name is used).
- `util.inspect` of an error serves the uncaught-error report of `@riftydev/runtime-js` (internal: `inspectWithStacks`). No change for programs.
- `AsyncResource#asyncId()` and `EventEmitterAsyncResource#asyncId` are real: one growing number for each resource.
- `PREVIEW_DOWNLOAD_MARK`: the fragment of a preview request whose answer is saved (ADR-0690).
- `http.request` and `net.Socket` in a browser no longer send the cookies of the page's user to the page's own origin, nor keep a `Set-Cookie` from it, nor use an HTTP login the browser remembers for it (ADR-0704).
- A listener of `addAbortListener` leaves through a `Proxy` over its signal, as in Node.
- `@riftydev/io/internal/web-classes` has the realm's `Request`, `Response`, `Headers` and `AbortController` for rifty's own HTTP: Node's, once `captureRealmWebClasses` has taken them; in a realm without Node's fetch, the global ones at each use.
- A bundle that takes only a part of the package (the SDK's page entry, the Service Worker) no longer carries, or runs at its import, the search for the longest string of `buffer.constants` and the tables of `transcode`: 0.4 KB less in a page.
- Constants of the preview page protocol: `PREVIEW_ADDRESS_TIMING`, `PREVIEW_OPENER_ASK`, `PREVIEW_CHILD_CLAIM`, `PREVIEW_PAGE_LISTENS` and the type `PreviewOpenerQuestion` (ADR-0690).
- `@riftydev/io/internal` has `isNodeUrl`, Node's test of a URL, for `net` and `runtime-js`.
- `@riftydev/io/internal` has `hostWebSocket`, the realm's own `WebSocket` whatever the program puts on the global object, and `captureHostWebSocket`.
- Internal: in a browser the network under `node:http` gathers a streamed upload before it sends it.
- New `ownsPort(port)`: whether this process has the port in the project's table of ports.
- Removed from the root: `browserWebStreams`; it is at `@riftydev/io/internal/web-streams`. A consumer importing it from `@riftydev/io` (0.14.0 exports it) or `@riftydev/sdk/io` breaks. It still captures the host's classes itself. Node's web streams no longer load with the root. Added to the root: `captureHostStreams`, `registerWebStreams`, `webStreams`, `WebStreamsPart`, `webStreamsAbsent`.
- Add `webStreamsAbsent`: a worker entry that leaves the web streams group out lists it. `node:stream/web` imports with Node 24.16's names, and each of its 17 globals is that module's own stand-in, as in Node, where the global is the export. Blob's `stream` and the stream core's `Readable`/`Writable`/`Duplex` `toWeb`/`fromWeb` are stand-ins in Node's shape. Every use throws `NotImplementedError` naming the 'web-streams' capability (ADR-0621 amendment 2026-12-26). `generate-node-builtin-exports.mjs` writes these shapes (`streamWebFunctions`, `webStreamsMembers`, `webStreamsMembersFunctions`), and the drift check covers them.
- `registerWebStreams` / `webStreams`: the realm's web streams part, either Node's (the runtime-js group) or the absence's stand-ins.
- `captureHostStreams` takes the host's classes for rifty's own resource I/O.
- A host that serves `dist/` file by file gets one more io file wherever Node's web streams load: `dist/internal/web-streams.js`, 219,643 B. Its code moves out of io's large shared chunk, which shrinks from 501,746 B to 282,658 B; an entry that loads io's root without them takes 216 KB less (`dist/index.js` closure 905,858 → 689,451 B, same 9 files). Bundled graphs keep their files per stage.
- `@riftydev/io/internal`: `asyncContext.domains`, through which `node:domain` runs callbacks in their domain (ADR-0672).
- Internal: `browserGlobals()` gives rifty's code the browser's names a program no longer sees, `realmRecord` holds what rifty keeps once per realm (ADR-0675).
- `processName(command)`: Linux's name of the process with this command line.
- The turns of a program can be timed for `process.cpuUsage()`, from its first call on (ADR-0681).
- `inspect`, `format` and `formatWithOptions` of `./internal` are Node v24.16.0's own `lib/internal/util/inspect.js` (`InspectOptions` has every Node option). **Breaking**: `depth` defaults to 2 and long values break over lines, as Node.
- `util.types` `isAsyncFunction` / `isGeneratorFunction` are `false` for a bound function, and a `Symbol.toStringTag` of the value's own no longer hides what it is.
- `registerHttpExchange`/`httpExchange`: net's route to a port of the project as a seam for Node's `fetch`; `isLoopbackHost` moves here from net. A realm composed without net names the capability.
- `registerSocketFiles`: where `net` keeps the names of path sockets (ADR-0660). `registerSocketEnd`, `endSockets`: they close with the program.
- A callback the event loop delivers is Node's turn where the realm has `scheduler.postTask`: its `process.nextTick` callbacks run when it returns, before its promise jobs.
- `sleepSync(ms)`: block this thread; it spins where nothing may block (no `SharedArrayBuffer`).
- `StdinState`: what a poll finds on a stdin.
- `createPortTable`, `inheritPortTable`, `portTableForWorker`, `endRun`, `takePort`, `leavePort`, `portOwner`: who listens on a port, in memory the processes of a project share. (ADR-0671)
- **Behaviour change:** `ProcessExit.signal` is any signal's name, not `SIGINT` or `SIGTERM` alone: a program ended by `SIGKILL` is `{ code: null, signal: 'SIGKILL' }`, not `{ code: 137, signal: null }`. `shellCommandExitCode` gives the shell's 137 for it.
- `util.inspect` prints an `Error` and a `RegExp` of another realm as such (was `{}`).
- Tests: `stream-names-bundled.test.ts` builds, loads and reads its three bundles at collection; each row holds only its assertions against the Node oracle, so a slow esbuild run on a busy runner no longer meets vitest's 5 s row timeout (#1231). Each row also asserts Node, not Vite, loaded its bundle (`types.isModuleNamespaceObject`, trap vitest-built-mjs-blocks-main).
- `AsyncResource.bind(fn[, type[, thisArg]])` and `resource.bind(fn[, thisArg])`. No async context is carried yet.
- Node's internal errors and validators are one copy per realm: `events`, streams and `readline` throw one `AbortError` class, as Node (were a class each; web streams, `perf_hooks` and `util.parseArgs` share the other errors). A null-prototype object in `ERR_INVALID_ARG_TYPE` reads `[Object: null prototype]`. The DEP0172 warning of `async_hooks` obeys `process.noDeprecation`, and reads as Node's on the console of a host without a process (was `undefined: undefined`). What starts a program is 13.9 KB (gzip) smaller. `bindNodeEventsUtil` is now `bindNodeInternalsUtil`.
- `async_hooks.AsyncLocalStorage` and `AsyncResource` are Node v24.16.0's own classes: static `bind`/`snapshot`, `AsyncResource.bind`, `defaultValue` and `name` options, and a store kept across asynchronous calls.
- `@riftydev/io/internal/primitives` (repo seam, no public promise) exports only what runs before a program: `NotImplementedError`, the host's fetch, guest cpus, page memory, `shellCommandExitCode`, the host broadcast channel and `buffer-limits` (`kMaxLength`, `kStringMaxLength`, `bufferConstants`). The root exports the rest itself (`EventEmitter`, `Buffer`, primordials, the abort-signal patch, deferral, the builtin registry, the preview protocol, …), the same values: the no-COI owner fetches them with what runs a program, not in the start set `ready` waits for (ADR-0620). `@riftydev/io` and `@riftydev/sdk/io` export what they did. Stock no-COI start set −81.1 KB min / −26.5 KB gzip. A host bundling the root without code splitting for one name gets more: `{ EventEmitter }` 42.4 → 201.9 KB min (events now share a `dist` chunk with the stream stack), `{ Buffer }` 23.7 → 51.3 KB.
- Export `PreviewTransportErrorSource`, `PREVIEW_TRANSPORT_ERROR_HEADER` (`x-rifty-preview-error`), and `isPreviewUpstreamResponse(response, expectedToken?)` from `@riftydev/io` so preview readiness and warmup reject `!(status >= 100)` (`0`/`NaN`/opaque) and rifty-synthesized 502/503 responses carrying the controlling SW's per-SW-instance nonce (refreshed across SW idle restarts) while accepting any real upstream guest response (including Vite's `403 Blocked request` and guest-spoofed headers).
- Hardening: capture `TextEncoder.prototype.encode` and internal-slot TypedArray/ArrayBuffer getters (`viewLength`, `exactOwnBuffer`) in `buffer-codec.ts` / `buffer.ts`, export `unpooledWrap` to wrap already-owned buffers without a second copy, and use primordial `taByteLength` across non-UTF-8 decoders so guest overrides cannot alias a detachable `ArrayBuffer` or intercept `unpooledCopy` (ADR-0626).
- The page shares its tab's measured memory with its Workers: `pageMemoryForWorker()`, `readTabMemory()` (ADR-0639); they replace the page heap limit's own functions.
- `new CompressionStream()` and `new DecompressionStream()` read `zlib.wasm` (ADR-0640) and throw where they are made if it does not come, not at the first write.
- `SIGNALS` (Linux's signal numbers with their aliases), `isSignalName`, `signalName(number)`, `signalNames(signal)`: one table for `os.constants.signals`, `process.kill` and the shell.
- `util.inspect` and `console.log` print a `perf_hooks` histogram's readings, as Node (were its class name only).
- `inspect` of a rejected promise trims frames of a `[stdin]` program as it does `[eval]`.
- `Buffer.prototype` has Node's codec members `latin1Slice`, `utf8Slice`, `asciiSlice`, `ucs2Slice`, `hexSlice`, `base64Slice`, `base64urlSlice` and their `*Write` forms (Node's ranges, errors and anonymous names). Every busboy upload died on them: `chunk.latin1Slice is not a function` in Express with multer and in Nest. Parity `buffer/raw-codec-members`.
- `@riftydev/io/internal/primitives` (repo seam, no public promise) no longer exports `nodeBuiltinExports` and the absence groups (`childProcessAbsent` … `zlibAbsent`, `fetchAbsent`); the root exports them, the same values. In `dist/` they leave the chunk `internal/primitives.js` shares with the root (now in `index.js`): the no-COI owner fetches the names table with what runs a program, not in the start set `ready` waits for (stock −16.7 KB min / −6.4 gzip; a set's absences too). A host loading `dist` unbundled requests the same files per entry closure.
- `@riftydev/io/internal/primitives` (repo seam, no public promise): the root's exports less Node's stream stack (`streams/host.ts`: `Readable` … `pipelinePromise`, `createHostStreams`, `bindRootStreams`, `browserWebStreams`, `bindChildPipeCallback`, `rootStreamTick`); the same values, the root re-exports it. In `dist/` its closure holds none of the stream chunk. A host loading `dist` unbundled requests more files per entry's static closure (base → head): io `index.js` 4 → 7; kernel `index.js` 10 → 13, `./internal` 9 → 12, `worker-entry.js` 8 → 11; runtime-js `worker.js` 89 → 93, `index.js` 82 → 86, `./internal` 66 → 70, `./internal/runtime-worker-boot` 23 → 24; workbench `index.js` 50 → 54; the no-COI owner's start (`no-coi-toolchain-owner`) 32 → 33, ~585 KB less. Generic SDK consumer (packed budgets) gzip 501054 → 502411 B (cap 511000), min +131: the same two files; the root re-exporting primitives and module order inside them, not a split.
- An absence group's function whose call gives a promise in Node (`vm.measureMemory`, `sqlite.backup`, `child_process.exec` and `execFile`'s `[util.promisify.custom]`) now returns a promise rejected with the named `NotImplementedError` at call and `new`, never a throw (goal I5), whose `child` (Node's `exec` forms set one) throws it on read; `fetchAbsent`'s `fetch` the same way, by the realm's own promise. `generate-node-builtin-exports.mjs`: `PROMISE_FUNCTIONS` (was `PROMISE_GLOBALS`) lists them by path (flag 16; 32 where Node's promise sets `child`), and the run fails on a native or promise-naming function listed nowhere, or a listed one it no longer meets.
- `guestMaxCpus`, `inheritGuestMaxCpus`, `inheritedGuestMaxCpus`, `validateGuestMaxCpus`, `DEFAULT_GUEST_MAX_CPUS` (4): the realm's guest CPU cap (ADR-0629).
- Add `readlineAbsent`: a worker entry that leaves the readline group out lists it. `node:readline` and `node:readline/promises` import with Node 24.16's names; a function reads in Node's shape, every use throws `NotImplementedError` naming the 'readline' capability (a capability of its own: provisional, reversible; ADR-0621). `generate-node-builtin-exports.mjs` writes their shapes (`readlineFunctions`, `readlinePromisesFunctions`); the drift check covers them.
- `registerReadLines` / `readLinesInterface`: base's `FileHandle.readLines` takes readline's internal `Interface` from here; the readline group registers it, `readlineAbsent` a refusal naming `FileHandle.readLines` and the 'readline' capability.
- `node -p`'s promise line takes the console's inspect options (colours, `<pending>`/`<rejected>` styled `special`).
- `fetchAbsent`: Node's fetch globals (`Request`, `Response`, `Headers`, `FormData`, `fetch`) for a realm whose entry leaves the `fetch` capability out (a capability apart from net: provisional, reversible), handed where runtime-js `nodeFetch` would be. Each reads as Node's shape (`typeof`, `name`, `length`, own keys, `[[Construct]]`); its call, `new` and `prototype` read throw `NotImplementedError` naming it and "add the 'fetch' capability" (ADR-0621 §2 applied to globals); `fetch`'s call and `new` reject with it instead, as Node's `fetch` never throws (`PROMISE_GLOBALS`, shape flag 16). `generate-node-builtin-exports.mjs` writes their names and shapes from live Node 24.16.0 (`fetchGlobals`, `fetchGlobalsFunctions`); the drift check covers them.
- `util.inspect` takes `colors` as Node v24.16.0 does: the option (and the legacy 4th argument), `util.inspect.colors` and `util.inspect.styles` (read live, so replaced entries apply), every value part's style and an error's stack frames (`node:` builtins grey, `node_modules/<pkg>` underlined, the cwd grey). `util.formatWithOptions({ colors: true }, …)` colours what it inspects; `%s` stays plain. Without `colors` the output is unchanged.
- `createNodeZlib` moves from `@riftydev/io` to `@riftydev/io/internal/zlib` (added unreleased, `no-coi-zlib-group`); it takes io's `primordials` as a third argument; the root keeps the type `NodeZlibCore`. Node's `lib/zlib.js` is a generated file of its own (`streams/node/generated/node-zlib.js`) that imports nothing, and the root's stream bindings no longer import what re-exports it: no file the stream core is in, in io's `dist/` or a consumer's bundle, holds zlib's JS (ADR-0616). The no-COI owner fetches it with the zlib group, beside opening, not in the start set `ready` waits for: −17.5 KB min. `require('zlib')` unchanged.
- Add `channelNameFor` (moved from `@riftydev/net`, which re-exports it): the cross-realm channel name for an endpoint URL, for net and workbench alike.
- `netAbsent` also makes `tls.connect` (base's module, net's route) throw `NotImplementedError` naming the 'net' capability, unless net registered it.
- Add `nodeBuiltinExports`: per builtin, the names Node v24.16.0 exports (ADR-0623). The generated names now cover every Node builtin bar Node's `_`-internal ones; each module's are read in a fresh process (loading `node:crypto` adds `defaultCipherList` to `node:constants`), `process`'s from one fixed launch (an `-e` ESM program, empty env, no IPC).
- An absence group's member that is a function in Node now reads as a stand-in with Node's `name`, `length`, own keys, `[[Construct]]` and descriptor, the same by every way in; its call and `new` throw `NotImplementedError` naming the capability (Node's async function: its promise rejects with it), as do a read of its `prototype` and of a non-function static; Node's lazy accessor stays a getter only. Other members still throw on read. Vite's `promisify(gzip)` at load no longer throws without zlib (ADR-0621 §2, amended 2026-12-20).
- `generate-node-builtin-exports.mjs` also writes each module's function shapes from live Node 24.16.0 (`<module>Functions`); the drift check covers them.
- Add `zlibAbsent`: a worker entry that leaves the zlib group out lists it. `node:zlib` imports with Node 24.16's names, its deprecated constants non-enumerable as in Node, its read-only names unwritable through an heir and its non-configurable ones undeletable, as in Node; every use, Node's `CompressionStream` / `DecompressionStream` included, throws `NotImplementedError` naming the 'zlib' capability (ADR-0621).
- Node's `lib/zlib.js` and its constants table leave the stream core: `createNodeZlib` runs them on a core, and only what composes zlib imports it. The core binds just the failure codes it reads (ADR-0616). `createHostStreams()` returns `zlibCore` (what `createNodeZlib` takes) in place of `loadZlib`.
- An absence group's accessors, an heir's write and `NotImplementedError`'s `name` use null-prototype descriptors: a guest's `Object.prototype.get` / `set` / `value` no longer turns the first `require`, the heir's write or the named throw into a `TypeError` (ADR-0621).
- Add absence groups (`netAbsent`, `childProcessAbsent`, `workerThreadsAbsent`, `vmAbsent`, `wasiAbsent`, `sqliteAbsent`): a worker entry lists one in place of a builtin group it leaves out. Its modules import, link Node 24.16's export names and appear in `module.builtinModules`; every use throws `NotImplementedError` naming the module, the member and the capability to add. A composed group always replaces one (ADR-0621).
- `nodeEventsShared(id)` hands Node's own `internal/events/symbols` and `abort_listener` to other generated sets, so `events.on` recognises their `kFirstEventParam`. `Primordials` types `StringPrototypeCodePointAt`.
- On Chromium 108 `primordials.ArrayPrototypeToSorted` is the spec's copy (`LengthOfArrayLike`, holes as `undefined`, intrinsics captured before guest code) sorted by the native `sort` (a floor read, as `Symbol.dispose`); native engines keep their own. Node's readline loads there.
- Add `BuiltinGroup` and `registerBuiltins(groups)`: a worker entry names the Node builtins it carries; each group registers once per realm (ADR-0616).
- Generate Node 24.16.0 web streams beside the stream core and use its native completion and pipeline paths.
- Keep browser resource compression and response bodies independent of guest stream globals.
- Stream Node request bodies into browser Fetch and native responses without string conversion.
- Expose the current command’s process-end signal alongside the network loop.
- `ProcessExit`, `ProcessExitSignal` and `shellCommandExitCode` live here; `@riftydev/shell` still exports them.
- Let a registry socket own the guest event-loop reference across fetch requests.
- Draining invocation listeners on a frozen process preserves the program’s exit status.
- Console output and nested inspection show shallow `Timeout` handles, keeping sibling timers’ arguments private.
- Browser zlib streams inherit the process’s Node Transform and use its backpressure and teardown.
- Expose the HTTP TLS connection hook and track synchronous delegation to the built-in DNS resolver.
- Provide Node 24.16.0’s generated stream core to browser and in-process hosts. Keep operator cancellation private on Chromium 108, which lacks `AbortSignal.any`.
- Preserve the promise overloads of the package’s ESM `pipeline` and `finished` helpers. The guest’s `node:stream` functions require callbacks.
- Keep same-realm child stdout and stderr open when a child pipes HTTP responses or gzip output from its own `setImmediate` callback.
- Nested same-realm child pipes deliver deferred stream callbacks in the process that opened the pipe. A handled data listener error leaves buffered output and pipe closure intact.
- Share inspection, formatting, type checks, StringDecoder and AsyncResource with runtime-js through the internal io entry.
- Share the page heap limit across Worker bootstraps and entry bundles.
- Expose a host-only HTTP builtin factory binding for loader-local clients.
- Export `markTransferMode`, `transferModeOf`, `markAsUncloneable`, and Node's transfer-mode constants (`kCloneable`, `kTransferable`, `kDisallowCloneAndTransfer`) from `@riftydev/io` over a WeakMap (ADR-0598).
- `installAbortSignalPatch()` binds Node’s native resisting and weak listener symbols in-process. Browser guests use scoped `AbortSignal.prototype` listener methods and `Event.prototype.stopImmediatePropagation` (Cs). Plain `EventTarget.prototype` stays intact.
- Seed `SymbolDispose`, `SymbolAsyncDispose`, and `PromiseWithResolvers` in `primordials` when absent on the engine (Chromium 108 ES2022 floor, ADR-0469), using Node v20's `Symbol.for('nodejs.dispose' | 'nodejs.asyncDispose')` rule and an ES2022 `Promise` wrapper over the load-time intrinsic; expose them on `Primordials` with ES2022 types.
- `admitTask(run, owner)`: runs a task a host already delivers a task later, unless `owner`'s process is ending (ADR-0557 gate family).
- `stream.pipeline` aborts an http `ClientRequest` (or a client response's request) on failure instead of destroying it with the error, and leaves a stream that has already closed or been destroyed alone, as Node's `destroyer`.
- `kMaxLength` (2^53 - 1, Node's), `kStringMaxLength` (the engine's longest string: V8 2^29 - 24, Node's), `bufferConstants()` and `transcode` exported. `transcode` is Node v24.16.0's for every ascii/latin1/ucs2/utf8 pair, byte for byte (ICU's replacement and default-ignorable rules, simdutf's refusals; checked against live Node on every code point); its `name` is Node's in a minified bundle too. `kStringMaxLength` is read under SpiderMonkey as well (its refusal is an `InternalError`).
- An allocation the host cannot give answers with Node's error: `Buffer.alloc(n)` V8's `RangeError: Array buffer allocation failed`, `allocUnsafe`/`allocUnsafeSlow`/a filled `alloc`/`concat` `ERR_MEMORY_ALLOCATION_FAILED` (was V8's bare `RangeError`; in Chromium past 2^35 - 1 "Invalid typed array length").
- The stream core's `require('buffer')` is the live module: a `buffer.kMaxLength` patched before `node:zlib` loads bounds zlib's output, as Node.
- Small Buffers share Node's 8 KiB pool slab, as Node v24.16.0: `Buffer.allocUnsafe`, `Buffer.from(string | view | array-like | array)`, `Buffer.concat`, `Buffer.copyBytesFrom` below `Buffer.poolSize >>> 1` are views into one `ArrayBuffer` of `Buffer.poolSize` bytes (same `byteOffset`, 8-byte alignment, a string's worst-case `length * 4` estimate, a new slab when full, `poolSize` read per call); `alloc`, `allocUnsafeSlow`, `SlowBuffer`, `of` and large sizes stay unpooled (was: every Buffer its own `ArrayBuffer` at offset 0). `allocUnsafe`/`allocUnsafeSlow` validate `size` and `concat` its `list` and `length` with Node's errors (an invalid size or length could otherwise corrupt the pool). Parity `buffer/pool-slices`.
- The slab is untransferable, as Node's (`markAsUntransferable` now lives here, realm-wide): `ArrayBuffer#transfer`/`transferToFixedLength`, `ReadableByteStreamController#enqueue`, `ReadableStreamBYOBReader#read` and `ReadableStreamBYOBRequest#respondWithNewView` of a marked buffer throw V8's `TypeError` (`installTransferGuard`); Chromium would have detached every pooled Buffer of the realm.
- `Readable#read(n)` inside the first queued chunk returns a view of it, as Node's `fromList` (was a copy); with `setEncoding`, joins and pushed strings in that encoding stay off the pool, as Node's decoded strings. Parity `stream/readable-pool-spend`.
- Callback `stream.pipeline(...streams, cb)` returns the last stream and calls back `(undefined, undefined)` / `(err, undefined)`; `finished`'s success callback gets no arguments (Node's).
- `finished`/`pipeline` over a WHATWG web stream (a `TransformStream` stage too) throw `NotImplementedError('stream.finished.webStream' | 'stream.pipeline.webStream')` instead of a `TypeError`.
- Callback `finished(stream, cb)` returns Node's cleanup function; an options object (`finished(s, options, cb)`, `stream/promises.finished(s, options)`) throws / rejects `NotImplementedError('stream.finished.options')` (it was called as the callback).
- `pipelinePromise` (`stream/promises.pipeline`) takes no callback: a trailing function is a stage, refused with the `TypeError` every function stage gets (it was called as a callback and the Promise never settled). What it refuses rejects, never throws at the call; a trailing options object rejects `NotImplementedError('stream/promises.pipeline.options')`.
- A builtin name with `:` is an embedder's own module (`rifty:host`): `listBuiltins` leaves it out; new `isNodeBuiltinSpecifier` (a Node builtin's specifier only).
- `Buffer` is Node v24.16.0's: a plain function, callable with or without `new` — a number is `Buffer.alloc`, anything else `Buffer.from` (`new Buffer('x')` was 0 bytes, `Buffer('x')` threw); `Buffer.prototype`, `instanceof`, `Buffer[Symbol.species]`, `class X extends Buffer`, `Buffer.poolSize` (8192) as Node. `Buffer.from` follows Node step for step (array-likes, `{ type: 'Buffer', data }`, `valueOf`, `Symbol.toPrimitive`; anything else `ERR_INVALID_ARG_TYPE` with Node's message) and `Buffer.alloc` validates `size` as Node. Declared: DEP0005 is never emitted (`backlog/runtime-js/node-modules-caller-detection`).
- `buf.slice(start, end)` is `this.subarray(start, end)`, a view as Node (was a copy: a write through the slice did not reach the parent, silently); `buf.subarray` is Node's own (a fixed-length view, also over a resizable store). Vendored Node code that relies on the view now behaves as Node: a zlib stream whose `data` chunk is transferred fails with `Z_STREAM_ERROR` as Node (it continued on a copy).
- Streams wrap a written or pushed `Uint8Array` through the internal `FastBuffer`, as Node, not the public `Buffer.from` (a replaced `Buffer.from` reached every chunk); parity `stream/uint8array-chunk-not-public-from`.
- `Buffer`, its statics and prototype methods carry Node's names in any bundle — plain, minified, minified with keepNames (the isolate guest had `Buffer3` in frames; a minified build `Buffer.name === 'n'`; methods read `bufferToString`, `''` where Node has `toString`, `readFloatForwards`, …).
- The generated stream core (`@riftydev/io/streams/node`, workspace only) carries Node v24.16.0's `lib/zlib.js` whole; its `internalBinding('zlib')` is a host's (io names the gap). `internalBinding('constants').zlib` is Node's object: null prototype, read-only non-configurable keys. The core's `buffer` binding reads `Buffer` from the live module and gives Node's `kMaxLength`.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- Workspace subpath `@riftydev/io/streams/node` (the generated stream core and its bindings, for the isolate guest's build), not in the published exports. No other host imports it.
- `streams/node/`: Node v24.16.0's stream core and fs streams generated from pinned sources (ADR-0575, `pnpm node-streams:generate`, `check:node-streams-drift`), committed unminified (Node's function names kept), over rifty bindings. Not wired: no module imports it, bundles unchanged (unit 8c-i wires the isolate). Proof: the stream-core differential (`tests/integration/node-streams-differential.test.ts`).
- `streams/node/` bindings take io's one `primordials` object (ADR-0580) and the realm's `kIsNodeError` (`@riftydev/io/errors`, ADR-0581); the primordials are the generated file's own import; a host creates one core per process over its process object (`createNodeStreamCore(internalBinding, bind, process)`); host classes (`HOST_GLOBALS`) and the rifty members re-bound as Node internals are captured at the first `coreBindings()`, which throws by name for an absent one. Probe `bindings-vs-node.mts`, mutants `bindings-mutants.txt`; `check:primordials-only` covers `streams/node/bindings.ts`.
- `streams/node/` bindings' shapes are Node's: `process.nextTick`/`emitWarning` lengths, `isAnyArrayBuffer`, `isReadableStream`/`isWritableStream` unnamed, `zlib` constants as data (`zlib-constants.ts`).
- `Readable`'s tracking of Node's flags lives beside the stream (a `WeakMap`), no key of `_readableState`: a replaced, copied or proxied state works as it did. `on` / `addListener` / `removeListener` / `off` / `removeAllListeners` are ordinary functions. `on('data')` after an async iterator nobody asked was returned flows at the exit, as Node's (PR #486 round 10).
- `Readable` tracks Node's `flowing` and `readableListening` by Node's transitions (`node-flowing.ts`; `on` / `addListener` / `removeListener` / `off` / `removeAllListeners` are its own methods, as Node's, with the emitter's names and lengths) and reads them only once the process is exiting; before it a stream behaves as it did, its `_readableState` has no new key. `stream.finished` with a callback no longer rejects besides calling back, and refuses what is no stream (`ERR_INVALID_ARG_TYPE`) (PR #486 rounds 8 and 9).
- Once exiting a `Readable` with a `'readable'` listener does not flow, as Node's (`readableListening`): no `'data'` inside a push, none at a cleared `_exiting`. (PR #486 round 7).
- The deferral gate takes a continuation and nothing else (PR #486 round 6): a non-function throws whether or not it is refused, `admitTick` / `admitPool` run a continuation that is deferred already or that rifty runs inside the call; `tickRefused` / `loopStopped` are io's own. Once exiting a `Readable` follows Node's `kSync`, emits `'readable'` inside a `push(null)` of a stream read before, and an async iterator nobody asked yet no longer counts as a `'data'` consumer; the iterator moved to `readable-async-iterator.ts`.
- `deferTick` / `deferPool` / `deferTask` (and `deferTickThenPool`, `tickRefused`, `loopStopped`, `setProcessEndingProbe`): the one way builtins defer work that in Node is a tick or a loop completion; refused once the process is exiting, the same microtask until then. Once exiting a `Readable` does what Node's `addChunk` / `onEofChunk` / iterator do with no tick: a push emits `'data'` at once (or not, `kSync`), nothing is read ahead, an async iterator reads but is not woken, `'resume'` is not emitted (PR #486 round 5).
- `readBuiltinUncached` (the streams' read of `process` while guest code runs) calls no `String.prototype` method a guest can replace.
- Once `process._exiting` is set, `Readable` skips the steps Node defers on `process.nextTick` — a resume (a `'data'` listener, `resume()`, `Readable.from`'s start), `'readable'`, `'end'`, read-more, `destroy()`'s `'error'`/`'close'` — as Node's `nextTick` refuses them; a push's `'data'` to a flowing stream and an async iterator's start still run (Node: synchronous `'data'`, a direct `read()`). The steps stay microtasks (`backlog/runtime-js/readable-steps-on-microtasks`).
- The generated `internal/errors` takes the realm's `kIsNodeError` (ADR-0581): an `ERR_*`'s stack header is Node's `Name [CODE]: message` on the guest realms. `primordials` (typed `Primordials`) is exported; the events bindings (with the MaxListeners warning's emitter namer, Node's `getConstructorName` rule without its `wellKnownPrototypes` shortcut), the builtin registry and the active-process lookup read intrinsics only through it (`pnpm check:primordials-only`); the registry's factory table has a null prototype (`loadBuiltin('toString')` called `Object.prototype.toString` as a factory). `retireEventEmitterListeners` resets Node's `kShapeMode` by identity (the generator's `events` epilogue), never a guest's own `Symbol('shapeMode')`.
- `primordials` of the generated `events` are Node v24.16.0's own `lib/internal/per_context/primordials.js`, generated unedited (`src/primordials/`, `pnpm check:node-primordials-drift`, ADR-0580): one object per io copy, built when io evaluates, for every Node-source module set of io (was a hand-built 52-name subset). The generated loader re-evaluates a module whose evaluation threw (as Node's `compileForInternalLoader`; it kept a half-built module); esbuild's `__name` defines `name` with a null-prototype descriptor (a guest's `Object.prototype.get` made `events.on` throw). `retireEventEmitterListeners` resets Node's own `kShapeMode` (it wrote every own symbol described `shapeMode`, a guest's setter included). The host-side `nextTick` fallback calls `queueMicrotask` with no receiver.
- **Requires an ES2022 bundle target** (ADR-0580, `docs/public/sandbox-support.md`): esbuild 0.21.5/0.28.0 lowering class fields below ES2022 moves `super()` into Node's `NodeError` `get ["constructor"]()` — the bundle builds but a page or worker loading it throws `SyntaxError: 'super' keyword unexpected here`. Hit by Vite 5.4's default dev pre-bundle target (`['es2020','edge88','firefox78','chrome87','safari14']`) and bare `es2020`/`es2021`; set `optimizeDeps.esbuildOptions.target: 'es2022'`. Through esbuild 0.28.0 that Vite list (or `safari14`) already failed to build before (destructuring, 15 errors; now 56).
- `EventEmitter` is Node v24.16.0's `lib/events.js`, generated from pinned sources and printed with esbuild `keepNames` (`src/events/`, ADR-0580): Node's 20 exports (`on`, `getEventListeners`, `get/setMaxListeners`, `listenerCount`, `errorMonitor`, `captureRejections`, `EventEmitterAsyncResource`, `init`, `usingDomains`, …), the `_events` store, Node's errors (`ERR_INVALID_ARG_TYPE`, `ERR_OUT_OF_RANGE`, `ERR_UNHANDLED_ERROR`), the MaxListeners warning through `process.emitWarning`, `removeAllListeners` emitting `'removeListener'`, `once` wrappers `bound onceWrapper`. The hand-written emitter and its `_listenersMap` are gone. New exports: `retireEventEmitterListeners` (a silent clear for rifty's own teardowns), `kEnhanceStackBeforeInspector`, `bindNodeEventTarget`, `bindNodeEventsUtil`. `captureEventEmitterListenerScope` works over `_events`. Declared: compat modules.md `node:events`.
- `NotImplementedError` defines its own `name` instead of assigning it: under a guest's frozen `Error.prototype` building one threw `Cannot assign to read only property 'name'` and hid the named gap.
- `@riftydev/io/errors` (internal subpath, not consumer API) also exports `STACK_HOOK_OWNER`, the registry key of the realm's `Error.prepareStackTrace` owner (ADR-0581).
- `@riftydev/io/errors` exports `kIsNodeError`, the realm's one Node-error identity (ADR-0581): every rifty copy of Node's error classes defines it with this symbol, and the realm stack hook prints `Name [CODE]: message` for an error that has it.
- `EventEmitter.kMaxEventTargetListeners`/`kMaxEventTargetListenersWarned` (Node's symbols, non-enumerable). `bindNodeEventTargetSymbols`: where the realm's `EventTarget` is Node's (isolate guest, ADR-0579) `addAbortSignal` and the stream helpers' abort listeners resist `stopImmediatePropagation()` as Node's. The 2-argument `once` helper moved to runtime-js's `events.once` (Node's).
- `Readable#setEncoding` resolves names through `normalizeEncoding`, as Node's `new StringDecoder(enc)`: `''`/`null`/`undefined` → utf8 (threw `ERR_UNKNOWN_ENCODING`), every spelling (`'Utf8'`, `'UCS-2'`), `'__proto__'`/`'constructor'` and other non-names throw (were accepted, `readableEncoding` `null`). `unknownEncodingError` formats a non-string name as Node's `%s` (`{}`, `[ 'hex' ]`, `-0`, `5n`, `Symbol(s)`) through the formatter runtime-js installs once at builtin registration (`setEncodingNameFormat`, new export), so a guest's `util.format = …` does not reach it; without one, `String(name)`. Parity `stream/readable-set-encoding-names`.
- `Buffer` takes every encoding spelling Node's `normalizeEncoding` maps (`'UTF8'`, `'UCS-2'`, `'Latin1'`, `'BINARY'`, …) in `from`, `toString`, `write`, `fill`, `alloc`, `byteLength`, `indexOf`/`lastIndexOf`/`includes`; each keeps Node's own `''`/unknown rule (`from`/`write`/`fill` take `''` as utf8, `toString`/`indexOf` throw, `byteLength` falls back to utf8, an empty `toString` range with non-negative bounds returns `''`). The `Encoding` type also takes any string. Unknown name → `TypeError` `ERR_UNKNOWN_ENCODING` (`Unknown encoding: x`), not `Unsupported encoding`. `normalizeEncoding` (+ `unknownEncodingError`) is exported for `string_decoder`.
- base64/base64url/hex decode input outside the alphabet as Node: base64 takes both alphabets (`'a-b'` → `6be6`), skips other characters, stops at `'='`; hex stops at the first bad pair; a two-byte character reads by its low byte. `byteLength` returns Node's estimate; a fill that decodes to nothing throws `ERR_INVALID_ARG_VALUE`; `write` with a length writes whole utf8 sequences / utf16 units only. Hex decode is ~8× faster (1 MiB: 29 → 3.6 ms).
- `Buffer.alloc(size, fill)` fills the truncated length (`alloc(1.5, 'a')` → `61`); a fill that is no string or view is ToUint32'd (`fill(true)` → `01`, `{}`/`[]`/`null` → `00`), a view tiles its bytes. `Buffer.byteLength(view | ArrayBuffer | SharedArrayBuffer)` is its `byteLength` whatever the encoding (was the length of its string form); any other non-string throws `ERR_INVALID_ARG_TYPE`.
- Stream hooks dispatch as Node's: `Transform.prototype._write` runs `this._transform`, `_final` runs `this._flush` (a replaced `_final` still flushes on `'prefinish'`); a Duplex's embedded writable side calls the Duplex's own `_write`/`_writev`/`_final` with `this` = the Duplex; options install own `_x` properties. A subclass's (ES class, `util.inherits`, chain, late prototype) or own-property hook now runs — before, a Transform subclass passed chunks through and a Duplex subclass dropped writes. `PassThrough.prototype._transform` is the identity, so a `transform` option wins. Missing hook → `ERR_METHOD_NOT_IMPLEMENTED` (`_write()`, `_transform()`); base `_write` delegates to `_writev`; `Writable.prototype._writev === null`, no base `_final`; `Duplex.prototype._write === Writable.prototype._write`. The symbol-keyed writable-side factory is gone (PR #433).
- A `_final` (or Transform `_flush`) that throws synchronously destroys the stream (`'error'`, `'close'`, then the `end()` callback) instead of escaping `end()`; a single write no longer reads `_writev`; identity-shared prototype values (`_writev`, `Duplex.prototype._write`, `Transform.prototype._final` named `final`) are enumerable as in Node.
- `EventEmitter` and the legacy `Stream` keep their names in a bundle's frames: a callback with an emitter as `this` reads `EventEmitter.onX` (the isolate guest bundle printed `EventEmitter2.onX`: a function named like the module's export was renamed by the bundler; `constructor.name` was already right); named by a property key now, so their `toString()` starts `function() {`. `packages/isolate-host/tests/bundle-public-names.test.ts` fails on a `function`/`class` declaration named a Node builtin export plus a digit; stream constructors still read `publishedConstructor` in frames (ADR-0571, `backlog/runtime-js/guest-builtin-names`).
- `Readable.fromWeb`/`Writable.fromWeb` brand checks load in a realm without web streams (isolate host, ADR-0557): no value there is a web stream.
- `EventEmitter.prototype.on === addListener` and `off === removeListener` (one function per pair, as Node): readable-stream 2/3/4's `addListener = on` override no longer recurses (`RangeError`). `events.once`, `Readable.pipe`/`unpipe`, `Readable.toWeb`, the async iterator, `Writable.toWeb` and `pipeline` detach through `removeListener`, Node's name, so an override of only that name still sees them. `on`/`off` stay method-typed (`interface EventEmitter`): a TS subclass can `override on() { return super.on(…) }`. `once`/`prependOnceListener` return `this`, not the `on`/`prependListener` result.
- utf8 decode keeps a leading BOM like Node: `Buffer#toString`/`bytesToString` and `Readable#setEncoding` (utf8/utf16le) decoders run with `ignoreBOM: true`; `setEncoding('latin1'|'binary')` decodes through Buffer's latin1 (TextDecoder's label is windows-1252). ADR-0069 D3 note 2026-11-17.

- Writable constructor write/writev/final options install the native replaceable _write/_writev/_final hooks; transport wrappers observe active writes instead of buffered admissions.

- Writable uses Node tick callbacks (success = null) and a cursor over the existing reentrant buffer; completed slots release payloads.
- `fetchHost` / `HOST_FETCH` separate browser resource I/O from guest Node Fetch semantics (ADR-0541): relative asset URLs remain host URLs.
- `fetchNodeNetwork` retains native-compatible HTTP egress inputs while the runtime owns response-body keepalive (ADR-0541).

- `openHostBroadcastChannel(name)` / `HOST_BROADCAST_CHANNEL`: rifty's own channels open the realm's native `BroadcastChannel`, never the guest global that holds the event loop (ADR-0529).

- `Readable.pipe` follows Node's end rule: `dest.end()` is skipped only for a literal `{end: false}` or the realm's
  `process.stdout|stderr` (`require('node:process')`), and such a pipe unpipes at source end; `pipeline` pipes
  `{end: false}` and ends each stage itself. Fixes vitest's `child.stdout.pipe(process.stdout)` crash. The process
  is read via the registry factory uncached (`readBuiltinUncached`, io-internal, ADR-0458), so a same-realm
  child's pipe never pins its process as the parent's `node:process`.

- Retire completed command listener scopes without guest meta-events; preserve surviving host listeners (ADR-0422).

- Canonical configurable preview paths: `normalizePreviewPrefix`, `previewPrefixPattern`,
  `buildPreviewPath`, optional parser prefix; `/preview/` remains the default (ADR-0409).

- Constructor initialization follows used exports; minified Buffer/EventEmitter/Stream retain Node names.

### Changed

- `Buffer.from(ArrayBuffer | SharedArrayBuffer, byteOffset?, length?)` now aliases
  the supplied backing store like Node (ADR-0350). Writes through raw,
  cross-realm, and WebAssembly-memory stores remain visible; offset/length,
  detachment, and grow behavior are parity-pinned. Omitted `length` tracks a
  resizable/growable store; explicit `length` stays fixed. Typed-array input
  still copies.

- `EventEmitter` is one callable listener-state owner for `new`, subclassing,
  `.call(target)`, and `util.inherits` (ADR-0324).

- **`synthesizePreviewUrl` stamps `Host: localhost:<port>`** instead of the synthetic
  `preview.local` (ADR-0189 D3, backlog net/preview-websocket-bridge): guest servers see
  the Host a REAL local dev run would; `Host`-derived consumers keep the original
  preview port and protocol-level `server.host` forcing can retire. Vite
  `allowedHosts` still has a separate recorded hang before that force can retire.
  `PREVIEW_LOCAL_HOST` stays exported for the explicit `setupHmrBridge`/devMode
  legacy path. Addressing change → SW_ROUTING_VERSION bump (`@riftydev/service-worker`).

### Added

- **`stream.compose` + `Readable.prototype.wrap` + `Duplex.from`** (Node v16) —
  `compose(...stages)` builds a `Duplex` (write→stage0→stageN→read) wired through
  the shipped `pipeline`, so an error in any stage destroys EVERY stage; stages
  may be `Duplex`/`Transform` instances or async-generator-function bodies
  `(source) => asyncIterable`. `Duplex.from(src)` builds a Duplex from a
  `{ readable, writable }` pair, a body function, or any iterable/async-iterable/
  string/Promise (readable-driven), and throws `ERR_INVALID_ARG_TYPE` on an
  unknown shape (no silent coercion). `Readable.prototype.wrap(legacyStream)`
  adapts a streams1 `'data'`/`'end'` source with `pause()`/`resume()`
  backpressure and returns the receiving Readable. `compose` and `Duplex.from`
  return an `instanceof Duplex`; Node's internal `Duplexify` class NAME is
  deliberately NOT replicated (out of scope). Iterable source ownership and
  writable-disabled parity remain `runtime-js/duplex-from-source-ownership`.

- **`Readable.prototype` async-iterator helpers** (v17→v22) —
  `map`/`filter`/`forEach`/`reduce`/`toArray`/`take`/`drop`/`flatMap`/`some`/
  `every`/`find`/`iterator`, lazy transforms over the base
  `[Symbol.asyncIterator]()`. Stream-returning helpers (`map`/`filter`/`flatMap`/
  `take`/`drop`) return an objectMode `Readable`; the rest return a Promise.
  `map`/`filter`/`forEach`/`flatMap` accept `{ concurrency, signal }`:
  `concurrency > 1` runs N callbacks at once but emits results in INPUT order (the
  mandatory guarantee — a peer's COMPLETION frees the slot, Node parity), and a
  `signal` abort rejects mid-iteration with an `AbortError` (`code:'ABORT_ERR'`).
  Validation matches Node: `map(non-fn)` → `ERR_INVALID_ARG_TYPE`,
  `take(-1)`/`drop(-1)`/`concurrency<=0` → `ERR_OUT_OF_RANGE`, `reduce` of an
  empty stream with no initial value → `ERR_MISSING_ARGS` (all the right
  Error subclass). `iterator({ destroyOnReturn })` controls early-return cleanup
  (`true` destroys the source, `false` leaves it resumable). A callback throw
  fails fast. All parity-proven vs real Node v24.

- **`Writable.toWeb` / `Writable.fromWeb` + `Duplex.toWeb` / `Duplex.fromWeb`**
  (Node v17) — the write/duplex half of the Node↔WHATWG bridge (pure-JS over
  Chromium `WritableStream`), completing the read half (`Readable.toWeb`/
  `fromWeb`). `Writable.toWeb(w)`: each web `write(chunk)` calls `w.write` and
  AWAITS `'drain'` when it returns false (serialized, drain-gated backpressure —
  the next chunk's `_write` is not reached until the prior completes); `close` →
  `w.end` + await `'finish'`; `abort(reason)` → `w.destroy(reason)`; `w` erroring
  rejects the writer's `closed`. `Writable.fromWeb(ws)`: `_write` pumps to a held
  web writer (its promise is the backpressure), `_final` → `writer.close`,
  `destroy(reason)` → sink abort; a web-side `controller.error(err)` destroys
  the Node writable. `Duplex.toWeb(d)` → `{ readable, writable }` (reusing both
  `toWeb`s); `Duplex.fromWeb(pair)` composes them into one `Duplex`. `Duplex`
  now carries `allowHalfOpen` (default `true` for a bare Duplex, Node parity):
  with `false`, the readable side ending auto-ends the writable side —
  `Duplex.fromWeb` deliberately defaults it to `false` (the OPPOSITE), honoring
  `{ allowHalfOpen: true }`. Non-WHATWG args throw a synchronous `TypeError`
  (`ERR_INVALID_ARG_TYPE`). Terminal reason/order/locks/signal remain
  `runtime-js/web-stream-adapter-terminal-lifecycle`.

- **`Writable` `cork()` / `uncork()` + real `_writev` batching.** `cork()` defers
  buffered writes (no `_write`/`_writev` while corked); `uncork()` flushes them —
  in ONE `_writev(chunks, cb)` call (Node's `[{chunk, encoding}, …]` shape) when
  2+ chunks are pending and a `_writev` exists, else sequential `_write` (order
  preserved). Nested cork is a counter (`writableCorked`); the buffer drains only
  when it returns to 0, and `end()` clears it (implicit uncork). A corked stream
  still reports backpressure (`write()` → `false` past HWM) and emits `'drain'`
  after the flush. The `writev?` option (and a subclass `_writev` override) is
  **re-added WIRED FOR REAL** — the previously-removed type-only placeholder lied
  (it did nothing); it is accepted now ONLY because it is honored. A `_writev`
  error errors every batched callback and destroys the stream. All parity-proven
  vs real Node.

- **Stream predicates + default-HWM accessors + `addAbortSignal`.**
  `isReadable`/`isWritable`/`isErrored`/`isDisturbed` (Node v16.14/v17.3) read the
  existing `_readableState`/`_writableState`; `isDisturbed` is backed by an
  EXPLICIT `disturbed` bit (set on first chunk-consumed or destroy), never
  inferred. Return shapes match REAL Node exactly: `isReadable`/`isWritable` →
  `null` for a non-stream (or wrong half), `isErrored`/`isDisturbed` → `false`;
  a non-stream input never throws. `getDefaultHighWaterMark(objectMode)` /
  `setDefaultHighWaterMark(objectMode, n)` (Node v19.9) — the default HWM is now a
  single module-level source of truth (65536 bytes / 16 objects, matching current
  Node; the ctors' hardcoded `?? 16*1024` is gone) read by the Readable/Writable
  constructors when no explicit `highWaterMark` is passed (an explicit option
  still wins). `addAbortSignal(signal, stream)` (Node v15.4) is a standalone
  export: aborting destroys with `AbortError` (`code:'ABORT_ERR'`), and a
  pre-aborted signal destroys immediately. Raw `signal.reason` in `cause`
  remains `runtime-js/add-abort-signal-reason-identity`.

- **`Readable.toWeb(r)`** (Node v17) — converts a Node `Readable` into a real
  WHATWG `ReadableStream`. Pull-driven (NOT buffer-the-whole-stream): the
  underlying source pulls exactly one chunk per WHATWG `pull()`, so a slow web
  consumer holds the source paused at its `highWaterMark`. `r` ending → stream
  close; `r` erroring → stream error with the SAME error; `reader.cancel(reason)`
  → `r.destroy()`. Mirrors the existing `Readable.fromWeb`. Parity-proven vs real
  Node (order/close, error propagation, cancel→destroy, backpressure, object
  mode); exported from `streams/index.ts`.

### Fixed

- Packed strict declarations keep Node's real `Duplex.toWeb` pair without a
  static-side suppression or widening `Readable.toWeb`.
- **Callable Node stream constructors (ADR-0353).** `Readable`, `Writable`,
  `Duplex`, `Transform`, and `PassThrough` now initialize legacy
  `util.inherits` receivers through `.call(this, options)` while preserving
  no-`new`, ES-subclass, prototype, static, name, and arity parity. Real memfs
  read streams can serve webpack assets without a package-specific fallback.

- **Node stream source protocol converges on one owner (ADR-0237–0239).**
  `Readable` now dispatches late-bound `_read`, keeps demand latched until
  `push`, bounds filtered refill, normalizes covered byte chunks once, and
  destroys on push-after-EOF with Node's coded error. `Readable.from` uses Node object-mode
  defaults and atomic string/Buffer sources without pre-demand `next()`.
  `fromWeb` adapters are cold, ignore hook getters, and share exact staged
  option/error/lock acquisition; valid signal lifecycle stays a loud gap.
  Writable admission now owns encoding/decodeStrings and shared plain-
  Uint8Array conversion. ADR-0240 separates synchronous internal completion
  from public effects, so scalar/batch HWM returns, drain, callbacks, errors,
  finish, and Duplex close follow Node without callback-before-return
  reentrancy. Focused fault/unit suites and parity match Node v24; remaining
  ArrayBufferView/invalid chunk kinds stay explicit in the compat backlog.

- **Node stream edge parity tightened after PR #102 review.** `Writable.toWeb()`
  and `Duplex.toWeb()` now reject pending web writes/closes with `AbortError`
  when the Node side is destroyed without an explicit error; `Readable.from()`
  stream helpers remain lazy until consumed; `isReadable()` stays true after
  `push(null)` until EOF is emitted; `Readable.fromWeb()` converts default-mode
  string chunks to `Buffer`s while preserving object-mode chunks; an
  already-aborted `addAbortSignal()` destroys synchronously; uncorked back-to-back
  writes no longer batch through `_writev` unless Node would; and
  `compose(...).destroy()` aborts stages with `AbortError` instead of a clean
  destroy.
- **`Readable.toWeb()` end-of-life fidelity (matches Node's `finished()`).** A
  source already ended or destroyed before conversion now settles the web stream
  on the next microtask instead of hanging forever; a `destroy()` without an
  error surfaces a premature-close `AbortError` on the web reader instead of a
  clean EOF (no more "truncated stream reported as complete" lie); and a
  web-reader `cancel(reason)` forwards the reason to the source `'error'` (an
  `AbortError` when none is given), matching Node. Regression-tested against real
  Node semantics.
- **`Readable.toWeb()` matches the rifty Readable surface more honestly.** It
  now requires a rifty `Readable` instance instead of accepting arbitrary async
  iterables as if Node's full stream coercion existed, and it preserves string
  chunks instead of converting them to Buffers. It also preserves emitted
  `ArrayBuffer`/typed-array/DataView chunk identity and type instead of
  rewrapping them as `Uint8Array`. It passes the supplied Web stream `strategy`
  through and maps web-reader `cancel()` to source `destroy()`, so the static is
  no longer a happy-path-only bridge.
- **`Duplex`/`Transform` honor instance `_write()` / `_final()` overrides.**
  Real package code such as `fast-glob` mutates a `PassThrough` instance's
  `_write` method after construction. The writable side now checks the owning
  stream instance before falling back to constructor options/default no-op,
  unblocking Prettier's file traversal path without a fake stream shortcut.
- **`Buffer` variable-width int accessors + `copyBytesFrom` + `INSPECT_MAX_BYTES` now validate like Node** (PR #62 review hardening; parity RED-then-GREEN vs Node 24). `write{U}IntLE/BE` throw `ERR_OUT_OF_RANGE` for an out-of-range/negative `value` (was a SILENT `& 0xff` wrap — a wrong-answer stub); `read{U}IntLE/BE` + the writers throw `ERR_OUT_OF_RANGE` for an out-of-bounds / non-integer `offset` or `byteLength ∉ [1,6]` (was a bare DataView `RangeError` with no `.code`). `Buffer.copyBytesFrom(view, offset, length)` validates `offset`/`length` — `ERR_INVALID_ARG_TYPE` (non-number) / `ERR_OUT_OF_RANGE` (non-integer or negative) — instead of silently coercing a string/float/NaN/negative through the `Uint8Array` ctor. `buffer.INSPECT_MAX_BYTES = N` rejects a non-number (`ERR_INVALID_ARG_TYPE`) / negative (`ERR_OUT_OF_RANGE`). The pre-existing FIXED-width accessors (`readUInt8`/`writeUInt8`/…) share the same gap — tracked in `backlog/runtime-js/buffer-fixed-width-int-validation`.
- **`Buffer.isBuffer` / `instanceof Buffer` are now bundling-robust (prod-only express crash).**
  The production multi-worker bundle can DUPLICATE the `Buffer` class across chunks
  (the global `Buffer` install vs the `node:buffer` builtin `require('buffer')`
  resolves to — verified `globalThis.Buffer !== require('buffer').Buffer` in a prod
  worker). `isBuffer` was `v instanceof Buffer`, class-identity-fragile across copies:
  express's `res.json` does `Buffer.from(body)` (one copy) and hands it to `etag`, whose
  `Buffer.isBuffer` (the other copy) returned `false` → `TypeError: argument entity must
  be string, Buffer, or fs.Stats` → **500 on every `res.json`** (express-sqlite preset,
  prod deploy only; the `pnpm dev` e2e never saw it). Now a shared
  `Symbol.for('@riftydev/io.Buffer')` brand (set on the prototype) backs both
  `Buffer.isBuffer` and a `[Symbol.hasInstance]` override (additionally requiring a
  `Uint8Array` instance so a bare branded plain object is not mis-recognized), so any
  rifty Buffer is recognized regardless of which class copy created it — the same brand
  technique the `buffer` npm package uses via `_isBuffer`.

### Removed

- **Dead type-only `writev?` option on `WritableOptions`** (backlog/runtime-js/silent-node-divergences). It was declared but used NOWHERE — `drainBuffer` always calls `_write` per chunk — so the type silently lied that batching was wired (no-silent-stub rule). Behaviour-preserving (no consumer passed it). Real cork/uncork/`_writev` batching is owned by `whatwg-stream-bridge-and-statics`, which re-adds the option when it lands.

### Added

- **`getInspectMaxBytes` / `setInspectMaxBytes`** — a live cell backing Node's mutable `buffer.INSPECT_MAX_BYTES` (default 50), read by the runtime-js inspector's `<Buffer …>` hex renderer so `buffer.INSPECT_MAX_BYTES = N` actually changes truncation. (backlog/runtime-js/web-globals-and-buffer-exports)
- **Variable-width `Buffer` integer accessors** `read{U}IntLE/BE(offset, byteLength)` + `write{U}IntLE/BE(value, offset, byteLength)` (1–6 byte, ≤48-bit; signed forms sign-extend; writers return `offset+byteLength`), **`buf.toJSON()`** (`{ type: 'Buffer', data: [...] }`), **`Buffer.copyBytesFrom(view[, offset[, length]])`** (explicit element-window copy of a TypedArray), and **`isUtf8` / `isAscii`** byte predicates (`node:buffer`). `copyBytesFrom`/`isUtf8`/`isAscii` reject a DataView with `ERR_INVALID_ARG_TYPE` like Node (a DataView is an ArrayBufferView but not a TypedArray). Parity-pinned vs Node v24. (backlog/runtime-js/web-globals-and-buffer-exports)

- **`Readable.fromWeb()` plus Promise-aware `pipe()` backpressure (ADR-0154).**
  WHATWG `ReadableStream` bodies can now become Node-shape `Readable`s while
  preserving chunk boundaries, and `Readable.pipe()` pauses when a sink's
  `write()` returns a Promise. This makes `Readable.fromWeb(body).pipe(res)`
  work with `@riftydev/net` `ServerResponse` without an adapter.

### Performance

Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` (+ `js-runtime-perf-adr-plan-2026-06-06.md`). All behavior-preserving except where noted; parity + unit suites green.

- **Hoisted module-level UTF8 codec singletons** in `buffer-codec.ts` (`UTF8_ENCODER`/`UTF8_DECODER`) — `encode`/`decode` no longer `new TextEncoder()/TextDecoder()` per call. One-shot utf8 codec is stateless, so a shared instance is byte-identical. The per-stream streaming decoder (`readable.ts`, `{stream:true}`, cross-chunk state) is left per-instance.
- **Batched `decode()` code-unit assembly.** The latin1/binary/ascii/utf16/base64 branches build chunked `number[]` and `String.fromCharCode.apply` over 8192-unit slices instead of per-char `s += String.fromCharCode(...)` (O(n²) concat → O(n)). utf16 trailing-odd-byte truncation (`units = length>>>1`) and the ascii 7-bit mask preserved; hex untouched (uses `toString(16)`).
- **`bytesToString` exported (ADR-0082).** `decode` is now public as `bytesToString` so text reads can decode zero-copy instead of via a throwaway Buffer copy. See ADR-0082; consumed by `runtime-js` fs.
- **Cached per-receiver full-range `DataView` for Buffer int/float accessors** (`buffer-prototype.ts`). `read/write{U,}Int*`/`Float*`/`Double*`/`Big*` reuse one lazily-built `DataView` (WeakMap-keyed per Buffer) instead of `new DataView(buffer, byteOffset+offset, N)` per call. OOB still throws `RangeError` (cached `dv.getX(offset)` past bounds throws — no byte-math garbage path). subarray/clone get a fresh view on cache miss; the `dv.buffer !== u8.buffer` guard rebuilds on backing-buffer change. Parity: `buffer/oob-accessors.case.ts`, `buffer/clone-dataview-survival.case.ts`.
- **`EventEmitter.emit()` single-listener fast path.** Exactly one listener: read it into a local and call it directly, skipping the `arr.slice()` snapshot alloc. `len>1` keeps the slice snapshot (once/removeListener-during-emit semantics). Both branches return `true`. Parity: `events/emit-single-listener-self-remove.case.ts`.
- **Stream single-schedule drain/flow.** `Writable` drains buffered chunks in a bounded sync loop (collapsing the one-chunk-per-microtask chain) and coalesces drain scheduling behind a `drainScheduled` flag; `Readable` coalesces a burst of `push()`/resume/flow re-arms behind a `flowScheduled` flag (its `flow()` already drained synchronously). Event order/values identical — only microtask-turn count drops. Full stream unit + `stream/*`/`http/*` parity + stream/http conformance green.

### Fixed

- **`Writable` destroys and errors every buffered callback on a `_write` error.**
  A failing `_write` callback errored only the in-flight chunk and stopped,
  leaving still-queued writes' callbacks uncalled and `destroyed === false`. It
  now destroys the stream (Node semantics): the failing callback gets the error,
  every buffered callback is errored, and `'error'`+`'close'` fire. Parity:
  `stream/writable-write-error.case.ts`.
- **`Readable.pipe()` destroys the source when a promise sink rejects.** On a
  rejected `write()` promise the source was left paused-and-undestroyed (producer
  leak); it now tears the source down after surfacing the error to the dest.
- **`Writable` now calls subclass `_write()` / `_final()` methods.** Real stream
  consumers such as npm `ws` implement `class Receiver extends Writable` and
  provide `_write()` on the prototype instead of passing `{ write }` options.
  rifty previously drained the chunk through the default no-op path, so the real
  `ws` package opened but never emitted `'message'` inside the module loader.
  Guard: `writable.sync-drain.test.ts` plus `ws-package-loader.test.ts`.
- **`Readable.toWeb()` bridges rifty `Readable` streams to Web `ReadableStream`.**
  This fills the Node stream static used by `@hono/node-server` to read HTTP
  request bodies; byte chunks stay bytes, string chunks stay strings,
  and object-mode chunks stay objects instead of being silently stringified.
  The full WHATWG bridge surface remains unclaimed in the compat matrix.

- **`Buffer.toString('ascii')` masks bytes >= 0x80 to 7-bit (`& 0x7f`).** Node's ascii decode is 7-bit (0x80→U+0000, 0xFF→U+007F); rifty previously emitted the raw byte. `latin1`/`binary` stay unmasked (full 0-255); ascii ENCODE is unchanged (Node does not 7-bit-mask on encode). Also corrects `setEncoding('ascii')` streaming decode (routes through `Buffer.toString('ascii')`). Parity: `buffer/tostring-ascii-mask.case.ts`.

### Added

- **`Readable.setEncoding(encoding)` + `readableEncoding`** (ADR-0069). After
  `setEncoding`, `'data'` events and `read()` return decoded **strings** (was raw
  bytes); the TextDecoder set (utf8/utf16le/latin1) decodes streaming-safe across
  chunk boundaries, the rest (ascii/hex/base64) per-chunk via `Buffer`. No-op for
  any consumer that never calls it (existing behaviour byte-identical). Required
  by `@effect/platform-node`'s body reader (`NodeStream.toString`), which calls
  `stream.setEncoding('utf8')` — so every opencode POST-with-body route depends on
  it. Parity: `stream/readable-set-encoding.case.ts`.

### Fixed

- **`EventEmitter` lazily initialises its state (Node mixin/`util.inherits`
  compat).** Instance state (`listenersMap`, `maxListeners`, `warned`) moved
  from eager class fields to lazy getters, so the methods work when the
  constructor never ran — the Node idioms `EventEmitter.call(this)` (via
  `util.inherits`) and copying `EventEmitter.prototype` onto a plain function
  (express's `app`, via `merge-descriptors`). Previously both threw
  `Cannot read properties of undefined (reading 'get')`. Found running real
  express@4.

### Added

- **Legacy callable `Stream` base (`@riftydev/io` → `Stream`).** Node's
  `require('stream')` IS the `Stream` constructor (a function inheriting
  EventEmitter) with the modern classes attached as statics
  (`Stream.Readable`, …, `Stream.Stream === Stream`). We collapse Node's
  `Readable → Stream → EventEmitter` chain, so this base exists purely so
  `util.inherits(SubStream, require('stream'))` + `Stream.call(this)` works
  (e.g. `send`'s `SendStream`). The `node:stream` adapter's `default` export is
  now this callable base. Conformance: `tests/conformance/builtins/stream-legacy.test.ts`.
- **`Buffer.allocUnsafeSlow` and `Buffer.isEncoding`.** `safe-buffer` only
  re-exports the real `buffer` module (the one carrying `Buffer.isBuffer`) when
  `from && alloc && allocUnsafe && allocUnsafeSlow` are ALL present; the missing
  `allocUnsafeSlow` made it fall back to a shim without `isBuffer`, so express's
  `res.send` threw `Buffer.isBuffer is not a function`. Conformance:
  `tests/conformance/builtins/buffer-statics.test.ts`.

### Changed

- `pipeline()` validates each argument is a stream-shaped object (an
  `EventEmitter` with `on(...)`) BEFORE wiring `pipe()` calls. Passing a
  plain object now throws `TypeError` synchronously with the offending
  argument's index (`"pipeline: argument must be a stream (index N
  received a non-stream value)"`), where previously the call would reach
  the pipe loop and crash later with a cryptic `dest.write is not a
  function`. Real stream subclasses are unaffected.
- `Duplex`'s internal writable-side factory hook is now keyed by a
  module-private `Symbol` (`INTERNAL_WRITABLE_SIDE`) instead of the
  `_internalWritableSide` field on the public constructor options bag.
  The public option type is plain `ReadableOptions & WritableOptions` —
  the hook does not appear on it. Only `Transform` (inside `@riftydev/io`)
  imports the symbol directly; subclasses written outside the package
  cannot reach it, so the type wall between "public option bag" and
  "internal subclass hook" is real and not just a naming convention.
- `Buffer.compare(a, b)` static now accepts the same four optional range
  parameters as the instance method
  (`targetStart?`, `targetEnd?`, `sourceStart?`, `sourceEnd?`). When
  omitted the behaviour matches Node's two-arg form; when supplied,
  comparison is delegated to `compareSlices(a.subarray(...),
  b.subarray(...))`. Note: Node 24's runtime `Buffer.compare` has
  `length === 2` and silently ignores any extras (verified via the
  parity runner). Our widened signature is forward-compatible — callers
  can pass ranges symmetrically and we honour them; no parity-runner
  case is added because Node would diverge here.
- `BuiltinFactory` is now parameterised over its return type
  (`BuiltinFactory<T = unknown> = () => T`) and `registerBuiltin<T>(name,
  factory)` is generic. Registration sites now preserve each builtin's
  concrete module shape, so a typo against an exported namespace becomes a
  typecheck error rather than a runtime surprise. Internal storage remains
  at `BuiltinFactory<unknown>` — one well-scoped cast inside the registry
  — and the `loadBuiltin(name)` lookup contract is unchanged
  (`Record<string, unknown> | null`).

### Added

- **ADR-0036: preview-protocol addressing module.** New module
  `src/preview-protocol.ts` owns the `/preview/<port>/...` URL convention
  and the synthetic `preview.local` host shared between
  `@riftydev/service-worker` (SW-side intercept) and `@riftydev/net` (port
  registry). Public surface: `PREVIEW_PREFIX_RE`, `PREVIEW_LOCAL_HOST`,
  `synthesizePreviewUrl(path)`, `parsePreviewPath(path)` — all re-exported
  from `src/index.ts`. Closes the silent-drift hazard between the SW's
  inlined regex and the `net.registry` doc-comment cross-reference;
  future routing-scheme changes are a single-edit change here.
  Orthogonal to ADR-0031 (`SW_PROTOCOL_VERSION` on every wire frame) —
  that pins the *frame format*, this pins the *addressing scheme*. New
  unit suite `src/preview-protocol.test.ts` pins the regex, host literal,
  URL synthesis, and the suffix-default behaviour (`/preview/<port>`
  with no trailing slash returns `rest: '/'`).

- **ADR-0035: `node:` builtin registry.** New module
  `src/builtin-registry.ts` holds the process-wide `name → factory` cache
  that backs `node:<name>` lookups. Public surface: `registerBuiltin`,
  `loadBuiltin`, `isBuiltinSpecifier`, `listBuiltins`, and the
  `BuiltinFactory` type, re-exported from `src/index.ts`. Implementation
  moved verbatim from `@riftydev/runtime-js/src/builtins/registry.ts` — same
  cache semantics, same `node:` prefix stripping, same re-register clears
  cache behaviour. The move closes the `@riftydev/net → @riftydev/runtime-js`
  reverse import that survived ADR-0012; both packages now reach the
  registry through `@riftydev/io` (forward-only). See ADR-0035 for the
  rationale and alternatives.

- `Readable.from(iterable, options?)` accepts `ReadableOptions`, forwards
  HWM/encoding/objectMode, and rejects non-iterables synchronously. ADR-0238 now
  owns Node's object-mode defaults, atomic bare string/Buffer boundaries, and
  cold iterator start.

- `Readable.unpipe(dest?)` — detach a single `pipe(dest)` wiring or all of
  them. Mirrors Node's `Readable.prototype.unpipe`. `pipe(dest)` now also
  installs symmetric error wiring (source-error tears down the dest hooks,
  dest-error / dest-close tears down the source hooks) and tracks per-dest
  cleanup in a `Map<PipeableWritable, () => void>`, so listener counts
  return cleanly to zero on every termination path. The `opts.end` option
  is honoured: `pipe(dest, {end:false})` no longer calls `dest.end()` on
  source `end`. Subsequent `pipe(dest, …)` calls to the same destination
  replace the existing wiring (the old cleanup runs first), so
  `unpipe(dest)` removes all of this Readable's wirings to that destination
  in one call. New unit suite `readable.pipe.test.ts` plus parity case
  `stream/pipe-unpipe.case.ts`.

### Fixed

- `Readable[Symbol.asyncIterator]` now removes the `data`/`end`/`error`
  listeners it attaches on every termination path — natural EOF, consumer
  `break`/`return`, or consumer `throw`. The iterator is hand-rolled (rather
  than `async function*`) so its `return()` and `throw()` hooks run the same
  cleanup. On early termination (before the consumer drained everything) the
  source is `pause()`d and `destroy()`ed, matching Node's iterator semantics
  so producers learn the consumer is gone. The "drained vs early-terminated"
  test is tracked via a `naturallyDrained` flag that's set only when `next()`
  returned `{done:true}` — distinguishing the case where the consumer
  finished the iteration from the case where the source happened to emit
  `end` before the consumer broke out. Previously `for await` left listeners
  attached after the loop; repeated iteration and early `break` both leaked.
  New unit suite `readable.async-iterator.test.ts` plus parity case
  `stream/async-iterator-cleanup.case.ts`.

### Changed

- **ADR-0034 (D-B, IRREVERSIBLE):** `@riftydev/io` stream primitives restored
  to Node's documented contract in one PR per the 2026-05-26 architecture
  review's Tier 1 #5. Five behavioural changes:
  - `EventEmitter.removeListener(event, listener)` now emits the synchronous
    `'removeListener'` meta-event after detaching the listener (suppressed
    when removing a `'removeListener'` listener itself to avoid infinite
    recursion). Node's `Stream.pipe()` cleanup machinery depends on this.
  - `Readable._readableState` field-bag added (Node `internal/streams/state.js`
    shape). `read(n)` now honours the requested size — exact-`n` slicing
    across queued Buffer entries via a new `sliceBuffer` helper, `n === 0`
    peek semantics, `n === undefined` "everything available" coalescing,
    and proper EOF transition (final `'readable'` then `'end'`). `flow()`
    pumps `_read` between flushes so flowing-mode keeps demand on the
    source. `push(chunk)` after EOF emits `'error'` (Node's
    "stream.push() after EOF" check). Public read-only accessors
    `readable`, `readableHighWaterMark`, `readableObjectMode`,
    `readableLength`, `readableEnded`, `destroyed` mirror Node's getters.
  - `Writable._writableState` field-bag added. `destroy(err?)` now flips
    `state.destroyed` synchronously, snapshots and errors the buffered-write
    queue (callbacks invoked with `err` on the next microtask), and rejects
    subsequent `write()` calls with the destroy error (returns `false`
    synchronously, schedules `cb(err)`). The in-flight `drainBuffer` callback
    checks `state.destroyed` before its success path so a `_write` that
    runs concurrent with `destroy()` doesn't emit `'drain'`/`'finish'`
    against a destroyed stream. Public read-only accessors `writable`,
    `writableHighWaterMark`, `writableObjectMode`, `writableLength`,
    `writableEnded`, `writableFinished`, `destroyed` mirror Node's getters.
  - `Duplex.prototype.write` / `Duplex.prototype.end` /
    `Duplex.prototype.destroy` now live on the prototype — no per-instance
    rebinding in the constructor. `writableSide` is now `readonly`.
    `Transform` constructor uses a new protected hook
    `DuplexInternalOptions._internalWritableSide` (factory) to inject its
    own `Writable` side wired to `_transform`/`_flush`, with a ref-cell
    back-filled after `super(...)` returns so the writable-side callbacks
    can reach the `Transform` for `push()`. `Object.getPrototypeOf(d).write
    === Duplex.prototype.write` now holds (matches Node).
  - `pipeline()` now calls `destroy(err)` on every other stage when any
    stage errors (Node's `cleanup` contract). Per-stage error absorbers
    installed at pipeline start; on first error, they trigger the destroy
    chain and stay attached for one microtask pass to absorb the
    deferred `'error'` emits from `destroy()`. When a callback is supplied,
    the returned promise gets a no-op `.catch()` so unhandled-rejection
    noise doesn't escape (callback IS the user's error path).

  Five new parity cases added under `tools/node-parity-runner/cases/`:
  - `events/remove-listener-meta.case.ts`
  - `stream/readable-read-n.case.ts`
  - `stream/writable-destroy.case.ts`
  - `stream/duplex-prototype-methods.case.ts`
  - `stream/pipeline-destroy-upstream.case.ts`

  Two existing unit tests updated under the ADR's explicit carve-out for
  ADR-boundary contract changes (CLAUDE.md hard rule "never modify a test
  to make code pass" still applies; this is the canonical exception). See
  ADR-0034 "Tests updated under this ADR's authorization" for the
  per-file diff summary.

- **ADR-0030:** `Buffer` is now a real subclass of `Uint8Array`. Prototype
  methods (toString, equals, write, swap, compare, copy, fill, indexOf,
  read/write{Int,UInt,Float,Double,BigInt}*) moved from per-instance
  `Object.defineProperty` stamping to `Buffer.prototype`. `Symbol.species`
  returns `Buffer`, so `buf.subarray()` and `buf.slice()` preserve the brand
  and `Buffer.isBuffer(buf.subarray())` is now `true` (matched Node).
  `Buffer.isBuffer(v)` collapses to `v instanceof Buffer`. The
  `buffer-methods{,-int,-extra}.ts` files were replaced by
  `buffer-prototype-{core,int,extra}.ts` (each declaration-merges the method
  shape onto the class).
- `BufferMethods` type alias removed from the public API — the method surface
  now lives directly on the `Buffer` class shape. Consumers that imported
  `BufferMethods` should import `Buffer` (the class) instead.

### Fixed

- `EventEmitter.prependListener` and `prependOnceListener` now emit the
  `'newListener'` meta-event before adding the listener, matching Node's
  contract (previously only `addListener`/`on`/`once` emitted it; the prepend
  variants silently skipped the hook). The pre-emit logic was extracted into a
  private `emitNewListener` helper so both insertion paths produce identical
  semantics. New unit cases under `event-emitter.test.ts` pin the behaviour.
- `Writable` no longer emits `'drain'` after every write that drops below
  `highWaterMark`. Per Node's protocol, `'drain'` fires only when a prior
  `write()` returned `false` (HWM tripped). A new internal `needDrain` flag
  gates the emit; small writes under HWM never raise `'drain'`. Parity case
  `stream/writable-drain.case.ts` covers both branches.
- `once(emitter, name)` now defensively removes both listeners on both
  resolve and reject paths (was relying on the auto-removing `once()`
  registration plus a single-direction `off`; defensive removal in both
  directions is hygiene against future drift). New unit tests in
  `event-emitter.test.ts` assert `listenerCount === 0` after each path.

### Added

- `NotImplementedError` helper exported for cross-package use.
- **ADR-0012:** promoted the shared Node-compatible primitives into this package as the source of truth:
  - `EventEmitter` + `once()` promise helper (`src/event-emitter.ts`).
  - `Buffer` factory + per-instance method patching (`src/buffer.ts`, split across `src/buffer-codec.ts` and `src/buffer-methods.ts`).
  - Stream primitives — `Readable`, `Writable`, `Duplex`, `Transform`, `PassThrough`, plus `pipeline` and `finished` — under `src/streams/`.
  - `runtime-js`, `kernel`, and `net` now import these from `@riftydev/io`; their previous in-package copies became re-export shims.
- `Buffer.write(s, offset?, length?, encoding?)` now honors both the `length`
  truncation and the `encoding` argument (utf8, utf16le, hex, ascii, latin1,
  base64, base64url). Previously both were silently ignored — utf8 was always
  used and `length` had no effect.
- `Buffer.alloc(size, fill, encoding)` now honors `encoding` for a string fill
  and tiles the encoded bytes across the full `size` (matching Node).
- Added `utf16le` / `utf-16le` / `ucs2` / `ucs-2` to the encoding enum (both
  `encode` and `decode`).
- New Buffer instance methods (real implementations, not stubs):
  `readFloatBE/LE`, `readDoubleBE/LE`, `writeFloatBE/LE`, `writeDoubleBE/LE`,
  `indexOf`, `lastIndexOf`, `includes`, `fill`, `copy`. Split into
  `src/buffer-methods-extra.ts` to stay under ADR-0024 line budget.
- `EventEmitter.rawListeners(name)` now returns the stored wrapper entries
  (matching Node — for `once(name, fn)` registrations, returns the wrapper
  whose `.listener` points to the original); `listeners(name)` continues to
  return unwrapped originals. `removeListener(name, fn)` now finds a
  `once()`-wrapped listener by `.listener` reference.
- New compat doc: `docs/compat/buffer.md`.
- New unit tests under `packages/io/src/` for both Buffer and EventEmitter
  behaviours. New parity cases under `tools/node-parity-runner/cases/`.
- Stream primitives now have a dedicated unit-test suite under
  `packages/io/src/streams/`:
  - `pipeline.test.ts` — Readable -> Transform -> Writable happy path,
    `pipeline()` error propagation from source and sink, `finished()` resolve
    on `end` and reject on `error`.
  - `backpressure.test.ts` — `Writable.write()` returns `false` past HWM and
    emits `'drain'` once; no `'drain'` for sub-HWM writes; `Readable`
    `pause`/`resume` and `push(null)` termination.
  - `transform.test.ts` — subclass with `transform` passed to `super()`
    correctly maps chunks; pinned test guards against future regressions in
    Transform's instance-field `write`/`end` rebinding (Finding #2 from the
    streams review); `Duplex.write` routes to the writable side without
    echoing to the readable side.

### Fixed

- The private `EventEmitter#listeners` instance-field name was shadowing the
  prototype `listeners()` accessor, making the Node-compatible
  `ee.listeners(name)` call un-invokable. Renamed the field to `listenersMap`
  and exposed `listeners()` as a normal method.

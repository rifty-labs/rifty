# ADR 0640: Files a program's first use reads: one reader, one place, one override

Status: Accepted
Date: 2026-12-23

> TL;DR: `zlib.wasm` leaves the browser bundle and becomes a file the first compression reads, by the
> way ADR-0630 made for `node-crypto.wasm`. Both (and the next) share one reader, one place — beside
> the worker's files —, one override, `globalThis.__RIFTY_ASSETS_URL`, and one failure text.

## Context

The generic start bundle was 0.4–8 KB under its 511 KB gzip cap from PR to PR. Measured 2026-12-23
(main ba2779f46 + #1015, #1024, #1026, #1042): of what a start can do without, `zlib.wasm` as inline
base64 is the largest single piece, 35.1 KB gzip of 503.5 (generic), 35.7 of 563 (toolchain). Of 373
packages in 183 projects two call `zlib` while they load; nine real programs (Vite 8 dev among them)
never do. ADR-0573 §2 chose inline bytes when no file mechanism existed.

## Decision

1. `runtime-js/src/internal/asset-file.ts` reads every such file: a synchronous request in a worker or
   a document (the published loader runs there; a service worker has none and says so), or `readFileSync` in a Node-hosted runtime. A caller gives the name, the module that needs it, its
   sibling URL (`new URL('./<name>', import.meta.url)`, literal so bundlers emit the file) and what to
   make of the bytes.
2. One override for all: `__RIFTY_ASSETS_URL`, the directory. It replaces ADR-0630 §5's
   `__RIFTY_NODE_CRYPTO_WASM_URL`, no longer read: a global per file grows an embedder's setup
   with each.
3. A file that does not come, is another (an HTML fallback) or is cut fails the call that needs it:
   `rifty: node:zlib could not load zlib.wasm (<url>): <reason>. Serve … there, or set …`. It is not
   kept: the next call reads again. No fallback engine. The call itself throws, in the callback form
   and a stream's `write()` too, as `node:crypto`'s does: a host set up wrong, not data a program handles.
   `new CompressionStream()` and `new DecompressionStream()` read the file and throw where they are
   made: isomorphic-git, which commits a new project in the Workbench's owner, drops the promise of its
   trial's `close()` (an unhandled rejection ended the owner) and deflates by itself on a throw.
4. `require('zlib')`, its constants and a stream object read nothing; the first write, `params`,
   `reset` or `crc32` does (ADR-0573's lazy point, unchanged). One compiled module per realm.
5. The isolate guest has no file to read and keeps the base64 module (`zlib-engine/index.ts`);
   `generate-zlib-wasm.mjs` writes both forms from one build, `--check` holds them equal.
6. An inlined `zlib.wasm` in a Workbench asset fails `check:esbuild-legacy-retirement`.

Rejected: a promise-based load before a program starts (its cost returns to every start); passing a
compiled `Module` between workers (a channel for a sub-millisecond compile).

## Cost

Chromium, Vite 8 production build served from localhost, a fresh browser per round, five interleaved
rounds, loaded machine; median (range), ms, inline base64 → file:

- First `gzipSync` of 1 KB: 6.4 (5.5–10.3) → 9.8 (8.9–27.5); the next 0.2 → 0.3; the first of the next
  program in that realm 0.4 → 0.5.
- In a child process: nothing cached 9.9 (7.0–10.8) → 10.0 (5.8–14.2), file in the HTTP cache
  9.0 (5.9–11.3) → 5.7 (5.0–7.9).
- First compressed reply of Express with `compression`: 13.6 (12.0–83.3) → 26.4 (15.1–36.4); the next
  4.7 → 4.6; first reply of a second server 5.1 → 4.9.

A network adds one request (63 KB, 26 KB if the host compresses it), once per HTTP cache.

## Consequences

- A host that bundles the worker with a tool that does not emit `new URL('./file', import.meta.url)`
  (esbuild) copies the runtime's `.wasm` files; without it Vite 7's `vite build` in a guest fails by
  name, at its gzip size report. The packed consumer proves the copied form.
- The Workbench's owner reads the file at open when it commits a new project to git; without it git uses its
  own deflate and projects open.

## Decisions

- 2026-12-24 — Node's code too, not only `.wasm`: `node-glob.js` (58 KB, 15 KB gzipped: `lib/internal/fs/glob.js`
  and minimatch), read by the first `fs.glob*` or `path.matchesGlob`. Such a file is a script over
  `host` and `module`, compiled by the host's `Function` (the loader needs it anyway); the bundle holds its bindings.
  A whole program, no top-level `return`: webpack and Rspack minify every `.js` they emit and fail the host's build
  on one (`check:es-floor` parses it as they do). One block, so a file cut anywhere does not parse.
  Failure text, override and re-read as above. The isolate guest holds the same text in its bundle.
  Rejected: an `import()`ed chunk (`globSync` is synchronous); the text in a wasm section, to keep "copy every
  `.wasm`": a container for nothing.
- 2026-12-26 — `module-hooks.js` (20 KB, 6 KB gzipped): ADR-0652's loading steps and chains, our TypeScript, read by the
  first `module.registerHooks()`. The registration stays synchronous and throws the failure text; the loader then has no
  hooks. What programs without hooks use (`module-url.ts`, the `active` question) stays in the bundle. It and
  `vm-engine.js` are built by one script, `generate-host-script.mjs`.
- 2026-12-27 — `node-assert.js` (47 KB, 12 KB gzipped): `lib/assert.js`, `lib/internal/assert/*`, the reader of the call's
  line and the colours, whole and unedited, in place of the hand-written `assert`, which passed tests that must fail and
  printed values as JSON. Read by the first `require('assert')`; `inspect`, the comparison and the error classes are the
  realm's. `assert(x)` quotes the line that ran, which V8 gives Node and no browser API gives: the realm's record of a
  script (ADR-0683, Corrections) has its text too.
- 2026-12-27 — `http-parser.wasm` (77 KB, 25 KB gzipped): llhttp with Node's `_http_common.js` and the socket half of its
  `_http_client.js` in the module's `rifty:lib` section, as `node-crypto.wasm` has them (ADR-0705). Read by the first
  `http.request` over a socket of the program's own or `require('_http_common')`.
- 2026-12-27 — `node-members.js` (40 KB, 14 KB gzipped): functions of `util`, `dns`, `tls`, `cluster`, `perf_hooks` and
  `process` few programs call, with Node's `internal/mime`, `internal/util/diff` and `checkServerIdentity`. The module holds
  a stand-in for each (`node-members/index.ts` `lateMembers`) that opens the file at the first use of any kind, so `name`,
  `length` and what a class has read as Node's; constants stay in the bundle
  (`http2.constants` since 2026-12-28, below). Rejected: getters on the module, which a namespace import
  or a `{ ...util }` opens all at once.
- 2026-12-27 — `node-sockets.js` (44 KB, 12 KB gzipped): `lib/dgram.js`, `lib/internal/{dgram,blocklist,socketaddress}.js` over a
  port of their native address code and a UDP binding that is Linux's loopback with nobody on it (what another party
  would see is refused by name), read by the first `node:dgram`, `net.BlockList`, `net.SocketAddress` or
  `dns.lookupService`. The two classes are values, not calls, and `import` reads a builtin's names at link: a getter in io's `fileGetters` is read at the use of its name
  instead. Its value never changes, so a program cannot tell; one it put in its place is read as before.
- 2026-12-28 — `node-websocket.js` (67 KB, 22 KB gzipped): undici's `WebSocket`, Node's own, over net's connection, read by
  the first `new WebSocket` to a loopback address (ADR-0676's rule). The constructor answers at once and connects inside, as
  Node's, so no `import()`, and the file has a copy of undici's `fetch` algorithm. The global stays the browser's class:
  each member of its prototype goes by whose object it is called on, from the realm's start, so `instanceof`, `extends`
  and a method taken, wrapped or frozen before the first socket hold for both. Rejected: events and frames of our own over
  the port bridge (a second WebSocket to keep as Node's); undici's class as the global (it cannot reach the network
  outside, which the browser's does).
- 2026-12-27 — `fs-cp.js` (12 KB, 4 KB gzipped: the walk of `fs.cp`), read by the first copy.
  zlib's engine and context (11 KB) go into `zlib.wasm` as its `rifty:zlib` section, as `node-crypto.wasm` has: no
  file more, and the first operation reads that one anyway; its arguments are checked before the read, as before.
  `brotli.wasm` has its own, `rifty:brotli` (ADR-0692); the handle both share, its checks and the turns of
  one-shot calls stay in the bundle.
  Rejected: `zlib-engine.js` beside the wasm, two requests for one use.
  Rejected: V8's value format behind `v8.Serializer` (−4.6 KB gzipped of the start set). The classes must be there
  before the file, so each method is a wrapper: one frame more, and an error thrown in a program's getter loses the
  program's own frame to the limit of ten where it kept it before. A file holds what is called without a wrapper.
  A file's script runs after the program may have replaced built-ins: running it calls none of theirs (no esbuild
  export helper, no array destructuring); parity `modules/first-use-after-replaced-builtins`.
- 2026-12-27 — `node-comparisons.js` (27 KB, 6 KB gzipped): Node's deep comparison (ADR-0593), read by the first
  `assert.deep*`, `util.isDeepStrictEqual` or `assert.throws` with an object. Its bindings stay in the bundle: they are
  taken before a program's globals. Of 23 ordinary programs on Node 24.16.0 only Mocha's test compares so.
  Rejected: `node:wasi` (−7.2 KB gzipped): Vite 8, the Playground's default, would read it in each of rolldown's threads.
- 2026-12-28 — exception: `http2.constants` is in the start bundle again (+2.2 KB gzipped). Vite and Vitest load `http2`
  at every start (`http-proxy-3`) and read no constant, and each read is a request: Vite 7 in the Playground's terminal,
  Enter to ready, 484 → 424 ms at 50 ms a request, 20 Mbit/s. Rejected: the object as a `Proxy` that waits for its first
  use: `structuredClone` and `postMessage` refuse one. With it `dns.getDefaultResultOrder` and its setter (+0.1 KB): Vite 8
  asks the order at each `listen`.
- 2026-12-27 — a file's URL beside the bundle is built as the bundle loads (`atLoad`): a program that stubs `URL`
  (`{ createObjectURL }`, usual in tests) failed the first compression, copy or comparison.
- 2026-12-28 — `watch-mode.js` (10 KB, 3.7 KB gzipped; ADR-0734), read by `node --watch` and by the processes it starts.
- 2026-12-28 — "once per HTTP cache" held only under `immutable`: the Playground's workers asked for fixed names, which a
  host revalidates, so every start of Vite made a request for each file it opens. Its build names them by content now
  (`workbench-workers-plugin.ts`), in the chunk that asks too. The published packages keep fixed names (`__RIFTY_ASSETS_URL`
  is a directory of them): a host serves a release's directory `immutable` under the release's own path.
- 2026-12-28 — into `node-members.js` (64 KB, 18 KB gzipped): `util.parseArgs` and the histograms of `perf_hooks`, whole, from the
  timeline's set (−5.0 KB gzipped of the start set). One instance a process as before: over its `argv`, over its timers. Cost: a frame
  of the stand-in in the stack of an error they throw, `require('cluster')` and each Vitest worker (`process.binding('natives')`) read 6 KB more, and the first `parseArgs` of a program takes
  3–4 ms, 5–8 in a fresh browser, with and without COI (it took 0.3; localhost, five browsers each). A program may have replaced built-ins
  before its first `parseArgs`, so opening the file and `parseArgs` call none of theirs: tables are made by their first reader. A histogram calls the program's `Math` and `BigInt.asIntN`; Node's does not. The file is
  printed with esbuild's `keepNames`: a bundler that minifies it changed every function's `name`.
- 2026-12-29 — `node-options.js` (8 KB gzipped): Node's option table, its command-line parser, the list of
  `process.allowedNodeEnvironmentFlags` and `--check`, read by the first `node` line with an option, by `NODE_OPTIONS` and by a look into
  the flags. A line without options is answered in the bundle. A file of its own: Next, tsx and `-e` read it, the rest of
  `node-members.js` is nothing to them. The flags object stays: `import … from 'node:process'` (Vite, Prettier) takes its value.
  Into `node-members.js` (22 KB gzipped): the class of `FileHandle`, read by the first `fs.promises.open`; before it no value is one.
  Together −7.4 KB gzipped of the start set. The isolate guest has the class in its bundle: its `structuredClone` needs it at start.
  Rejected: the codec of `serialization: 'advanced'` (−2 KB): it takes built-ins before a program's code, and carries a Worker's
  fatal error to its parent: without the file the parent would be told another one.
- 2026-12-29 — the parser of `.env` files into `node-options.js` (9 KB gzipped): `--env-file` has read it by then.
  A client's WebSocket upgrade is a chunk net `import()`s, as its `strict.ts`: opening one is asynchronous anyway.
  Rejected: that upgrade in `node-sockets.js`, handed to net through io: net alone, which opens one today, could not.
  `spawnSync` and its two follow the work on them.
- 2026-12-29 — Node's `lib/url.js` into `node-members.js` (36 KB gzipped): `url.parse`, `format`, `resolve` and the methods of
  the class `Url`. Their callers: `request`, node-fetch 2, axios (`format` through follow-redirects), http-proxy, webpack-dev-server, each a
  request. The class stays in the bundle, without its methods: Express 4, Koa, connect and `serve-static` make a `new Url()` a request
  (`parseurl`) and parse only a path like `//x`. Chromium on localhost, median of 9: first `url.parse` 5.6 ms (0.5 before), the hundredth
  as before, 0.9 µs warm.
  What runs a child in its parent's thread (`child_process-exec.ts`) is a chunk `child_process` `import()`s: only a sandbox without the
  toolchain starts such a child. It is given what it uses: a module both import would leave the start chunk and cost more than the file.
  Messages and a disconnect sent before it is there wait. Together −7.0 KB gzipped of the start set.

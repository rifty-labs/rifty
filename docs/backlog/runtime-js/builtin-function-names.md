---
area: runtime-js
status: draft
title: "A builtin function's `name` reads as Node's"
created: 2026-11-23
why: "`path.dirname.name` is `dirname2`, `setTimeout.name` `setTimeout2`, `fs.ReadStream.name` `FileReadStream` in the isolate guest; Node prints its own names, also as `[Function: dirname]` in inspect"
sources: [docs/backlog/runtime-js/reference/guest-builtin-names-baseline.md]
code: [packages/isolate-guest/scripts, packages/runtime-js/src/builtins]
---

## Context

Names sweep 2026-11-23 (PR #425, isolate guest vs Node v24.16.0;
`runtime-js/reference/guest-builtin-names-baseline.md`): 113 of 404 builtin
module exports and globals differ — 39 bundler suffixes, the rest rifty's
implementation names where Node has its own (Node's are not always the export
name: `wrappedFn`, `bound _format`, `''`). The constructors the fatal report
prints are unit `runtime-js/guest-builtin-names`; this is the rest. Browser
hosts swept 2026-12-28 (published COI Worker): 43 bundler suffixes (`dirname2`) —
`path` isAbsolute, dirname, basename, parse, format; `url.pathToFileURL`; `process` stdout/stderr
`_destroy`, setSourceMapsEnabled; `fs` fstat, ftruncate, futimes, open, read, readFile,
realpath.native, writeFile, write; `fs/promises.open`; `os` version, uptime; `crypto` randomFill,
randomUUID, Hash#update, Hmac#digest; `diagnostics_channel.channel`; `StringDecoder#end`; `stream`
isDisturbed, isErrored, isReadable, isWritable, Readable#compose, pipeline, addAbortSignal, compose,
set/getDefaultHighWaterMark; `stream/promises` finished, pipeline; `net` BlockList and SocketAddress
getters; `http` createServer, Server#setTimeout, Agent#createConnection. Fault class `sibling-drift` (source name vs public name).

Stream prototype methods (PR #433 reviews, re-measured 2026-11-24, Node v24.16.0): Node's
`Readable/Writable/Duplex/Transform/PassThrough.prototype` methods are mostly enumerable and
anonymous (`name` `''`: `_read`, `_write`, `write`, `end`, `push`, `_transform`, …); named ones are
`Readable.prototype.destroy` (`Writable.prototype.destroy` is anonymous), `_undestroy` (`undestroy`), `setDefaultEncoding`, `compose`, `Transform._final` (`final`)
and the iterator helpers (`map`, `filter`, … — those non-enumerable). rifty's are class methods:
non-enumerable, named by their key. Identity-shared values (`Writable/Duplex.prototype._writev`
`null`, `Duplex.prototype._write === Writable.prototype._write`, `Transform.prototype._final`) match
Node in identity and enumerability; `Duplex.prototype._write.name` is `_write` (Node `''`).
Observable: `Object.keys(Writable.prototype)` → rifty `_writev`, Node
`pipe,write,cork,uncork,setDefaultEncoding,_write,_writev,end,destroy,_undestroy,_destroy`;
`Object.keys(Transform.prototype)` → rifty `_final`, Node `_final,_transform,_write,_read`; `for…in`
over a Transform instance misses the prototype `_write` (and `_transform` unless an option set it).

`node:events` (2026-11-29, ADR-0580): Node's own text printed with `keepNames`, so its functions'
`name`/`length` equal Node's on every host and on the minified production builds (parity
`events/function-names`); left here: `String(fn)` shows the bundle's print and renames
(`function once22(type2, …)` in `guest.js`) and V8 names `EventEmitterAsyncResource2` in
"Class constructor … cannot be invoked without 'new'" (`bundle-public-names.test.ts` pins it).

Minified builds (playground production, a consumer's minifier) rename on top of this, frames
included: `runtime-js/minified-builds-rename-guest-visible-names`.

Classes of objects a program is given (2026-12-28, COI Workbench, source Workers): a client's response is
`IncomingMessageFromFetch` (Node `IncomingMessage`), its socket `ClientSocket` over `HttpSocketStream`
(Node `Socket`), `process.stdout` `WriteStream` and `process.stdin` `Duplex` (Node `Socket` on a pipe),
a `net.Server`'s connection that brings an HTTP request `HttpFramedSocket` (Node `Socket`). Read off the
source, not run: an upgraded one `WebSocketUpgradeSocket` (Node `Socket`). `zlib.ZstdCompress.name` and
`ZstdDecompress.name` are `''`.

Owner: runtime-js with isolate-guest (bundle). Trigger: a package or agent
reading a builtin's `name` (feature detection, logging), or the
`guest-builtin-names` unit's by-construction check landing.

`process.constructor` (PR #482 review round 2, nit 8): its `name` is Node's `process` since unit E
(`events/emitter-constructor-names`), but `String(process.constructor)` is the class source
`function process() { return this; …` (Node
`function process() { [native code] }`) on every host — declared here with the other `String(fn)`
rows of rifty-implemented builtins.

`crypto.getHashes` (2026-12-20, Node v24.16.0): Node's is a `cachedResult` arrow — `name` `''`, no own
`prototype`, `new` a `TypeError`, a new array per call. rifty's is an `export function` declaration in
`crypto.ts` (source name `getHashes`, bundles may rename; own `prototype`; `new` returns the list).
`getCurves` (parity `crypto/node-names-link`) and `getCiphers` (`crypto/ciphers`) have Node's shape: an
arrow returned by a helper, no inferred name — the same fix closes this one, with a row there.

## Challenge

challenge: 2026-11-23 — finding capture; no premise critic (README §Challenge)

Leftover references (PR #482, 2026-11-30): four product comments name the deleted item
`runtime-js/events-static-surface` — `packages/io/src/event-emitter.ts:3`,
`packages/runtime-js/src/builtins/events.ts:3`, the header of
`packages/io/src/events/generated/node-events.js` and its constant in
`tools/publishing/generate-node-events.mjs:21`. Repoint to ADR-0580 in the next change that touches those files.

2026-12-01 (unit 8c-i, PR #516): the isolate's stream core reads as Node's text (`String(fn)` 228 of 229), inserted
into `guest.js` verbatim. The same insertion could give `node:events` Node's `String(fn)` there (today `async function
once2(…)`): a candidate, checked only for the stream core.

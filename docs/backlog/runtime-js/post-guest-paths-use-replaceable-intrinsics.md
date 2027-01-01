---
area: runtime-js
status: draft
title: Runtime lifecycle work after guest code uses guest-replaceable intrinsics
created: 2026-11-18
why: The drain, keepalive and exit paths call `Map.prototype.get`, `Function.prototype.bind`, `Promise.prototype.constructor` and `process.emit` through the live globals, so guest code can change or hang its own run's outcome.
sources: [docs/public/compat/isolate-host.md]
code: [packages/vfs/src/opfs-drain-scheduler.ts, packages/io/src/builtin-registry.ts, packages/io/src/event-emitter.ts, packages/runtime-js/src/builtins/fs.ts, packages/vfs/src/path.ts, packages/vfs/src/links.ts, packages/runtime-js/src/module-loader/resolver.ts, packages/runtime-js/src/module-loader/resolved-module-read.ts, packages/runtime-js/src/ipc/worker-realm-compat.ts, packages/runtime-js/src/builtins/fs-path.ts, packages/runtime-js/src/builtins/os.ts, packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts, packages/runtime-js/src/builtins/process-lifecycle-events.ts, packages/vfs/src/mirror/client.ts]
---

## Context

**Warm CommonJS require** (PR #869, reproduced on base `cbd0b7bcc`).
With `dep.cjs` containing `module.exports = 42;`, run `node main.cjs`:

```js
const first = require('./dep.cjs');
const iterator = Array.prototype[Symbol.iterator];
let second;
try {
  Array.prototype[Symbol.iterator] = () => { throw Error('guest iterator'); };
  second = require('./dep.cjs');
} finally {
  Array.prototype[Symbol.iterator] = iterator;
}
console.log(first, second);
```

Node v24.16.0 prints `42 42`. Rifty's parity runner (same code, `patchesSharedRealm: true`,
`dep.cjs` in `setup.files`) throws `Error: guest iterator` on the second require.
Before the cache lookup, the caller stat reaches `MemoryFsSync.statSyncOrNull` →
`normalizeAbsolute` → `packages/vfs/src/path.ts:19` (`normalizePath` iterates the split path).

**Module resolution** (PR #1755, 2026-12-27): `require` and `import` call the live `String.prototype.startsWith` on the
request (`module-loader/resolver.ts` `resolveFile`, `isRelativeSpecifier`) and the live `endsWith`/`includes` on every path
looked up (`packages/vfs/src/links.ts` `physical`): a guest's replacement runs before the file is read and can move
another onto it. The `package.json` lookup and the resolver's caches call none.

COI (#825, Chromium 148): a guest wrapper of `Atomics.wait` installed in `'exit'` can broadcast from `awaitWorkerTermination` on natural exit of a direct guest leaf, as on explicit exit before #825.

Read sites behind the stream core's bindings (PR #471 review round 2, S3; 2026-11-29, Node v24.16.0,
in-process, the stream-core differential's `p1`; each row a guest replacement after load,
then a pipeline, `Readable.map/reduce`, an `fs.ReadStream` and `finished`; live Node and the core on
Node's bindings complete every one; pinned in `tests/integration/node-streams-differential.test.ts`):
(`node:events` is Node's own text since PR #482: its live reads are Node's, in every column)
- `Array.prototype.push`: `process.nextTick` (`process.ts`); `Array.prototype[Symbol.iterator]`:
  `fs.ts` `open`/`read`, `vfs` `normalizePath`/`MemoryBackend.resolveStrict`,
  `process-lifecycle-events.ts` `runNodeCallback` (marking replacements);
- `Function.prototype.call`: the hosts' `Promise.prototype.then` patch (`process.ts`
  `patchPromiseForNextTick`, `origThen.call`);
- `TextEncoder.prototype.encode`: io `Buffer.from(string)` (`buffer-codec.ts` `encode`), from the
  core's `Writable.write` string path (the isolate's stdio no longer reaches it: PR #632); `%TypedArray%.prototype.set`: still differs after `Buffer.from` captured
  it (PR t3/buffer-legacy-ctor-slice-view; `Buffer.concat` captured too: still differs), site not located;
- `Map.prototype.get`: `timers.ts` `runImmediateTurn` (`immediates.get`), an uncaught throw in an
  immediate: exit 1, the row lost;
- `Map.prototype.delete`: the same turn (`immediates.delete`), exit 1, the row lost; also
  `clearImmediate`. `Set.prototype.delete` is equal (fs's in-flight set captures it). Both measured
  2026-12-01 on main `8a80fcb67`; before #486 the in-process run of either ended with exit 7;
- `Math.min`: the vfs range read (`vfs/src/fs-sync.ts` `sliceReadRange`).
Equal to Node there: `Set.prototype.has`, `Math.max`, `%TypedArray%.prototype.slice/fill/subarray`
(Buffer's own `subarray` since PR t3/buffer-legacy-ctor-slice-view),
`JSON.stringify`, `Array.isArray`, `ArrayBuffer.isView`, `Symbol.for`,
`String.prototype.toLowerCase/indexOf/charCodeAt`, `RegExp.prototype.exec`, `Object.assign/entries`.

A public static (2026-12-06, another run: isolate `runCode` vs live `node -e` v24.16.0, PR
t3/buffer-legacy-ctor-slice-view): `Buffer.from = () => 'x'; console.log('lost'); Buffer.from = saved`
→ Node prints `lost` to a pipe or TTY (to a file `x`: its fs stream reads the public `Buffer.from`
too); the guest's piped stdout drops the line silently — `process-stdio-writer.ts` builds the chunk
with the public `Buffer.from`. Found by parity `buffer/legacy-constructor` (its `patched` row prints
after the restore); browser hosts not measured.

PR #632 (2026-12-07, isolate `runCode` vs live `node -e` v24.16.0). Closed: the isolate's stdout/stderr **sink** —
from the core's `_write`/`_writev` to the host — runs only code `tools/checks/primordials-only.mjs` checks
(`isolate-guest/src/guest/stdio-streams.ts` and every file it imports, derived: `primordials-only.test.ts`). Node's
native encodings (utf8, latin1/binary, ascii, ucs2/utf16le, exact spellings, and Buffer chunks) are encoded there
(`text-codec.ts`); the others through the live `Buffer.from`, as Node's `handleWriteReq` (a replaced `Buffer.from` sticks
Node's stdout too: corpus `stdio-sink-replaced Buffer.from, a hex write`). Samples, each a corpus row
(`isolate-host/tests/corpus.ts` `stdio-sink-*`), equal to Node: a replaced `Buffer.from`, `Buffer.concat`,
`TextEncoder.prototype.encode`, `Uint8Array`, `%TypedArray%.prototype.set`, `String.prototype.charCodeAt`,
`Array.prototype.map`, the array iterator, `Object.assign`, `WeakMap.prototype.get`/`set`; a redefined
`%TypedArray%.prototype.length`, `Uint8Array[Symbol.species]`, `Uint8Array.prototype.constructor`,
`ArrayBuffer[Symbol.species]` — then `write` (string in each native encoding, Buffer), a corked `writev`, stderr,
`console.*` with plain arguments (before: a throwing `Buffer.from` left the core's `writing` set and lost all later
output, exit 0). `console.ts`'s own maps and argument pass read captures too. Left, off the sink:
- `console.*`'s format/inspect (rifty's `util`: `String.prototype.slice/indexOf`, … read live; on `main` too);
- `console.table` (PR #995 port of Node's `table`): a missing cell reads `cells[r] ?? ''`, so an
  `Array.prototype[n]` getter fills it (Node's `cli_table` checks own properties: blank); its
  `properties` check is `ArrayIsArray` alone, so a Proxy whose `length` trap throws passes (Node's
  `validateArray` reads `length` and throws);
- io's `Buffer` codec wherever it runs: a write in a spelling `handleWriteReq` does not take natively (`'hex'`,
  `'base64'`, `'UTF-8'`, `'UTF8'`, …) under a replaced `String.prototype.charCodeAt` (`'UTF-8'`: `TextEncoder.prototype.encode`)
  loses the line and all later output, Node prints (corpus ceiling `stdio-sink-replaced String.prototype.charCodeAt, a hex
  write`); a corked `writev` of hex/base64 goes through the live `Buffer.from` where Node's writev encodes natively (its
  native encodings in any case are the sink's: corpus `stdio-sink-replaced Buffer.from, a corked UTF8 and LATIN1`), and
  so spends the Buffer pool, which Node's write does not (later `byteOffset`s differ; PR buffer-pool-as-node);
  `fs.writeSync(1, string)` and the browser hosts' stdio writer (`process-stdio-writer.ts` `encodeChunk`) read io's
  codec (`unpooledFromString`, 2026-12-09; was the public `Buffer.from`);
- the sink's one call out of its graph a guest reaches: `writeToHost` reads the exit state's `terminal` through
  `NodeProcessExit.prototype`'s getter; redefined to throw (found via `Object.getOwnPropertySymbols(process)`) it
  silences every write, Node prints (PR #632 round 4 review; capturable at install, the slot being non-configurable);
- a `_write` that throws anyway leaves the core's state stuck — Node's own core does the same (corpus
  `stdio-core-write-throws`).

PR #486 round 5 (2026-11-30): on the isolate host the exit signal, the exit code's coercion, the pool join, the lifecycle
slot and `nextTick` read captured primordials; a fatal's status is Node's under every replacement measured
(`distribution/reference/isolate-host-exit-differential.md`, `poison:*`). Left: the fatal report's text (a replaced
`Array.prototype.push` / iterator, `Object.defineProperty`, `Function.prototype.call`, `Set` iterator names its own throw),
the emitter (`exit()` under a replaced
`Map` / `WeakMap` method: Node's since PR #632, `console`'s own maps; its pins dropped).

Sandbox (ADR-0568): a member of the lifecycle class, compat ⚠️ (row "A run's lifecycle and exit status", measured in `reference/isolate-host-sandbox-lifecycle-class.md`). Owner: runtime-js. Trigger: primordials for the runtime's post-guest paths, or a guest found breaking its own status this way.

Sandbox capture path (PR #424 cross-review round 2): closed by ADR-0626 — end-state capture (plain and template-layered) now runs solely through load-time primordials over private VFS closure state (`tools/checks/primordials-only.mjs`) with error sealing across `isolated-vm`. Post-guest runtime lifecycle paths *before* capture remain in this item.

Measured in the isolate host (ADR-0557) @ 2cbb37c50, each against `node -e`:
`Map.prototype.get = () => { throw new Error('boom') }; console.log(1)` → the
run never drains (`termination: 'timeout'`), Node exits 0;
`Function.prototype.bind` poisoned → exit 1, Node 0;
`Object.defineProperty(Promise.prototype, 'constructor', { get() { throw … } }); console.log(1)`
→ exit 1, Node 0; `process.emit` throwing → exit 1, Node 7. Also measured @ b9ff5be73:
`Number.isInteger = () => false`, `Reflect.get = () => undefined` and
`Object.assign = () => { throw … }` each turn a clean run into exit 1 (Node 0),
and a `Reflect.get` that forges the lifecycle slot makes a throwing run exit 0.
@ 1d3fc3c43: `Promise.prototype.constructor = 0; Promise.prototype.then = (f) => f(); setTimeout(() => process.exit(2), 20)`
→ exit 1 (`TypeError: The .constructor property is not an object`), Node 2;
`Reflect.get = () => undefined; console.log(1)` → exit 1 with the runtime's
`Error: process.exit(0)` stack in stderr, Node 0 with empty stderr.
@ 937595c70 (v24.16.0): `Map.prototype.get = () => { throw new Error('boom') }; console.log(1)`
→ exit 1, `Error: boom … at process.emit (rifty-isolate-guest.js:…)`, Node 0
(the `undefined`-returning variant hung in the host's own timer table, since
captured); `Function.prototype.bind = function () { throw new Error('b') }; console.log(1)`
→ exit 1 at `keepaliveState`, Node 0 (fixed by PR #485, the state made at load: with
`process.stdout.write`, `1`/exit 0 and a timer's `2`/exit 0 as Node — corpus rows
`bind-thrower-then-log`, `bind-thrower-then-timer`; through `console.log` Node prints nothing,
its console dropping the line with `bind` replaced, while rifty's prints `1`); `setTimeout((a) => { process.stdout.write(String(a) + '\n') }, 5, 'arg'); Array.prototype[Symbol.iterator] = function* () {}`
→ printed `undefined`, Node `arg`. PR #830: timer dispatch uses captured `Reflect.apply` and prints `arg`.
The array iterator no longer stalls the drain. `poison:crashInTimer/arrayIterator [file]` matches Node;
so do `crashTimer`, `crashTimerZero` and `rejection` in `[file]` since PR #1718 (a file's export names are read before it runs).
Since #1820 (a CommonJS main starts without that reading) `[file]` is Node's for `Function.prototype.call` in `crash`, `crashZero`
and for `Object.defineProperty` and the `Set` iterator in `crashTimer`, `crashTimerZero`, `rejection`.
`poison:crashInTimer/arrayIterator` and `poison:rejection/arrayIterator` in `-e` exit 1 with `Error: ai` (Node `Error: boom`). The isolate host's own tail keeps only the captures that hold
measured cases (ADR-0557 §6); these are the runtime's paths,
shared with the browser realms. Parts of
runtime-js already capture primordials (`reflectApplyPrimordial` in
`module-loader`, `process.ts`); the lifecycle modules do not. A guest hanging
its own run is bounded by the deadline (I4); what is not accepted is a wrong
status where Node has a right one (manager decision 2026-11-18, ADR-0557 §Not the user's words: an open,
declared fidelity class until this lands).

Same class, every host (2026-11-24, PR #436 external review; `runCode`,
Node v24.16.0): `os.availableParallelism()`/`os.cpus()` read the live
`navigator.hardwareConcurrency` (`builtins/os.ts`), which guest code can
replace (`globalThis.navigator`, or a getter redefined on
`Navigator.prototype`). A throwing getter makes `os.availableParallelism()`
throw; a `-1` getter gives `-1` and `os.cpus().length` 0 (Node `12 12`, its
`os` reads the binding); `5e6` ends the run `termination: 'memory'`. On the
browser hosts the same read hits the browser's `WorkerNavigator`.

fs async calls (PR #494 review round 3, 2026-11-30, program
`fs/no-signal-altered-globals-program.ts`; also on main `0e6fe48a7`, Node `ok`): `fs.stat(path, cb)`
throws under a replaced `Array.prototype[Symbol.iterator]` (`optional()`'s destructuring), `fs.stat` and
`fs.promises.stat` fail under a replaced `Math.ceil`, every isolate call throws under a replaced
`Function.prototype.call` (the runtime's `Promise.prototype.then`). COI Workbench: with `Math.max`
replaced by a throwing function until an fs call completes, the sync-RPC ring stops (`SabRing: cannot
writeRequest while a previous request is being handled`) and the run exits 1; seen on PR #494, whose diff
with main over `kernel`, `workbench` and `runtime-js/src/ipc` is empty (not run on main).

`nextTick` (read from `packages/isolate-host/tests/abort-event-target.test.ts`, `INTRINSICS_DECLARED`,
2026-11-30; isolate, not rerun here): the runtime's `nextTick` pushes to a live array, so with
`Array.prototype.push` replaced by a throwing function an object listener's promise (Node's `addCatch`)
reaches it — parity case `abort-intrinsics.cjs`, rows `EventTarget add/dispatch/remove` (`throw Error:
poisoned push`) and `log`; Node is unaffected. Also behind those two rows: the first class above
(`Promise.prototype.then` over a live `Function.prototype.call`).

Decode path (PR #462 review n3, 2026-11-26): `string_decoder` captures its own intrinsics
(PR #462: view getters, `Reflect.apply`, the encoding table, `toLowerCase` in `normalizeEncoding`),
but the strings come from `@riftydev/io`'s codec through live ones (on `main` too): a guest's
`TextDecoder.prototype.decode = …` changes every utf8 decode (`Buffer#toString`, `string_decoder`,
`setEncoding`); utf16le/latin1/ascii/base64 build with `String.fromCharCode.apply`, `Math.min`,
`new Array`; hex with `Number.prototype.toString`/`padStart`; base64 with `String.prototype.replace`.
In the COI Workbench the realm's `TextDecoder.prototype.decode` is rifty's shared-memory wrapper
(`ipc/worker-realm-compat.ts`) calling `orig.call`: with `Function.prototype.call` replaced, the
utf8 rows of parity `string_decoder/encodings-split` «patched Function.prototype.call» print `P`
there (in-process, SDK, isolate = Node). `ERR_INVALID_ARG_TYPE` (`internal/node-received.ts`) builds
with `Object.assign`, `Object.is`, `JSON.stringify`.

That wrapper is a defect of its own: rifty's code in the guest's realm, on the way of every module's text, calls a live
`Function.prototype.call` (2026-12-31, PR #2032: a guest's `call` that edits a returned string changed an imported module's
export from `x` to `y`, the wrapper installed before the loader or after; through the loader in Node, not in a browser).

Module text (2026-12-31, main `144322d75d`, Node v24.16.0, found in PR #2032). The loader decodes every module file with
the live `TextDecoder.prototype.decode` (`module-loader/resolved-module-read.ts` `moduleTexts`). Node asks it for
what `import` loads (equal: parity `modules/esm-own-text-decoder`; a CommonJS file too) and not for what `require` loads.
As a `child-worker` parity case, `main.cjs` with `c.cjs`, `i.cjs` = `const a = 1;\nmodule.exports = { x: a };\n` and
`r.mjs` = `const a = 1;\nexport { a as x };\n`:

```js
const { decode } = TextDecoder.prototype;
TextDecoder.prototype.decode = function (...args) {
  return decode.apply(this, args).replace('a as x', 'a as y').replace('{ x: a }', '{ y: a }');
};
const names = (m) => Object.keys(m).filter((k) => k !== '__esModule').join();
console.log('require .cjs', names(require('./c.cjs'))); // Node x, rifty y
console.log('require .mjs', names(require('./r.mjs'))); // Node x, rifty y
import('./i.cjs').then((m) => console.log('import .cjs', names(m.default))); // both y
```

Host-async hold (PR #485 review round 1, finding 5; measured 2026-11-29, Linux x64, `runCode` of
`fb9823ebd`, Node v24.16.0): `hold()` ran SpeciesConstructor through the guest's
`Promise[Symbol.species]` — a getter throwing at its first read gave stdout empty, exit 0 (Node
`settled`), a non-Promise species made `WebAssembly.compile` return a non-Promise. Fixed in the
same PR (round 2: an own `constructor: undefined` on the internal native promise; accounting row
`species 0 1 true true`, browser case `webassembly-species-untouched`). What remains is this item's
class: a throwing or non-Promise species exits 1 where Node exits 0 even with no WebAssembly
(`console.log('x')`, a timer) — the runtime's other `then` paths.

Keepalive slot (PR #485 review round 4, K1(b); measured by the review on `a8199d0fc`, Linux x64,
Node v24.16.0): the slot `Symbol.for('rifty.runtime-js.event-loop-keepalive.v1')` is
non-configurable and exists from load (PR #485), but the object in it is ordinary.
`Object.defineProperty(globalThis[Symbol.for('rifty.runtime-js.event-loop-keepalive.v1')], 'refCount', { get() { return 0; }, set() {} })`
then `WebAssembly.compile(moduleBytes({ functions: 4000, adds: 1000 })).then(log)` or
`setTimeout(log, 50)` → exit 0, nothing printed (Node prints); a coercible object in `refCount`
runs its `Symbol.toPrimitive`. Same for timers on `main`; reachable in sandbox `exec` before PR #485,
in `runCode` since its slot-at-load. Design option, not decided: the slot holds a frozen API whose
closures share a private counter, so the shared state is unreachable from guest code. Also PR #485:
a guest rebinding `globalThis` around a call redirected `ref()` (fixed there: realm captured at load).

Species on the browser hosts' held copies (PR #485 review round 4, K4/K5; Chromium measured by the
review, Node here): a `Promise[Symbol.species]` getter that throws is swallowed by
`Blob#text`/`bytes` (`hold`'s `catch`: the call returns normally, no ref) where Node throws it
synchronously (`blob.text threw species getter`); `subtle.digest` reads `Promise.prototype.constructor`
twice in Node, 0 times with PR #485, once on `main`.

The `globalThis` binding itself (PR #485 review round 5, N2; not fixed): `delete globalThis.globalThis`,
or a throwing `globalThis` getter, then any work → exit 1 `ReferenceError: globalThis is not defined`,
Node exit 0 (`delete globalThis.globalThis; setTimeout(() => process.stdout.write('t\n'), 1)`: `t`
then the error, measured on PR #485's head; `main` the same per the review) — runtime paths still read
the binding (the keepalive's own reads go through the realm captured at load since PR #485).

Store transport on the browser hosts (PR #469, measured 2026-11-26 with
`tools/node-parity-runner/cases/fs/write-view-bytes-patched-intrinsics.case.ts` as a `node <file>`
program; in-process and isolate equal Node): COI Workbench — a guest that patched
`%TypedArray%.prototype.subarray` or `byteLength`, or replaced global `Uint8Array`/`DataView`/`ArrayBuffer`,
makes the next write fail inside the sync-rpc transport (`sync-rpc call 'fs.writeChunk' failed:
decodeReply: unknown frame discriminator 0x5`, `offset is out of bounds`, `guest Uint8Array called`);
no-COI SDK — the run passes but OPFS write-through fails afterwards (`SandboxPersistenceError: OPFS
persistence failed (7 unhealed): … guest Uint8Array called; … guest DataView called`). Node writes the
bytes. Compat: `fs.md` row on write data.

Modules Node's stream core binds to (PR #471, stream core 8a differential, 2026-11-26; the core
and its bindings capture theirs at load and equal Node on the other rows): a guest replaces an
intrinsic after load, then runs a pipeline, `Readable.map/reduce`, an `fs.ReadStream` and
`finished` (`tests/integration/node-streams-differential/programs/p1-intrinsics-replaced.cjs`,
in-process vs the same core on Node's bindings, Node v24.16.0):
- `Array.prototype.slice` throwing: `fs.open` cuts its callback off the arguments with a live
  `slice` (`builtins/fs.ts` `open`), so `fs.ReadStream` cannot open; Node reads the file.
- `Promise.prototype.then` throwing: equal since `fs` delivers its callbacks by the captured `then`
  (`builtins/fs-callback.ts` `deliver`; `opendir`, `exists` and `Dir.read` still by the live one).
  `globalThis.Promise` replaced is equal since PR #468 (the I/O turn captures `Promise`).
- fs's I/O turn (PR #468): equal since PR #486 (its in-flight set's realm slot is made with Node's
  `ObjectDefineProperty`; measured 2026-12-01 on main `8a80fcb67`: `Object` statics throwing, Node's
  row). `Function.prototype.bind` throwing: the keepalive's first creation (below, PR #472).
- `String.prototype.slice/includes/startsWith/endsWith/split` throwing: the vfs path layer
  (`vfs/src/path.ts` `normalizePath`/`isAbsolute`, `builtins/fs-path.ts` `pathToString`/`resolvePath`)
  reads them live, so `fs.createReadStream` throws where Node reads; `Number.isInteger` likewise in
  `fs.ts` `parseOpenFlags`.
- io's builtin registry reads no live intrinsic since PR #482 (`check:primordials-only`);
  `Map.prototype.set` throwing: `timers.ts` `setImmediate` reads it live (fs's I/O turn's first
  call rejects, `threw replaced set called`); Node completes.

Global `Promise` (2026-11-29, `runtime-js/next-tick-order-as-node` probes, main `41e7d5af3`):
`const P = Promise; globalThis.Promise = function Fake() { throw new Error('fake') }; process.nextTick(…); P.resolve().then(…); (async () => { await null; … })()`
as `node main.cjs` — Node prints `t,p,a`, exit 0; isolate (`runCode`, `exec`) = Node; COI Workbench
exit 1 after main, `TypeError: Promise.resolve is not a function` at
`packages/workbench/src/workers/node-program-lifecycle.ts:57` (`nextWake`); no-COI SDK first run
exit `null`, `node: Promise.race is not a function`, every later command in that sandbox `null`
(its shared realm: `distribution/no-coi-node-process-realm`); in-process `node -e` (parity runner's
kernel Worker, the browser hosts' lifecycle module) exit 1, stdout empty, `TypeError: Promise.resolve
is not a function` at `node-program-lifecycle.ts:109` (main `b8008af5d`).

fs's I/O turn (PR #472, 2026-11-29; found by PR #471's differential row `p1` `bind`): a guest's
throwing `Function.prototype.bind` around `fs.readFile(…, cb)` reaches `setImmediate`'s keepalive,
whose state was made lazily on the first `ref()` (`event-loop-keepalive.ts` `keepaliveState`,
`globalThis.setTimeout.bind`): the callback got the guest's error; Node reads the file (`cb abc`).
Fixed by PR #485 (the state is made at load): `cb abc` as Node. Rows: `tools/node-parity-runner/cases/fs/io-turn-replaced-bind-program.ts` (in-process
`io-turn-replaced-bind.test.ts`, isolate `fs-io-turn.test.ts`). The exit-time `ReferenceError` the
same row gave (`ioTurn` registering its end step before its turn existed) was a separate bug, fixed
there: exit 0 as Node.

**The keepalive state is created lazily from live globals** (`event-loop-keepalive.ts`
`keepaliveState()`, first `ref()` or drain; PR #482 review rounds 1–2, 2026-11-29). On its first call
it runs the live `Object.defineProperty(globalThis, KEEPALIVE_STATE, { value, … })` — a descriptor
that inherits `Object.prototype` — and captures `hostSetTimeout = globalThis.setTimeout.bind(…)`
from the live global (the `Function.prototype.bind` row above is the same site). Isolate `runCode`
(`packages/isolate-host/dist`, `guest.js` at `f0d97ba8b`) vs `node -e` v24.16.0, a guest's
`Object.defineProperty(Object.prototype, 'get', { value() {}, writable: true, configurable: true })`
with no earlier timer:
- `setTimeout(…)` under the pollution throws into the guest (`TypeError: Invalid property
  descriptor. Cannot both specify accessors and a value or writable attribute`); Node schedules it;
- so a timer scheduled while polluted prints nothing (Node `timer`);
- a synchronous program that leaves the pollution in place at its end: exit 1, that `TypeError` as
  the fatal report (Node exit 0) — the drain makes the state then; an `await`/`.then` callback that
  removes the pollution is too late (exit 1), a `Promise.resolve().then` scheduled and the
  pollution removed synchronously is fine (exit 0);
- a `setTimeout` made after the state exists is unaffected (equal to Node);
- `hostSetTimeout` is whatever `globalThis.setTimeout` is at first use: a guest wrapper installed
  around the first `setTimeout` is called 3 times (Node 1) — the drain polls through it.
The same capture order is #502's finding (draft `runtime-js/drain-tick-on-guest-visible-timer`, open
branch `t3/parity-drain-cap-reds`): the drain tick polls through rifty's own ref-counted
`setTimeout` when the state is first made after `installTimerGlobals()`. One kill condition for all
three: the state made at realm install from captured intrinsics (a null-prototype descriptor, the
host timer captured before guest code). Probes: `node-events-rows/object-prototype-polluted.cjs`
keeps its polluted window synchronous because of it.
2026-11-29 (PR #487 review round 3, N2): the same class for a guest's frozen
`Error.prototype`: an error class that assigns `this.name = …` throws `Cannot
assign to read only property 'name'` instead of being built. Fixed for
`@riftydev/io` `NotImplementedError`; the guest-realm sites still assigning
(code read): runtime-js `internal/abort-error.ts`,
`builtins/fs-stats.ts`, `builtins/diagnostics_channel.ts`,
vfs `errors.ts` (`VfsError`, its `NotImplementedError`), runtime-wasi
`syscalls/shared.ts` (`WasiExit`), kernel `ipc/sab-ring.ts`, `ipc/sync-rpc.ts`.

**Descriptor literals with a prototype** (PR #940 review rounds 2–3, 2026-12-19, Node v24.16.0; the
keepalive row above is the same class). A descriptor or options literal built after guest code
inherits the guest's `Object.prototype`: an own `value` beside an inherited `get`/`set` (or the
reverse) makes `defineProperty` throw `TypeError: Invalid property descriptor`, an inherited
`writable`/`enumerable`/`configurable` changes the attributes. Node's lib conventionally passes
`{ __proto__: null, … }`, not everywhere: streams' `makeBitMapDescriptor` does not, so `node -e` with
`Object.prototype.value` set fails in Node itself at `internal/streams/readable` (a file run with
streams not yet loaded does not). Three sites, each reproduced against live Node (file runs) and
fixed in #940 with a null prototype (io `absent-builtins.test.ts`):
- io `absent-builtins.ts` outer accessor, made at a guest's first `require`: `Object.prototype.value`
  set (tested; `.writable` the same by reading) → the `require` of any absent module threw
  `TypeError` (Node loads the module);
- the same file, an heir's write (`Object.create(https).request = 1`): `Object.prototype.get` set →
  `TypeError` (Node defines the heir's property);
- io `errors.ts` `NotImplementedError`'s `name`: `Object.prototype.get` or `.set` set → every throw
  of io's `NotImplementedError` became that `TypeError`, its `feature` and hint lost (vfs's own class
  assigns `name`, unaffected by this pollution).

Candidates (rough, multi-line; load-time sites are safe and included):
`rg -U --pcre2 -g '!*.test.ts' -g '!**/generated/**' 'define(?:Own)?Propert(?:y|ies)\w*\s*\([^;]*?,\s*\{(?![^}]*__proto__)' packages/io/src packages/runtime-js/src packages/isolate-guest/src`
→ 180 matches in 84 files at `4c6de1d47` (22 already `__proto__: null`); largest clusters (72) in `module-loader/esm-*`,
`builtins/process*.ts`, `vm/membrane.ts`, `fs-members.ts`, isolate `entry.ts`/`web-shim.ts`.
Design option, not decided (class-kill rather than another point fix: the class came back on a new
path in #940's third round): a static check beside `check:primordials-only` that, over guest-reachable
io/runtime-js/isolate-guest source, refuses a descriptor object literal without `__proto__: null`:
the third argument of `defineProperty`/`Reflect.defineProperty`, each value of the property map of
`defineProperties`/`Object.create` (the map's own prototype does not matter), with an allowlist for
load-time captures. Open: what "guest-reachable" is
for a lint (a file list, as `primordials-only`, or every prod file), and whether a sweep of the
existing sites rides the check's PR.

**Module format classification and the import path** (PR #971, 2026-12-20, Node v24.16.0; rifty
`createModuleLoader`). #971's own new reads take captured primordials (`hasEsmJob`,
`refusedRequire`, `nodeExtname`, `refuseImportFormat`; isolate row `import of loaded CommonJS and
JSON after guest code deletes WeakMap.prototype.has / .get`). Still live, all on main `7e50610dc`:
- re-import of a loaded ES module with `WeakMap.prototype.get` deleted: `esmJobs.get is not a
  function` (`esm-job-state.ts` `currentJob`); Node re-imports (`true`). Main the same;
- `ModuleRegistry.get`/`set` (a `Map` behind every import and require),
  and `vfs/src/path.ts` / `layered-fs-sync.ts` string methods: with `String.prototype.slice` deleted
  every import fails `p.slice is not a function` on main and head;
- `resolved-module-read.ts` `kept.charCodeAt`, `text.replace` (BOM, shebang) at every read.
Node itself is not immune: with `Set.prototype.has` deleted its own `import()` of a CommonJS file
fails (`exportNames.has is not a function`).

**Shell and git evaluate at a first `sh`** (PR #1001 review r1, 2026-12-22, code read): the Node Worker no longer loads `Shell`, its commands, `packages/git` and isomorphic-git's deps (`get-intrinsic`, `call-bind`, `buffer@6`) at start, only when the guest first runs `sh` (`exec`, `execSync`, a `.sh` file); a guest that replaced intrinsics before that hands them to those modules' load-time captures. Declared, no fix.

**sha512/sha384 wasm core** (PR #1005, 2026-12-22, Node v24.16.0; isolate `runCode`):
`crypto-sha512.ts` captures `globalThis.WebAssembly` at load and reads `.Module`/`.Instance`/
`Memory#buffer` at a realm's first block: `WebAssembly.Module = function () { throw Error('x') }`,
then `createHash('sha512').update(200 B)` throws `x`, Node the digest. Main read no wasm.

**VFS metadata mirror** (ADR-0628, PR speed-vfs-mirror-meta): a COI guest that replaces `Worker.prototype.postMessage`
before spawning reads the spawn spec, the mirror's `SharedArrayBuffer` included (as `syncRing`), and can write fake
metadata its project's other Workers read; mutations stay owner-checked.
Since PR npm-image-bytes-from-mirror (2026-12-29) the same buffer holds the bytes of npm's own files: such a program could
change the npm code its project's other Workers run, not only their stat results. Same project, same user; the owner's image
is untouched and the next `cover` rebuilds from it. A program that replaces no intrinsic does not reach that buffer
(`tests/browser-unit/npm-image-mirror.spec.ts`: globals, builtins, messages, `workerData`, child handles, errors, read results).
In-realm, without a spawn: a guest that replaces `Atomics.load` or `Atomics.add` receives the mirror client's view over that buffer on
its next metadata read, a replaced `Int32Array` the buffer itself once it has grown (`vfs/src/mirror/client.ts`
`#section`), a replaced `Uint8Array` or its `set` the same on a file read (`#bytes`); same reach.
Its own answers (covered root: the npm image): the reader runs in the guest realm at call time — `Atomics.load`, `Atomics.add`,
`new Int32Array`/`Uint16Array`, `String.prototype.split`, `Array.prototype.push` read live, so a replacement changes or
throws that guest's `stat`/`readdir`/`exists` there; every other `fs` call through the view runs
`Function.prototype.apply` live (replaced: its writes throw). Node reads none; the owner's answers are unaffected.
Polluted `Object.prototype`: with `Object.prototype.found` set, the reader takes a miss under the covered root for a hit
(`client.ts` tests `'found' in` its walk result): `existsSync('<root>/missing')` `true`, the owner's and Node's `false`.

**The replica's drain** (PR #1827 delta review, 2026-12-29, Node, the real store over native-handle stand-ins):
the store of the no-COI owner shares the program's realm. The globals a dead program's scheduler could hold are
captured at load (ADR-0697, corrections); members are not: `Promise`'s own `all`, `race`, `allSettled`, `resolve`, and
of prototypes, e.g. `MessagePort`'s `postMessage`. Two measured (the PR's second delta review, Chromium, one run each). `Promise.prototype.then` put on the program's `setImmediate`, 50 files unsaved, `stopResident()`:
30 107 ms, `true`, none on disk (the same patch in Node with the program alive: 31 ms, 5 of 5 written). A
`MessagePort.prototype.onmessage` that does nothing (`vfs/src/turns.ts`), 3000 files: 30 145 ms, `true`; by the code the
same with the program alive. zone.js 176 ms and bluebird 242 ms, both `false`. Not closed by `await` alone:
`Promise.all`/`race`/`allSettled` and a promise returned from an async function call the live `then`. Nor by
putting the native `then` back at the death: what the batch under way and the stop registered while the program lived
is already in its dead scheduler, a restore helps only what registers later. Tried 2026-12-29, a Node probe, not
Chromium (the real store and stop over native-handle stand-ins, 50 files, one run a cell; hung = no answer in 2 s):

| `then` | stopped at once | a batch in flight at the death |
|---|---|---|
| native | 7 ms, 50 on disk | 121 ms, 50 |
| patched, its scheduler outlives the program | 12 ms, 50 | 122 ms, 50 |
| patched | hung, 0 | hung, 50 |
| patched, put back at the death | hung, 0 | hung, 50 |

Read at the call, synchronous, the program alive or dead alike, as before that PR: a
throwing `JSON.stringify`, `Map` or `Uint8Array` fails the commit at once, `flush()` reports 1 failure; a throwing
`Array.prototype.map` loses the write and `flush()` reports 0 failures (`admitBatch` settles the batch
unrecorded, `opfs-drain-scheduler.ts`).

## Challenge

challenge: 2026-11-18 — finding capture; no premise critic (README §Challenge)

Isolate guest `TextDecoder` engine (ADR-0577, 2026-11-25, PR #459 critic): @exodus/bytes, which
decodes utf-16le/be and gb18030 there (Node: C++ ICU), reads live intrinsics on every call:
`String.fromCharCode = () => 'X'` → `new TextDecoder('utf-16le').decode(Uint8Array.of(0x41, 0))`
is `'X'` (Node `'A'`); a replaced `%TypedArray%.prototype.subarray` or `length` getter changes or
empties the result; `Object.defineProperty` replaced before the first such decoder makes its
constructor throw the guest's error. Node's own `encoding.js` and the utf-8 codec run on intrinsics
captured at load.
Its label too (PR #459 review S2): it normalizes the label it is given with the live
`String.prototype.trim`/`toLowerCase`, so `String.prototype.trim = () => 'utf-16le'` then
`new TextDecoder('utf-16be').decode(Uint8Array.of(0, 0x41))` gives `'䄀'` (Node `'A'`); pinned in
`packages/isolate-host/tests/text-decoder.test.ts` («intrinsics a guest replaces»). The guest's own
single-byte path reads `%TypedArray%.from` captured at load (same test, equal to Node).

`node:events`' paths in rifty's own code (PR #482, ADR-0580): the generated text and the four files of
`pnpm check:primordials-only` (`events/bindings.ts`, `builtin-registry.ts`,
`process-bootstrap-identity.ts`, `process-public.ts`) read intrinsics captured at
load. What they call reads live; isolate `runCode` vs `node -e` v24.16.0, each replacement a throwing
one, pinned in `packages/isolate-host/tests/node-events-suite.ts` `DECLARED_ROWS` (review round 3, S2;
the class came back four rounds running, so no more point captures there):

| program | Node | rifty | main |
|---|---|---|---|
| the listener past the limit, `Array.prototype.push` replaced | warns | `on()` throws (`process.emitWarning` → `nextTick`) | throws |
| a captured rejection, `push` replaced from `emit` through the tick | `'error'` delivered | lost; `unhandledRejection` of the replacement's throw (SDK the same; Workbench: exit 1, no stdout, a fatal `guest push` from `node-program-lifecycle.ts`) | no `captureRejections` |
| the listener past the limit, `Array.prototype.includes` replaced | throws (its inspect reads it live) | warns | warns |
| `emit('error', 'str')`, `String.prototype.includes` replaced | `Unhandled error. ('str')` | `(str)`: rifty's inspect throws, Node's events falls back to the value | `Unhandled 'error' event: str` |

Isolate over Node's core (unit 8c-i, PR #516, `isolate-host/tests/stream-core.test.ts` `p1 …`, `captured`): 43 of 46 `p1` rows
equal Node run from a timer; `TextEncoder.prototype.encode`, `%TypedArray%.prototype.set` and `.subarray` differ (io's
`Buffer`), and `Buffer[Symbol.species]` (a replaced species reaches rifty's `Buffer`, Node's reads none); since PR #599
(2026-12-06) `.subarray` (Buffer's own) and the species row equal Node, pins dropped. While the main module's
promise is pending, rifty's loader also reads live intrinsics: `String.prototype.slice/indexOf/charCodeAt`,
`RegExp.prototype.exec`, `Object.create` (acorn, the CJS lexer), `Map.prototype.get/set`, `Set.prototype.add` (module registry,
static names), `Promise.prototype.then/finally` (`runNodeEntry`).

ESM job preparation (2026-12-17, #891 review). With `m.mjs` containing `export default 42;`,
`node entry.mjs` (v24.16.0) prints `42`. Shared-realm `createModuleLoader` over MemoryFsSync
at both `791a4661d` and `3f772e3bd` throws `prepared getter` in `esm-job.ts:gatherDependencies`.
`createEsmJob` leaves `prepared` inherited. Entry source:

```js
Object.defineProperty(Object.prototype, 'prepared', {
  configurable: true, get() { throw Error('prepared getter'); }
});
try { console.log((await import('./m.mjs')).default); }
finally { delete Object.prototype.prepared; }
```

Isolate, unit 9-i (2026-12-01): `p1` runs its `fs.ReadStream` there too; 14 rows differ, each loud: the three of io's `Buffer`, and rifty's
`fs` and store reading `Array.prototype.slice`, `Map.prototype.get/set/delete`, `Math.min`, `Number.isInteger`,
`String.prototype.endsWith/includes/slice/split/startsWith` live (`Map.prototype.get`/`delete`, the fd table in a callback's turn, end the run).

A child's whole-file write (`fs.writeChunk` binary, PR #1002, not measured): the request reads `JSON.stringify` (the path), `TextEncoder.prototype.encode`, `DataView.prototype.setFloat64`/`setUint32` and `%TypedArray%.prototype.set` live (was `JSON.stringify`, `String.fromCharCode`, `btoa`); relayed, the parent's decode reads `JSON.parse` too; a guest replacement after load changes or fails the child's `writeFileSync`, Node's write reads none.

2026-12-27 (review of ADR-0703, Chromium, with isolation and without; the same before it): a throwing
`globalThis.queueMicrotask` breaks `child_process.exec`. Node: works. rifty reads it off the global at the call.

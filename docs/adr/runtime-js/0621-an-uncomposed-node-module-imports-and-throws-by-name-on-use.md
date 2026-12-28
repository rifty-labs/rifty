# ADR 0621: An uncomposed Node module imports and throws by name on use

Status: Accepted
Date: 2026-12-19
Amended: 2026-12-20 — §2, §5, §6: a member that is a function in Node reads; its call and `new` throw
(user's decision, 2026-12-20: Vite reads `gzip` it never calls, `promisify(gzip)` at load);
2026-12-26 — web streams: a module and its globals, a kept global's method, a composed module's statics.

> Correction 2026-12-20 (ADR-0623): §7 no longer holds: a shipped module's missing Node names link
> and read `undefined`. The generator now writes every builtin's names (bar Node's `_`-internal ones;
> `process` from a fixed launch).

> Amended 2026-12-20 (ADR-0622, cut U1; capability `fetch` apart from net is cut plan F3, the
> manager's default, reversible): the rule holds for globals a capability installs. A realm without
> capability `fetch` gets io's `fetchAbsent` in place of runtime-js `nodeFetch`: Node's `Request`,
> `Response`, `Headers`, `FormData`, `fetch` each a §2 stand-in (shapes by §6's generator from Node's
> globals: `fetchGlobals`, `fetchGlobalsFunctions`), assigned as `nodeFetch` assigns Node's, over the
> host's own: no host value shows through, the host's attributes (Node's) stay. `typeof`, `in`,
> `name`, `length` read as Node's; a call or `new` (a static function's too, `Response.json`) and a
> read of `prototype` or a non-function static throw `NotImplementedError`: `Not implemented:
> Request.prototype (Node's fetch is not in this sandbox: add the 'fetch' capability)`. A global whose call gives a promise in Node,
> a failure as its rejection (the generator's `PROMISE_GLOBALS`: `fetch`, a plain function, so its
> shape cannot tell; flag 16), rejects by name at call and `new` and never throws, as #953's async
> function: `fetch(u).catch(fallback)` runs its fallback, a dropped one ends the program as an
> unhandled rejection (unit `absent-builtins-node.test.ts`, every global against Node's;
> `no-coi-uncomposed-module.spec.ts`).

> Amended 2026-12-23 (goal I5's async clause, user's decision 2026-12-23): where Node's call gives a
> promise, the refusal is that promise's rejection, never a throw at the call (§2 table "call", "new").
> Flag 16 is no longer globals only: the generator's `PROMISE_FUNCTIONS` (was `PROMISE_GLOBALS`) lists
> by path Node's plain functions whose call gives a promise past its argument checks, read from Node
> 24.16's docs and `lib/`: `child_process.exec` and `execFile` `[util.promisify.custom]`,
> `vm.measureMemory`, `sqlite.backup`, global `fetch` (async ones by shape, flag 8:
> `worker_threads.postMessageToThread`). None in today's groups gives its own promise for some
> arguments only (`vm.runInContext('p')` returns the script's value). Kept by hand, checked at each
> run: a function native or whose source names a promise, listed
> neither there nor in `NO_PROMISE_FUNCTIONS` (sqlite's and worker_threads' natives: constructors
> whose call throws, `moveMessagePortToContext`), fails the generator, as does a listed path it no
> longer meets; blind spot: a JS function returning a helper's promise without the word (Node's
> `fetch`) is caught only by reading. Stand-in: an async arrow's promise at call and `new` (the
> realm's, whatever a guest makes `Promise`; `fetchAbsent`'s captured `Promise.reject` gone; made
> only for those, no closure for the rest). Node's `exec`/`execFile` custom promise has `child`
> (flag 32, read from its source): the stand-in's promise has a `child` whose read throws by name.
> Known differences of that `child` (both paths): an accessor, getter only (Node: a data property
> holding the `ChildProcess`), so a spread, `JSON.stringify` or `Object.assign` from the promise
> throws by name, a write throws an unnamed `TypeError` in strict code and is dropped in sloppy;
> `Object.keys`, `'child' in p` as Node's; Node's `util.inspect` prints `[Getter]`, by default
> without running it.
> `util.promisify` (rifty's, as Node's): a custom slot is returned, so `promisify(exec)` with
> `child_process` absent rejects; the generic wrapper calls inside its promise, so a throwing stand-in
> rejects (`promisify(gzip)`), while a rejecting one's rejection goes unhandled and the wrapper never
> settles (`promisify(vm.measureMemory)`; Node: TypeError, `measureMemory`'s options check). Composed
> `child_process` on a set without the shell: rifty's `[util.promisify.custom]` of `execFile` and `exec` takes a
> launch's `NotImplementedError` (the shell's absence; also rifty's own `killSignal` gap, an unknown
> `killSignal`, which Node refuses at the call, included) as its rejection, its `child` a getter
> throwing it (Node's always set); rifty's other argument errors still throw. Rows: unit `absent-builtins-node.test.ts` (each
> listed function's promise checked on live Node), `absent-builtins.test.ts`,
> `absent-function-import.test.ts`, conformance `child_process.test.ts`; no-COI
> `no-coi-uncomposed-module.spec.ts` (`vm.measureMemory()` on the frontend-build set; there
> without the shell, `promisify(execFile)`, `promisify(exec)`).

> Amended 2026-12-26 (capability `web-streams`, epic no-coi-composable-sandbox): Node's web streams
> are a group (`webStreamsBuiltins`, runtime-js) whose absence (`webStreamsAbsent`, io) is a module, its
> globals and members of objects that stay. One message: `node:stream/web is not in this sandbox: add
> the 'web-streams' capability`. Node 24.16's shapes, from live Node:
> - **A stand-in that a module and its globals share.** In Node, each of the 17 globals is
>   `node:stream/web`'s export (`globalThis.ReadableStream === require('stream/web').ReadableStream`).
>   The module's stand-ins follow §2 (`streamWebFunctions`; `ReadableStream.from` is a static). The
>   realm's web streams install (`installFetchGlobals`, before Node's fetch, where Node's install)
>   defines each global as the module's own stand-in: one identity by both names, with Node's global
>   attributes (writable, configurable, not enumerable). Unlike `fetchAbsent`'s stand-ins, these are
>   the globals.
> - **A refused method on a global that stays.** `Blob` and `File` stay the host's, because the
>   guest's other APIs and rifty's own I/O take them. `Blob.prototype.stream` (Node: `stream`, length
>   0, writable, enumerable, configurable) becomes a §2 stand-in under its own attributes, and `File`
>   inherits it, as in Node. Feature `Blob.prototype.stream`.
> - **Refused statics on a module that is composed.** `stream.{Readable,Writable,Duplex}.{toWeb,fromWeb}`
>   (Node: name `''`, length 2, `Writable.toWeb` 1; own data properties, writable, enumerable,
>   configurable) become stand-ins on every stream core: the root's at install, and each same-realm
>   child process's as it is made (io `refuseWebStreams`). `Transform` and `PassThrough` inherit
>   `Duplex`'s. Feature `stream.<Class>.<method>`. Shapes come from the generator's `MEMBERS`
>   (`webStreamsMembers`, `webStreamsMembersFunctions`), each path read from live Node.
> - **`Response.body` and `Request.body`** (Node: getters, enumerable, configurable). Node's fetch
>   needs Node's web streams: `nodeFetch` beside `webStreamsAbsent` throws a `TypeError` at install,
>   naming the lists that work (`fetchAbsent`, or `webStreamsBuiltins`). Without fetch, `fetchAbsent`'s
>   `Response` and `Request` refuse before any body is read. A realm whose list names neither the
>   group nor its absence gets the group from `nodeFetch` (`NodeFetch.webStreams`), as base carried
>   web streams before; with a part that brings none (`fetchAbsent`) it throws a `TypeError` at
>   `installFetchGlobals`, naming both lists: on 0.14.0 that composition had Node's web streams from
>   base, so it breaks (runtime-js changelog).
>
> Without the capability, no Node web stream can be made. A clone or transfer of one cannot be
> reached, and neither can `MessageEvent.data` carrying one or `stream/consumers` over one. A stand-in in a
> transfer list fails as any function does (DataCloneError, in Chromium's wording). Rifty's own I/O
> reads the host's classes, captured before the realm's install: snapshot fetch and decompression
> (`host-fetch.ts`), the unpacker. A VFS's `openReadable` makes the realm's global, as before: no
> product code calls it in a program realm (a guest's file streams are Node's over `fs.read`), and
> without the capability it refuses naming it. Differences
> that stay: `FileHandle.readableWebStream` remains the base's ceiling whether the group is composed
> or not. A browser-only global whose class derives from the browser's stream classes is not
> touched, stock or set: browser-derived globals reach the host's streams (the list: map item 7; not I5's, goal
> Decisions, user 2026-12-26). Rows: unit `absent-builtins-node.test.ts` (web streams
> absent: shared identity, members against live Node), runtime-js `groups/web-streams-absent.test.ts`,
> `groups/web-streams-absent-host-io.test.ts` (host classes taken before the stand-ins; `openReadable`
> refuses by name), `groups/web-streams-transfer.test.ts`, workbench
> `glue/dep-snapshot-without-web-streams.test.ts` (a gzip snapshot past the stand-ins);
> no-COI `no-coi-uncomposed-module.spec.ts` (every way in, owner and child, with zlib and without),
> `no-coi-frontend-build-set.spec.ts`.

> TL;DR: an entry that leaves a builtin group out lists its absence group (`netAbsent`, …,
> `@riftydev/io`): its modules import by every way Node allows, link Node 24.16's export names, are
> in Node's builtin lists; a member that is a function in Node reads as a stand-in with Node's shape,
> every other member throws on read, and every use (call, `new`, read of a non-function) throws
> `NotImplementedError` naming module, member and the capability to add (where Node's call gives a
> promise, that promise rejects with it: amendment 2026-12-23). Names and function shapes
> are generated from live Node; only an entry that leaves a group out ships them.

## Context

Epic `no-coi-composable-sandbox` I5 (goal §Decisions: an absent module imports and fails on use;
user, 2026-12-17). ADR-0616 left an unlisted module "not found": `require('node:http')` →
`ModuleLoadError` "Built-in 'node:http' is not implemented", `require('http')` → "Cannot find
module". Vite 7.3.6 links `STATUS_CODES, createServer, get` from `node:http`, `createServer, get`
from `node:https`, `gzip` from `node:zlib`: a set without them cannot load Vite. A named import
needs the names at link time. Goal §Challenge 5: ADR-0443 §1 ("cannot supply"), ADR-0348 §2 (no
speculative export table, names from the runtime object).

## Decision

1. Each optional group has an absence group in `@riftydev/io` (`absent-builtins.ts`):
   `childProcessAbsent`, `workerThreadsAbsent`, `vmAbsent`, `wasiAbsent`, `netAbsent`,
   `sqliteAbsent`, `zlibAbsent`, each with its group's modules (unit: same keys, same order). An entry lists it in
   the group's place. It imports none of the group's code.
2. An absent module is a plain object; each Node export name a property. So `require`/`import`/
   `import()`/named/namespace/re-export/`export *` succeed; `Object.keys`, `in`,
   `module.builtinModules`, `isBuiltin` answer as Node (bar bare `sqlite`, below). A name Node does
   not export reads `undefined`, as Node.
   - **A member that is a function in Node** (2026-12-20) is a data property with Node's attributes
     (Node's lazy accessor — `net.BlockList`, `http.WebSocket` — stays a getter-only accessor) holding a
     stand-in: one object per module instance, so two reads, `require`, default, named and namespace
     imports give the same one, and two names Node gives one function under (`net.Stream` /
     `net.Socket`, `createConnection` / `connect`) give one. A reader of it, each point against live
     Node (unit `absent-builtins-node.test.ts`, every group; parity `uncomposed-module-functions`):
     | point | |
     |---|---|
     | `typeof`, `name`, `length`, own keys in order, their attributes, `[[Construct]]` | equal |
     | the module's descriptor, write and `delete` of the member, through an heir too | equal (Node's attributes; zlib's read-only `create*` refuse as Node's) |
     | identity across reads and ways in; an alias | equal |
     | `util.promisify` (rifty's): `promisify(gzip)` a function; `exec`/`execFile` give their `[util.promisify.custom]` | equal |
     | `({}) instanceof f` | equal (`false`; TypeError where Node's has no `prototype`) |
     | call | throws, the gap named `<module>.<member>`, an alias's by Node's first name for it (`net.Stream` → `net.Socket`); Node's class: TypeError. Node's async function (`worker_threads.postMessageToThread`): an async stand-in (`util.types.isAsyncFunction`, `[[Prototype]]` as Node's), its call a promise rejected by name, as an async function throws; Node's plain function whose call gives a promise: a promise rejected by name (amendment 2026-12-23) |
     | `new`, `Reflect.construct` | throws by name where Node's constructs; TypeError where it does not, as Node; Node's call gives a promise: that promise, rejected (amendment 2026-12-23) |
     | `prototype` (an object in Node), so `extends` and an `Object.create(f.prototype)` | its read throws `<module>.<member>.prototype`; so does a write (Node's function's `prototype` is writable) |
     | own statics: a function (`[util.promisify.custom]`, `isBlockList`, `withoutStackTrace`) | a stand-in, by this rule |
     | own statics: any other value (`Agent.defaultMaxSockets`, `WebSocket.OPEN`, natives' `arguments`/`caller`) | its read throws `<module>.<member>.<static>` |
     | `Function.prototype.toString` | known difference: `function () { [native code] }`, an async one's rifty's own async arrow (Node: source) |
     | a lazy accessor's getter (`Object.getOwnPropertyDescriptor(net, 'BlockList').get`) | known difference: `name` `get`, rifty's source (Node: `get BlockList` for `net`'s, `get` for `http`'s; source) |
     | `[[Prototype]]` | known difference: `Function.prototype` (Node: EventEmitter, `Duplex`, internal bases): an inherited static (`Socket.from`, `Agent.defaultMaxListeners`) reads as on a plain function, `undefined` or `Function.prototype`'s |
     | `prototype` and non-function statics by reflection | known difference: accessors (Node: data). Copying the own descriptors onto a function (Node's own `util.promisify` does; rifty's `promisify`, `callbackify`, `deprecate` do since 2026-12-27, leaving that one `prototype` out) fails with `TypeError: Cannot redefine property: prototype`; `Reflect.set(f, key, v, receiver)` with a receiver holding a read-only `key` writes it (Node: `false`) |
     | Node's function that is a global (`worker_threads` `MessagePort`, `MessageChannel`, `BroadcastChannel`; `http` `WebSocket`, `CloseEvent`, `MessageEvent`) | known difference: a stand-in, not the realm's global. The globals `WebSocket` (the browser's class behind the keepalive's Proxy), `CloseEvent`, `MessageEvent` are the base's in every no-COI composition: the owner and child boot install them whatever the groups; `MessageEvent.prototype.data` is web streams' getter where they are composed (map item 7, 2026-12-26) |

     **Weak spot**: a feature test `typeof m.f === 'function'` passes; the failure comes at the call.
     A build that reads `gzip` and never calls it runs (`build.reportCompressedSize: false`); one
     that calls it fails there, not at load.
   - **Any other member** (a constant, an object such as `zlib.constants`, `worker_threads.workerData`)
     is an enumerable accessor whose get and set throw: a read, nested read (`constants.X` reads
     `constants` first), write, spread or destructuring reaching it throws at the use site. An
     ordinary assignment through an heir (`Object.create(http).globalAgent = a`) defines the heir's
     own property, as over Node's data property; over a name Node makes read-only (zlib's
     `constants`, `codes`, deprecated constants: `zlibReadOnly`) it throws, and Node's
     non-configurable ones stay non-configurable (`delete` fails).
   - Guest-proof: descriptors have a null prototype, `NotImplementedError`'s too; the factory (a
     guest's first `require`) uses `Object.defineProperty`, `Reflect.apply`, `Function.prototype.bind`
     captured at load and reads only own fields: a guest's `Object.prototype.get`/`set`/`value`,
     replaced `bind`/`apply`/`defineProperty`/`Symbol.for` or array iterator change neither the
     module, an heir's write nor the named throw.
3. Error: `NotImplementedError`, `feature` = `<module>.<member>`, message
   `Not implemented: http.createServer (node:http is not in this sandbox: add the 'net' capability)`.
   Capability = the group's id (`child-process`, `worker-threads`, `vm`, `wasi`, `net`, `sqlite`, `zlib`)
   until map item 5 names capabilities; it is the absence group's only rifty-chosen string.
4. Registry: a group marked `absent` fills only names no group has; a composed group registered
   before or after replaces it. Order of listing never hides a composed module.
5. Loader: an ES namespace snapshots a builtin's or file CJS's values at materialisation, and a
   throwing read became `undefined` (`cjsNamespaceFor`, Node's rule for file CJS getters). A read
   that throws on a builtin, or throws io's `NotImplementedError` on file CJS (tsc's re-export getter
   over an absent member: Node would give a value), now never yields a value: each namespace read
   reads the member again (the error names that use) and, if that read no longer throws, rethrows
   the first error. File CJS's other throws keep Node's `undefined`. A function member's read does
   not throw (§2): its binding is the stand-in, the rule does not engage; it holds for every
   member that still throws. Nothing in it became dead: a data member reaches it still.
6. Names: `Object.keys(require('node:<m>'))` of live Node v24.16.0 — what Node's builtin ESM facade
   exports beside `default` — written by `tools/publishing/generate-node-builtin-exports.mjs`
   (`pnpm node-builtin-exports:generate`) to `packages/io/src/generated/node-builtin-exports.ts`, one
   export per module; `check:node-builtin-exports-drift` (static stage, Node 24.16.0) fails on drift.
   Modules: those of the optional groups; a module joins with its group (`zlib`: 2026-12-19, with
   `zlibAbsent`, capability `zlib`). An own name Node does not enumerate (zlib's 107 deprecated
   constants, `zlibHidden`) is generated too and stays a non-enumerable accessor: its read throws,
   where an unlisted name would read `undefined` against Node's value. Which names are functions,
   and each one's `length`, `name`, `[[Construct]]` and own keys (recursively for function statics,
   registered symbols as `@@<key>`), come from the same run (`<m>Functions`, JSON); a shape the
   stand-in cannot give (a symbol not from `Symbol.for`, a non-standard `length`/`name`, a function
   met twice other than a module-level alias, `prototype` without `[[Construct]]` (so a generator), a
   function by an accessor with a setter or under a static's accessor) fails the generator, never a
   silent guess; an async function is flagged. One rule for every group, no per-module case.
7. A composed module behaves as before: its names stay its runtime object's keys, a missing member
   stays a link-time `SyntaxError` (ADR-0348 §2, ADR-0443 as written).

### What it supersedes

- ADR-0443 §2 "no loader-synthesized exports" and its rejected row "loader synthesizes a throwing
  export for any missing builtin name": superseded for a whole uncomposed module only. Not for a
  member of a composed module: §1–§4 stand.
- ADR-0348 §2 "builtin names come from the runtime object … not a speculative full Node export
  table": an absent module has no runtime object; its names are Node's, generated, not speculative.
  For composed modules §2 stands.
- ADR-0443 §1 "cannot supply": an absent module is one rifty can supply but the embedder did not
  compose; the error names what to add instead of a ceiling.
- ADR-0616 Consequences "an unlisted module is 'not found'": now only for an entry that lists
  neither the group nor its absence.

## Consequences

- Stock workers list every group: unchanged behavior, every existing spec passes. Bytes (min, gzip):
  see the PR; registry check and live namespace read only, no names (`/* @__PURE__ */` groups,
  per-module name exports).
- An entry without `net` ships `absent-builtins.ts` plus 0.6 KB of names
  (packed proof `tests/integration/builtin-lists-proof.mjs`: each composition lists the absences,
  holds no code of the left-out group, sees Node's list, fails on use by name).
- Reflection differs for non-function members: `Object.getOwnPropertyDescriptor(http, 'METHODS')`
  is an accessor (Node: data); `util.inspect(http)` prints `[Getter/Setter]` for each and a
  stand-in for each function (Node: the values; a class prints `[class X]` there, `[Function: X]`
  here). Prototype is `Object.prototype` (Node's `sqlite` exports have another). Function members'
  known differences: §2 table.
- Bytes: an entry that ships an absence group also ships its function shapes (zlib 0.8 KB, all
  groups 2.3 KB raw text) and the stand-in builder; stock entries ship none (see the PR).
- A guest's feature test `try { require('http') } catch {}` now takes the module and fails at its
  first use, not at the `require` (goal §Decisions).
- `sqliteAbsent`, as the composed `sqlite` group, also claims bare `sqlite` (`require`, `isBuiltin`,
  `builtinModules`); Node has only `node:sqlite` and resolves `sqlite` as a package (backlog
  `runtime-js/process-module-loader-surface`).
- `process.getBuiltinModule` returns the absent module, as `require`.
- Not here, with their capabilities (map items 5–7): `npm run` without shell, storage without OPFS,
  a child process without child processes, a preview without the server; the stock owner and child
  composed from capabilities; Node builtins rifty never registers (`domain`, `trace_events`,
  `node:test`, …) stay `MODULE_NOT_FOUND`; the no-COI stock lists never carried `sqlite` and still
  fail on it at import.

# ADR 0621: An uncomposed Node module imports and throws by name on use

Status: Accepted
Date: 2026-12-19

> Correction 2026-12-20 (ADR-0623): §7 no longer holds for a composed module that adopts
> `withNodeNames` (`node:crypto`): its missing Node names link and throw by name. The generator now
> writes every builtin's names (bar Node's `_`-internal ones; `process` from a fixed launch).

> TL;DR: an entry that leaves a builtin group out lists its absence group (`netAbsent`, …,
> `@riftydev/io`): its modules import by every way Node allows, link Node 24.16's export names, are
> in Node's builtin lists, and every use throws `NotImplementedError` naming module, member and the
> capability to add. Names are generated from live Node; only an entry that leaves a group out ships
> them.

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
2. An absent module is a plain object; each Node export name an enumerable accessor whose get and set
   throw. So `require`/`import`/`import()`/named/namespace/re-export/`export *` succeed;
   `Object.keys`, `in`, `module.builtinModules`, `isBuiltin` answer as Node (bar bare `sqlite`, below). A call, `new`, a read of
   a member, constant or nested object (`constants.X` reads `constants` first), a write, spread,
   destructuring: `NotImplementedError` at the use site. A name Node does not export reads
   `undefined`, as Node. An ordinary assignment through an heir (`Object.create(http).request = f`,
   follow-redirects < 1.14.9 at load) defines the heir's own property, as over Node's data property;
   over a name Node makes read-only (zlib's `create*`, `constants`, `codes`, deprecated constants:
   `zlibReadOnly`) it throws, and Node's non-configurable ones stay non-configurable (`delete` fails). Descriptors
   have a null prototype, `NotImplementedError`'s too: a guest's `Object.prototype.get`/`set`/`value`
   changes neither the module, an heir's write nor the named throw.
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
   the first error. File CJS's other throws keep Node's `undefined`.
6. Names: `Object.keys(require('node:<m>'))` of live Node v24.16.0 — what Node's builtin ESM facade
   exports beside `default` — written by `tools/publishing/generate-node-builtin-exports.mjs`
   (`pnpm node-builtin-exports:generate`) to `packages/io/src/generated/node-builtin-exports.ts`, one
   export per module; `check:node-builtin-exports-drift` (static stage, Node 24.16.0) fails on drift.
   Modules: those of the optional groups; a module joins with its group (`zlib`: 2026-12-19, with
   `zlibAbsent`, capability `zlib`). An own name Node does not enumerate (zlib's 107 deprecated
   constants, `zlibHidden`) is generated too and stays a non-enumerable accessor: its read throws,
   where an unlisted name would read `undefined` against Node's value.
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
- Reflection differs: `Object.getOwnPropertyDescriptor(http, 'get')` is an accessor (Node: data);
  `util.inspect(http)` / `console.log(http)` read no member and print `[Getter/Setter]` for each
  (Node: the values). Prototype is `Object.prototype` (Node's `sqlite` exports have another).
- A guest's feature test `try { require('http') } catch {}` now takes the module and fails at its
  first use, not at the `require` (goal §Decisions).
- `sqliteAbsent`, as the composed `sqlite` group, also claims bare `sqlite` (`require`, `isBuiltin`,
  `builtinModules`); Node has only `node:sqlite` and resolves `sqlite` as a package (backlog
  `runtime-js/process-module-loader-surface`).
- `process.getBuiltinModule` does not exist in rifty (backlog
  `runtime-js/process-get-builtin-module`); when it lands it returns the absent module, as
  `require`.
- Not here, with their capabilities (map items 5–7): `npm run` without shell, storage without OPFS,
  a child process without child processes, a preview without the server; the stock owner and child
  composed from capabilities; Node builtins rifty never registers (`domain`, `trace_events`,
  `node:test`, …) stay `MODULE_NOT_FOUND`; the no-COI stock lists never carried `sqlite` and still
  fail on it at import.

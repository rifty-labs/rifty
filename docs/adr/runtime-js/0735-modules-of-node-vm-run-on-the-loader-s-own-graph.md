# ADR 0735: Modules of node:vm run on the loader's own graph

Status: Proposed
Date: 2026-12-28

> TL;DR: `vm.SourceTextModule` and `vm.SyntheticModule` (`--experimental-vm-modules`) are jobs of the module loader's own ES module graph, their text run by the `host` engine. The QuickJS engine refuses a module of a context by name.

## Context

A browser has no `vm.Module`: `import()` of a blob takes neither a context nor a linker. jest's ES module tests and
Vitest's `vmThreads` / `vmForks` start from these classes; without them a test file stops at
`Must use import to load ES Module` or `SourceTextModule is not a constructor`. Three ways to have them:

| | Cost | What it gives |
|---|---|---|
| a second graph inside `node:vm` | linking, live bindings, cycles and top-level `await` written twice | two answers to one ES module question |
| QuickJS's own modules | its linker is synchronous, its values are copies | jest's `module` objects are lost, as for scripts (ADR-0654) |
| the loader's graph (`esm-job-*.ts`) over the `host` engine's text | a wrapper | what the program's own modules do |

## Decision

1. A module is an `EsmJob` made `prepared`: the text through `transformEsm`, then through the `host` engine's context
   rewrite, run as a strict function; `link()` fills its dependencies in place of the resolver. Linking, live bindings,
   cycles and `await` are the loader's, unchanged. A `SyntheticModule` is a job whose exports are slots and whose body is
   its callback.
2. Checks, their order, codes and texts are those of Node v24.16.0's `internal/vm/module` (`builtins/vm/modules.ts`).
3. The classes live in `vm-engine.js`, read only by a program started with the flag that loads `node:vm`. The start
   carries the names the file shares with the bundle; the fault finder of module text, which no start needs, is in the
   file (`copies` of `generate-host-script.mjs`).
4. The graph finds records by id. `node:vm` keeps them by `WeakRef`: jest makes a context a test file, and a graph is
   collected with it (`modules.test.ts`).
5. With `vmEngine: 'quickjs'` a module of a context throws `NotImplementedError` as it is made. One of no context runs in
   the program's own realm on either engine, as `vm.compileFunction` does.
6. `cachedData` is always `ERR_VM_MODULE_CACHED_DATA_REJECTED`, Node's answer to a cache it did not make: V8's code cache
   is out of JavaScript's reach. `createCachedData()` is refused by name.

## Consequences

- jest's ES module tests, `jest.unstable_mockModule` and Vitest's vm pools run as in Node; what differs is in
  `docs/public/compat/modules.md` (`node:vm` `host` engine).
- A gap of the loader's graph is one of `vm.Module` too: a direct `eval` does not see imports.
- `initializeImportMeta` runs as the module is instantiated, if its text has `import.meta`; V8 calls it at the first read.
- A linked namespace is sealed, as V8's: a test that spies on one fails here too. The loader's own namespaces are not.
- An isolate guest takes no command line, so it never has the flag: `vm.SourceTextModule` is `undefined`, as in Node.

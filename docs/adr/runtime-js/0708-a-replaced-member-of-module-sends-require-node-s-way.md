# ADR 0708: A replaced member of Module sends require Node's way

Status: Accepted
Date: 2026-12

> TL;DR: `Module`'s loading members are Node v24.16.0's own code in `module-hooks.js`; a file's `require` takes the loader's short way while none of them is replaced, and Node's while one is.

## Context

OpenTelemetry, Elastic, Sentry, proxyquire, mockery, module-alias, app-module-path and their like work by replacing a member of `Module`. rifty's `require` read none: instrumentation loaded, reported nothing and said nothing; mocks were not used. The members were separate, narrower code of rifty's, some absent.

What a replaced member sees is Node's sequence: who calls whom, with which arguments, how often, what is kept (`relativeResolveCache`, `_pathCache`). rifty's own `require` resolves, classifies and reads in one step.

## Decision

1. **One implementation of the members.** `_load`, `_resolveFilename`, `_findPath`, `_resolveLookupPaths`, `prototype.load` are a port (`hooked-loading.ts`, `cjs-resolution.ts`, MIT) in the file `module.registerHooks()` reads (ADR-0640, ADR-0652), each asking `Module` for the others. The start bundle has functions that read it when first called. They end in the loader's resolver, registry and `require.cache`: a module loaded the short way is the one Node's way answers.
2. **`require` compares before it loads** (`NodeModule.asked`, `createAsked`): the members, the module's own `require`, `filename` and `paths`, a request a member has answered. All as Node's: the short way. No switch is kept: putting the member back is enough, in any order.
3. **Not only `require`**: `require.resolve`, `-r` preloads (`Module._preloadModules`), the main program, `import` of a CommonJS file (its re-exports' names too) and `loader.require` ask the same.
4. `module.register` stays a named gap. After a write to `Module.wrapper` or `Module.wrap` (Node's `patched`) `_compile` takes the text between Node's own halves of what `Module.wrap` gives; a wrapper that is more than an addition there is refused by the file's name: rifty compiles a function body, not a script. The start bundle has the flag; the rest is in the file of point 1.

Rejected: every `require` Node's way (every program would hold or fetch the port, 8 KB gzipped); a flag set by accessors on the members (Node's are data properties, a program sees the difference); calling only the replaced member from the short way (an unreplaced member still has to call the replaced one, so it ends as the port).

## Consequences

- The start bundle is smaller by about 0.5 KB gzipped (the narrower members left it), `module-hooks.js` larger by 1.7 KB.
- A repeated `require` costs 50–150 ns more for the comparisons (approximate, Node host; ~0.5 µs before); under a replaced member it costs about what Node's does.
- A `require` on Node's way takes about 14 frames, Node 9: under the default `Error.stackTraceLimit` a stack names fewer callers.
- A change of what the short way means (a new module kind, a twin rule) has Node's way as its second place, as ADR-0652 says of hooks. Parity `modules/module-patched-*`.

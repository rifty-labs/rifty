# ADR 0652: module.registerHooks runs Node's loading steps beside the loader's own

Status: Accepted
Date: 2026-12

> TL;DR: the first `module.registerHooks()` with a hook moves the loader onto `hooked-loading.ts`, Node v24.16.0's own load steps over rifty's resolver and records, for the rest of the program; before that one property read decides.

## Context

What a hook sees is Node's internal order: `import` reads a dependency before it resolves the next one, a second `require` of a request from one directory asks nobody, a CommonJS file's re-exports are read when it is imported, its format is unknown until the chain has run. rifty's loader resolves, reads and classifies in one step, in its own order, which nothing without hooks can observe.

## Decision

1. **Two paths, one set of records.** `hooked-loading.ts` ports `Module._load`, `loadSource`, `defaultResolve`, `defaultLoadSync` and the CommonJS translator. It ends in the loader's registry, `require.cache`, ES module jobs and namespaces: a module loaded before the hooks is the one `import` and `require` return after them. Rejected: threading optional chains through the ordinary path. It would have to take Node's order there too, at a cost for every program.
2. **The switch does not go back.** `deregister()` empties the chains; the loader stays on the hooked path. Modules go on loading under hooks that are gone (a `require` inside a function), and a URL only a hook could name stays importable, as in Node.
3. **Chains are per loader generation**, as `Module._cache` is: a child or a thread has its own (Node: per thread).
4. **An ES module is one per URL under hooks**, as in Node: tools re-import on purpose there (Tailwind's `?id=`; Vite's `postcss.config.mjs?t=` at every server restart, which Tailwind's hook would else break). Its path stays its `id`, the query and hash are `suffix`, the ES module registry and graphs key by both (`moduleKey`). Without hooks a `file:` URL still drops its query (`backlog/runtime-js/esm-per-url-module-identity`), so a module imported with a query before the first hook counts as the plain URL's. A CommonJS file is one instance in Node too; where Node would run it again (gone from `require.cache`) a second URL is `NotImplementedError('module-loader.url-instance')`.
5. **TypeScript text from a hook is a named gap** (`module.registerHooks.typescript`) while types are stripped by the host's `transformSource`; a `.ts` file no hook changes goes that way as before.
6. **`module.register` stays a named gap**: its hooks are asynchronous and run on a thread of their own; Node deprecates it for `registerHooks`.

## Consequences

- Without hooks: no call per module; the steps and chains are a file nobody asks for (ADR-0640, `hooked-loading.test.ts`).
- A change of the ordinary path's meaning (a new module kind, a twin rule) has a second place to land; parity `modules/register-hooks` and the shared row `register-hooks` guard it.

## Corrections

- 2026-12-25 (ADR-0680): §5 is over. The loader strips types itself, so TypeScript text a hook gives and a `.ts` no hook
  changes go Node's way: `import` strips before it runs and asks no `require.extensions`, `require` strips in `_compile`.
- 2026-12-26 (ADR-0686): §4 is over. An ES module is one per URL without hooks too, and a CommonJS file runs again where
  Node runs it again; `module-loader.url-instance` is gone.
- 2026-12-27 (ADR-0708): the file is also the way a `require` takes while a member of `Module` is replaced, hooks or none; that way ends when the member is put back, §2 is about hooks only.

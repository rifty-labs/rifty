# ADR 0641: A guest realm has rifty's own Function

Status: Accepted
Date: 2026-12-23

> TL;DR: A realm that runs guests gets rifty's `Function` as `globalThis.Function` and every function's `.constructor`; what a module does with it is decided when the code runs, and no module is refused for its text.

Supersedes ADR-0444 whole and ADR-0171 §3 (no realm mutation) and §4 (what a module may not name).

## Context

ADR-0171 routes `import()` in source built by `new Function(…)`; one program needed it, Prettier 3
(`new Function("module", "return import(module)")`). The engine's own `Function`, reached any other
way, compiles that `import()` against the engine's loader. Two load-time guards (CJS, ESM; ~4500
lines) therefore refused a module whose text could reach, replace or shadow the global `Function`.
They came with the package-tooling hardening of 2026-06-23/24 (`a150609c5`); no program is named for
any refused form. What they refused: node-fetch 3, zx, drizzle-kit, prisma, @sentry/node,
puppeteer-core, elysia/typebox, happy-dom. All of them read the global or write it once; none builds
an `import()` that way.

## Decision

1. `installRealmFunction()` puts one proxy over the engine's `Function` at `globalThis.Function`
   and `Function.prototype.constructor`, and one each at `.constructor` of async functions,
   generators and async generators. Reads, identity, `instanceof`, subclassing, `new.target`,
   `toString`, descriptors: Node's.
2. The proxy looks at the source it is given. Without `import()` the engine compiles it. With one,
   the call builds the function and that `import()` rejects with
   `module-loader.function-constructor-passed`: the calling module, Node's base, is unknown.
3. `Function` called in place (`ROUTED_FORMS`) keeps its module's base: ADR-0171 §Corrections
   2026-12-07 stands. Not renamed: a site inside `with`, or in a CommonJS function whose direct `eval`
   names `Function` in literal text. Text the loader cannot read does not count: a `var Function` it
   declares is not seen by an in-place call beside it.
4. A guest may assign or delete `globalThis.Function`; in-place calls then run the guest's. rifty
   compiles module and vm code with the engine's own (`internal/host-function.ts`).
5. The owner of a Worker rifty starts installs it: `createRuntimeProgram` (REPL, no-COI owner),
   `node-entry-main` (COI programs and worker threads), the no-COI child, the dev-server boot.
   `createModuleLoader` and `runNodeEntry` never do: an embedder may call them in its page, and there
   that `import()` is the engine's.
6. The isolate guest does not: its engine has no loader of its own, the host reports any `import()`
   that reaches it as `isolate-host.dynamic-import` and ends the run. `Function` there is the
   engine's object.

No static refusal is left. `import()` in text an indirect or a composed `eval` compiles cannot be
checked at run time (a replaced `eval` makes every direct `eval` indirect); no program is known to
need it, so nothing refuses it: it is the engine's `import()` (`backlog/runtime-js/eval-text-import`).
2026-12-31: one does, make-synchronous 3 (`code => eval(code)`): a direct `eval`'s text, composed too,
is rewritten when it runs with the module's `import()` (#2260); indirect and nested forms stay the engine's.

## Alternatives

- Narrow the guards per package (Symbol keys 2026-09, called computed reads 2026-11, next
  `Object.assign`): every round admits a spelling and leaves the next package refused.
- Leave the global alone and drop the guards: `import()` built through it would reach the engine's
  loader without a name.
- An isolated realm per guest: the change `Function` identity never justified alone.

## Consequences

- (+) The packages above load; jsdom's `new JSDOM()` and vitest's happy-dom environment run.
- (+) Loading is cheaper: one scope walk replaces two alias analyses (PR has the numbers).
- (-) A guest realm's `Function` is not the engine's object: code that captured the engine's before
  the install sees two. Only rifty's own code runs before it.
- (-) No-COI commands share a realm (ADR-0594): one that replaces `Function` leaves it replaced for
  the next, as with any other global.
- Guard: parity `modules/global-function-access`, `modules/runtime-built-import-scopes`; conformance
  `function-identity-ceilings`; unit `realm-function.test.ts`; Chromium `e2e/function-readers`,
  `no-coi/no-coi-function-readers`.

---
area: runtime-js
status: draft
title: "What `util.inspect` and `console.*` still print unlike Node, and when each closes"
created: 2026-12-25
why: "the printer is Node's own file (ADR-0663); what it is told by the runtime around it differs in a few places, silently: a program that compares printed text with Node's sees them"
sources: ["PR #1533 review rounds 1 and 2", ADR-0663, docs/public/compat/process.md, docs/public/compat/modules.md]
code: [packages/io/src/repl/engine-details.ts, packages/runtime-js/src/builtins/vm/scope-realm.ts, packages/runtime-js/src/builtins/vm/membrane.ts, packages/runtime-js/src/builtins/url-inspect.ts]
---

## Context

Node v24.16.0 against rifty, each run in-process or in Chromium (2026-12-25). What only V8 knows (a promise's state, an
iterator's items) is no row here: it prints as unknown, compat process.md «`util.inspect`».

| Program | Node | rifty | Closes when |
|---|---|---|---|
| `util.inspect(vm.runInNewContext('({ [Symbol.for("nodejs.util.inspect.custom")](d, o) { return typeof o.extra } })'), { extra: {} })` | `undefined`: a value of another context gets the options' primitives and functions, no prototype | `object`: the options whole | a context of the `host` engine has its own `Object` (ADR-0674 «−») |
| `util.inspect(vm.runInNewContext('Object.assign(new Date(0), { x: 1 })'))`, QuickJS engine | `1970-01-01T00:00:00.000Z { x: 1 }` | `1970-01-01T00:00:00.000Z` | the membrane carries own keys of a `Date` (`runtime-js/vm-membrane-percent-s-branch`), or the QuickJS engine goes |
| `util.inspect(vm.runInNewContext('new Proxy({ a: 1 }, {})'), { showProxy: true })`, QuickJS engine | `Proxy [ { a: 1 }, {} ]` | `{ a: 1 }` | the membrane tells the target and the handler (`runtime-js/vm-membrane-reads-proxies`), or the QuickJS engine goes |
| `node -p "Error.stackTraceLimit = 1; new Error('bad')"` | `at [eval]:1:28` | `at eval ([eval]:1:28)`; without the limit rifty's loader frames below | an error's `stack` has Node's frames on every host (`runtime-js/isolate-error-stack-runtime-frames`, `runtime-js/vm-host-realm-frame-naming`) |

## Question

None blocks a program known so far. A row that does (a package reads the printed text) moves to an item of its own.

## Challenge

challenge: 2026-12-25 — finding capture; no premise critic (README §Challenge)

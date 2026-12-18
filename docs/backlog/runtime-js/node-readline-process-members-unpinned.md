---
area: runtime-js
status: draft
title: The `process` members Node's generated readline reads are no drift contract
created: 2026-12-18
why: a Node bump whose readline reads a new `process` member gets `undefined` from the frozen binding, with no drift and no loud throw
sources: [docs/adr/runtime-js/0580-node-events-is-node-v24-16-0-s-lib-events-js-generated-with-keepnames-on-every-host.md]
code: [packages/runtime-js/src/builtins/readline.ts, tools/publishing/generate-node-readline.mjs, tools/publishing/node-module-set.mjs]
---

## Context

PR #923 review round 2. `readline.ts` hands the generated set a frozen `processBinding` with the
seven members its code reads today (`env`, `platform`, `pid`, `emitWarning`, `kill`, `nextTick`,
`once`; grep of `node-readline.js`, 2026-12-18). The generator's `EXPECTED` pins `bindings`,
`internalBindings` and `hostGlobals`, not the members read off the module wrapper's `process`.
A later pin reading e.g. `process.stdout` would read `undefined` where Node reads the stream.
No user-visible failure today. Dedup: git grep `processBinding` / `process members` over
docs/backlog, traps.md — no match.

## Question

Which carrier pins it: `buildModuleSet` collecting `process.<member>` reads into `expected` for
every set, a readline-only check, or a binding that throws `NotImplementedError` on an unknown
member (a Proxy over the active process)?

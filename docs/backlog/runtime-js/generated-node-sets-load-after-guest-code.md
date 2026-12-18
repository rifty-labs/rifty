---
area: runtime-js
status: draft
title: A generated Node set's load-time code can run after guest code where Node's runs before it
created: 2026-12-18
why: modules Node evaluates before user code (`internal/errors` at bootstrap; `internal/readline/interface` when `fs/promises` loads) run in a lazily created set at its first use, so a guest's earlier replacement of an intrinsic or builtin export they read at load time reaches them, and the require or call throws
sources: [docs/adr/distribution/0578-isolate-guest-blob-and-file-are-node-v24-16-0-s-blob-js-and-file-js-over-a-js-byte-store.md, docs/adr/runtime-js/0580-node-events-is-node-v24-16-0-s-lib-events-js-generated-with-keepnames-on-every-host.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/readline.ts, packages/runtime-js/src/builtins/deep-equal/bindings.ts, packages/io/src/events/bindings.ts]
---

## Question

Which carrier gives each generated module's load-time code what Node's sees, under Node's own load
triggers (shared internals at bootstrap, a module another builtin loads at that builtin's load, the
rest at their first `require` as in Node): evaluating those modules before guest code (cost: startup
of every process), capturing at registration what their load-time code reads, or another? Decided
for the class of ADR-0578/0580 conveyor sets (manager decision 156, PR #923: readline stays lazy there).
Loading a whole set eagerly is not Node either: Node itself loads `readline` at its first `require`, and
throws there when a guest replaced `string_decoder.StringDecoder` before it without `fs/promises`.

## Context

Node v24.16.0: at start `process.moduleLoadList` holds `internal/errors`, not `readline` or
`internal/readline/interface`; `require('fs/promises')` adds `internal/readline/interface`.
rifty: each set carries its own copy of the Node modules it needs (its `internal/errors` statements
included). Created at first use: readline (`readline.ts` `nodeReadline`), comparisons
(`deep-equal/bindings.ts`, `set ??=`). Created at io load, before guest code: events
(`event-emitter.ts` → `nodeEventsSet`). Other sets not checked.

Probes, PR #923 review, head `40864c295`, `node-cli-eval` (a fresh realm each), each body in a
`try`/`catch` printing `throws <message>`:
1. `const native = Array.prototype.includes; Array.prototype.includes = function (v, ...r) { if (typeof v === 'function') throw new Error('patched-includes'); return Reflect.apply(native, this, [v, ...r]); }; console.log(typeof require('readline').createInterface)`
   → Node `function`; rifty `throws patched-includes` (the set's `internal/errors` `E()` calls
   `otherClasses.includes(…)`; Node ran it at bootstrap).
2. `require('fs/promises'); require('string_decoder').StringDecoder = function () { throw new Error('guest StringDecoder'); }; console.log('created', require('readline').createInterface({ input: new (require('stream').PassThrough)() }).terminal)`
   → Node `created false` (its `fs/promises` had loaded `internal/readline/interface`); rifty
   `throws guest StringDecoder` (rifty's `fs/promises` loads no readline module).

Compat: modules.md readline row. Related, not the same: `post-guest-paths-use-replaceable-intrinsics`
(rifty's own lifecycle code reading live intrinsics after guest code). Dedup: backlog titles/`code:`,
traps.md, ADR README §Declined concepts — no match for load timing of generated sets.

## Challenge

challenge: 2026-12-18 — finding capture; no premise critic (README §Challenge)

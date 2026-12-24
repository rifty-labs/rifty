---
area: runtime-js
status: draft
title: "`[process]` past the inspect depth"
created: 2026-11-17
why: "`process.constructor` is Node's plain `process` function, but one text still differs"
sources: [docs/adr/runtime-js/0345-expose-exact-node-24-0-0-process-release-identity.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/repl/inspect.ts]
---

## Context

Node v24.16.0 against rifty, on the `node:process` binding:

```
util.inspect(process, { depth: -1 })       → Node "[process]"    · rifty "[Object]"
```

`tools/node-parity-runner/cases/process/get-builtin-module.case.ts` holds the rest: name, no
inherited `EventEmitter` statics, `instanceof`, the property's descriptor. V8's
`#<process>` in its own texts: the `readOnlyExit` cells of `packages/isolate-host/tests/exit-differential.ts`
(the parity runner cannot hold it: tsx's `keepNames` hides the name from V8).

## Next

Trigger: a program whose output or branch depends on the text.

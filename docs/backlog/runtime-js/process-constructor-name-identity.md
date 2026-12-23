---
area: runtime-js
status: draft
title: "`[process]` past the inspect depth and V8's `#<process>`"
created: 2026-11-17
why: "`process.constructor` is Node's plain `process` function, but two texts still differ"
sources: [docs/adr/runtime-js/0345-expose-exact-node-24-0-0-process-release-identity.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/process-constructor.ts, packages/runtime-js/src/repl/inspect.ts]
---

## Context

Node v24.16.0 against rifty, on the `node:process` binding:

```
util.inspect(process, { depth: -1 })       → Node "[process]"    · rifty "[Object]"
writing a read-only property of process    → Node "… of object '#<process>'"
                                             rifty "… of object '[object process]'"
```

V8 prints the constructor's declared name. A declared `function process` keeps it in a source build
only: esbuild renames it (`#<process2>` in the isolate bundle), so the function is named by a
property key and V8 falls back to the brand. 130 isolate-host exit cells pin that text
(`packages/isolate-host/tests/exit-differential.ts`).

`tools/node-parity-runner/cases/process/get-builtin-module.case.ts` holds the rest: name, no
inherited `EventEmitter` statics, `instanceof`, the property's descriptor.

## Next

Trigger: a program whose output or branch depends on either text.

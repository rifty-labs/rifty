---
area: runtime-js
status: draft
title: QuickJS should preserve leading U+FEFF in strings and keys, embedded NUL and lone surrogates in keys
created: 2026-11-17
why: QuickJS loses a leading U+FEFF in strings and can corrupt property names, hiding entries from Object.keys
sources: [docs/adr/runtime-js/0142-node-vm-dual-engine-quickjs-real-realm-default-hardened-rewrite-loud-opt-in.md]
code: [packages/runtime-js/src/builtins/vm/membrane.ts, packages/runtime-js/src/builtins/vm/quickjs-engine.ts]
---

## Context

REV-12 discovery of the UTF-8 BOM decode fix (2026-11-17, sweep critic).
Probe (scratch parity case, in-process runner, Node v24.16.0 vs rifty's
default QuickJS engine): `vm.runInNewContext("'\\ufeffA'")` → Node `feff 41`,
rifty `41`; `globalThis['\\ufeffk'] = 1` in a context → Node key `feff 6b`,
rifty `6b`. Mid-string U+FEFF survives. Cause (sweep, code read): the
`@jitl/quickjs-wasmfile-release-sync@0.32.0` emscripten `UTF8ToString` uses a
default `TextDecoder`, reached from the membrane string reads
(`membrane.ts` ~:556, property names ~:975/:1098/:1390). The bundle is
third-party bytes: a fix reads the string bytes in the membrane, not a patch.
Fault: corrupt-input at the engine → host marshal boundary.
Dedup: vm-* items (display errors, frame naming, options, pinning, unwired
seams) cover none of string marshalling.

### Property names returned from a guest

A host enumerating a guest object sees `a\0b` truncated to `a` and a lone
surrogate replaced by three U+FFFD characters. `Object.keys` omits both.
The first output line is native Node, the second is rifty’s QuickJS engine.

Node v24.16.0 against QuickJS, 2026-12-26, both `8a476f43f1` and `9867f152c5`
(PR #1694). Run from the root.

```sh
node --import tsx --input-type=module <<'JS'
import vm from 'node:vm'
import {ensureVmEngineReady} from './packages/runtime-js/src/builtins/vm/quickjs-loader.ts'
import {quickjsEngine as q} from './packages/runtime-js/src/builtins/vm/quickjs-realm.ts'
await ensureVmEngineReady()
const ctx = {}
q.initContext(ctx)
try {
  const code = String.raw`({ ['a\0b']: 1, ['\ud801']: 2, [Symbol('s')]: 3, ['λ']: 4 })`
  for (const o of [vm.runInNewContext(code), q.run({code}, ctx)]) {
    console.log(JSON.stringify(Reflect.ownKeys(o).map(String)), JSON.stringify(Object.keys(o)))
  }
} finally { q.disposeContext(ctx) }
JS
```

```text
["a\u0000b","\ud801","λ","Symbol(s)"] ["a\u0000b","\ud801","λ"]
["a","���","λ","Symbol(s)"] ["λ"]
```

## Next

Owner runtime-js. Revisit when a program uses BOM-led strings or enumerates
keys containing these code units in a `vm` context. Add failing parity cases
for the two probes before changing string conversion.

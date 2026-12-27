---
area: runtime-js
status: draft
title: "`vm.compileFunction`: six rare differences from Node left by #1719's review"
created: 2026-12-27
why: each is a silent wrong answer in a corner no known package reaches; written down so they are not lost
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/compile-function.ts, packages/runtime-js/src/builtins/vm/context-syntax.ts, packages/runtime-js/src/builtins/vm/import-callback.ts]
---

## Context

Reviews of #1719 against Node v24.16.0, 2026-12-27:

| call | Node | rifty |
|---|---|---|
| a `SyntaxError` in a body with its own `//# sourceURL=override.js` | headed `override.js:1` | headed by `filename` |
| `import(x, { with: { ['__proto__']: 'hi' } })`: the callback's attributes | have `__proto__` | lack it |
| `import('node:path', 1)` with `USE_MAIN_CONTEXT_DEFAULT_LOADER` | rejects, no warning | rejects after an `ExperimentalWarning` |
| `lineOffset: 2147483647`, a frame of line 1 | line `-2147483648` (int32) | `2147483648` |
| `compileFunction('').toString()` | `function () { [native code] }` | `function () {`, empty lines, `}` |
| `compileFunction('return a', ['\\u0061'])(5)` | `ReferenceError` | `5` |

## Next

Parity rows in `vm/compile-function`, then the smallest fix of each. The place and mark of a
`SyntaxError` are not part of this: compat has their rate, `context-syntax.ts` does not grow.

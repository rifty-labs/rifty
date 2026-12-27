---
area: runtime-js
status: draft
title: Fatal reports print long runs of duplicate frames in full
created: 2026-12-26
why: A recursive guest failure can fill stderr with frames Node collapses
sources: [docs/public/compat/process.md, ADR-0571]
code: [packages/runtime-js/src/builtins/fatal-report.ts]
---

## Context

Save as `main.cjs` and run `node main.cjs`.

```js
Error.stackTraceLimit=100;function recur(n){if(n===0)throw new Error("boom");return recur(n-1)}recur(110)
```

Node v24.16.0 prints two frames and
`... collapsed 98 duplicate lines matching above 1 lines 98 times...`.
At d1e3f9e3e0, the CJS loader over MemoryFsSync and `formatFatalReport`
print all 100. With an inline map (`AAAA`, one original source) and
`--enable-source-maps`, Node collapses 99 and rifty prints all 100.
At limit 10 both print ten. The difference is in the fatal report,
after reading the stack (compat process.md “Fatal error stderr bytes”).

Owner runtime-js. Trigger when matching recursive failure output against Node.
No duplicate-frame item in docs/backlog, process/traps.md or ADR declined concepts.

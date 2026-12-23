---
area: runtime-js
status: draft
title: ES module `-e` source on the isolate host
created: 2026-07-30
why: Node 24 runs `-e` source with module syntax as an ES module, while the isolate host stops at `NotImplementedError('isolate-host.node-eval-esm')`.
user_story: As an ESM author running code on the isolate host, I want Node's module eval execution, but today Rifty throws a named unsupported-context error.
sources: [M11, ADR-0339, docs/backlog/runtime-js/reference/node-v24.16.0-cli-eval-probe.md, docs/public/compat/isolate-host.md]
code: [packages/isolate-guest/src/guest/entry.ts, packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

The browser hosts run it since 2026-12-23 (ADR-0339 corrections; parity
`child_process/node-stdin-program`): `runNodeEntry({kind: 'eval', esModule})`
imports the source as `<cwd>/[eval1]`. The isolate guest does not pass
`esModule`: `entry.ts` `esmGapOf` names the V8 `SyntaxError`.

Left: pass the option from the isolate guest, drain it from launch
(ADR-0594 §4), turn the corpus `ceiling` rows into parity rows. `import()`
inside CommonJS `-e` source on that host is a separate gap
(`isolate-host.dynamic-import`).
